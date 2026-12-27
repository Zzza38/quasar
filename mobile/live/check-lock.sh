#!/bin/bash
# Exercise SpringBoard's archived activity without a server, Apple ID or APNs.
set -euo pipefail
device=$1
bundle=com.getquasarapp.preview
output=${RUNNER_TEMP:?}
verify="$output/verify-launch"
mkdir -p "$output/axe"
# The simulator is in portrait. AXe 1.6 sends Vision's coordinates directly.
# 1.8 first queries the accessibility tree, which can time out on this host,
# and 2.3 refuses lock presses if the simulator display is slow to refresh.
version=v1.6.0
archive=AXe-macOS-$version-universal.tar.gz
curl --retry 3 --max-time 60 -fsSL "https://github.com/cameroncooke/AXe/releases/download/$version/$archive" -o "$output/$archive"
echo "ba9af0e88ebc4de0ef1b3f11046e66cd57ba7b155f9c968e226eddbe5c73c70e  $output/$archive" | shasum -a 256 -c -
tar -xzf "$output/$archive" -C "$output/axe"
axe=$(find "$output/axe" -type f -name axe -print | sed -n '1p')
test -x "$axe"

capture() {
  xcrun simctl io "$device" screenshot "$output/$1.png"
}

# Never repeat a hardware press that may have landed.
send_input() {
  local log="$output/input-$1.log"
  shift
  echo "Simulator input: $*" | tee "$log"
  "$axe" "$@" --udid "$device" 2>&1 | tee -a "$log"
}
tap_visible() {
  local point x y
  point=$("$verify" "$output/$1.png" --point "$2") || return 1
  read -r x y <<< "$point"
  send_input "$1" tap -x "$x" -y "$y"
}

result=0
tap_visible login 'Continue with email' || true
sleep 3
capture email
# Only try the accessibility label if the login screen is still visible.
# This also handles an OCR line split across multiple observations.
if "$verify" "$output/email.png" Google Apple 'Continue with email' '!Send code' >/dev/null; then
  send_input email-label tap --label 'Continue with email' --wait-timeout 5 || true
  sleep 3
  capture email
fi
if ! "$verify" "$output/email.png" 'Send code'; then
  echo "::warning::Could not open the email form. Continuing to the independent bell checks."
  result=1
fi
xcrun simctl terminate "$device" "$bundle"

# A cold hosted simulator has taken 225 seconds to launch, lock and accept
# permission. Give it time before the first bell, outside the recording.
first_bell=330
phase=45
start=$(date +%s)
schedule=$(python3 - "$start" "$first_bell" "$phase" <<'PY'
import datetime as dt, json, sys
now, bell, phase = map(int, sys.argv[1:])
def label(t):
    return dt.datetime.fromtimestamp(now + t).strftime("%-I:%M %p")
def period(title, room, color, start, end):
    return dict(title=title, room=room, color=color, start=now+start, end=now+end,
                startsAt=label(start), endsAt=label(end))
morning = dt.datetime.fromtimestamp(now + bell + 3 * phase) + dt.timedelta(days=1)
while morning.weekday() >= 5:
    morning += dt.timedelta(days=1)
morning = morning.replace(hour=8, minute=0, second=0, microsecond=0)
next_day = dict(dateLabel=morning.strftime("%A, %b %-d"), title="Physics", room="Room 303",
                start=int(morning.timestamp()), startsAt="8:00 AM")
print(json.dumps(dict(sample=False, nextDay=next_day, periods=[
    period("Algebra", "Room 101", "#1179ac", -90, bell),
    period("English", "Room 204", "#4f46e5", bell + phase, bell + 2 * phase),
    period("Lunch", "Cafeteria", "#137353", bell + 2 * phase, bell + 3 * phase),
])))
PY
)
SIMCTL_CHILD_QUASAR_BELL_CHECK="$schedule" xcrun simctl launch "$device" "$bundle"
# Wait for the signed-out React tree to mount and request the activity.
# A returned PID can still mean the app is on its launch screen.
for attempt in 1 2 3; do
  sleep 4
  capture bell-launch
  if "$verify" "$output/bell-launch.png" Google Apple email; then break; fi
done
sleep 2
send_input lock button lock
sleep 2
send_input home button home
sleep 3
# On a fresh simulator the first card can ask for permission.
capture bell-initial
if tap_visible bell-initial Allow; then sleep 2; fi

wait_until() {
  local delay=$((start + $1 - $(date +%s)))
  if (( delay > 0 )); then sleep "$delay"; fi
}

echo "Lock Screen setup took $(( $(date +%s) - start )) seconds. First bell at ${first_bell}s, then every ${phase}s."
# Leave time for a slow recorder launch. Avoid other simulator I/O until
# the recording is complete, including all five screenshot requests.
wait_until $((first_bell - 95))
xcrun simctl io "$device" recordVideo --codec=h264 "$output/bells.mp4" &
recording=$!
finish_recording() {
  kill -INT "$recording" 2>/dev/null || true
  # Bound finalization if CoreSimulator stops responding while encoding.
  for _ in {1..15}; do
    if ! kill -0 "$recording" 2>/dev/null; then break; fi
    sleep 1
  done
  kill -TERM "$recording" 2>/dev/null || true
  wait "$recording" || true
}
trap finish_recording EXIT

wait_until $((first_bell + 3 * phase + 22))
elapsed=$(( $(date +%s) - start - first_bell ))
trap - EXIT
finish_recording
"$output/capture-bells" "$output/bells.mp4" "$elapsed" "$phase"
lunch=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["periods"][-1]["startsAt"])' <<< "$schedule")
next_day=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["nextDay"]["dateLabel"])' <<< "$schedule")

# Check the outgoing class is gone, since the next class was already in
# the previous card's footer. Report every mismatch in the same run.
"$verify" "$output/bell-current.png" Algebra English 'ENDS IN' "--timer-gap=$phase" || result=1
"$verify" "$output/bell-passing.png" English Lunch 'STARTS IN' '!Algebra' "--timer-gap=$phase" || result=1
"$verify" "$output/bell-next.png" English Lunch 'ENDS IN' '!Algebra' "$lunch" || result=1
"$verify" "$output/bell-adjacent.png" Lunch Cafeteria 'ENDS IN' '!English' '!Last period' || result=1
# The simulator can suspend the app past the final bell. Only accept a
# verified dismissal on a visible Lock Screen or the actual next-day card.
if "$verify" "$output/bell-finished.png" --lock-clock '!Quasar' '!Physics' '!Lunch' '!Next school day' '!Open Quasar' "!School's out"; then
  echo "Live Activity dismissed after the final bell."
else
  "$verify" "$output/bell-finished.png" 'Next school day' Physics "$next_day" 'Room 303' '8:00 AM' '!Lunch' "!School's out" || result=1
fi
exit "$result"
