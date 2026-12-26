#!/bin/bash
# Exercise SpringBoard's archived activity without a server, Apple ID or APNs.
set -euo pipefail
device=$1
bundle=com.getquasarapp.preview
output=${RUNNER_TEMP:?}
verify="$output/verify-launch"
mkdir -p "$output/axe"
archive=AXe-macOS-v2.3.0-universal.tar.gz
curl --retry 3 --max-time 60 -fsSL "https://github.com/cameroncooke/AXe/releases/download/v2.3.0/$archive" -o "$output/$archive"
echo "30ce35792b98bf65374383ff68c764a55241402b4948f8bf660b156ddcb0357a  $output/$archive" | shasum -a 256 -c -
tar -xzf "$output/$archive" -C "$output/axe"
axe=$(find "$output/axe" -type f -name axe -print | sed -n '1p')
test -x "$axe"

capture() {
  xcrun simctl io "$device" screenshot "$output/$1.png"
}

# Cold simulators can refuse the first input or time out acquiring the
# accessibility tree. Use the visible control's exact location and log
# the transport receipt. Never repeat a hardware press that may have landed.
send_input() {
  local name=$1 log attempt
  shift
  for attempt in 1 2 3; do
    log="$output/input-$name-$attempt.log"
    if "$axe" "$@" --udid "$device" --verbose >"$log" 2>&1; then return 0; fi
    tail -20 "$log"
    grep -qi 'no input was sent' "$log" || return 1
    sleep 2
  done
  return 1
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

start=$(date +%s)
schedule=$(python3 - "$start" <<'PY'
import datetime as dt, json, sys
now = int(sys.argv[1])
def label(t):
    return dt.datetime.fromtimestamp(now + t).strftime("%I:%M %p")
def period(title, room, color, start, end):
    return dict(title=title, room=room, color=color, start=now+start, end=now+end,
                startsAt=label(start), endsAt=label(end))
print(json.dumps(dict(sample=False, periods=[
    period("Algebra", "Room 101", "#1179ac", -90, 60),
    period("English", "Room 204", "#4f46e5", 85, 110),
    period("Lunch", "Cafeteria", "#137353", 110, 135),
])))
PY
)
SIMCTL_CHILD_QUASAR_BELL_CHECK="$schedule" xcrun simctl launch "$device" "$bundle"
sleep 6
send_input lock button lock
sleep 2
send_input home button home
sleep 3
# On a fresh simulator the first card can ask for permission.
capture bell-initial
if tap_visible bell-initial Allow; then sleep 2; fi

# A continuous recording also shows the transition between OCR checkpoints.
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

# Don't launch, tap or wake the app between captures. Run Vision afterwards
# so a slow recognition pass can't push a capture past the following bell.
capture_at() {
  local delay=$((start + $1 - $(date +%s)))
  if (( delay > 0 )); then sleep "$delay"; fi
  capture "bell-$2"
}
capture_at 38 current
capture_at 68 passing
capture_at 93 next
capture_at 118 adjacent
capture_at 143 finished
trap - EXIT
finish_recording

# Check the outgoing class is gone, since the next class was already in
# the previous card's footer. Report every mismatch in the same run.
"$verify" "$output/bell-current.png" Algebra English 'ENDS IN' || result=1
"$verify" "$output/bell-passing.png" English Lunch 'STARTS IN' '!Algebra' || result=1
"$verify" "$output/bell-next.png" English Lunch 'ENDS IN' '!Algebra' || result=1
"$verify" "$output/bell-adjacent.png" Lunch Cafeteria '!English' || result=1
"$verify" "$output/bell-finished.png" "School's out" '!Lunch' || result=1
exit "$result"
