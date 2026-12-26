#!/bin/bash
# Exercise SpringBoard's archived activity without a server, Apple ID or APNs.
set -euo pipefail
device=$1
bundle=com.getquasarapp.preview
output=${RUNNER_TEMP:?}
verify="$output/verify-launch"
mkdir -p "$output/axe"
# AXe 2.3 rejects hardware buttons when a hosted simulator takes over a
# second to refresh its display. 1.8 sends the button event directly to
# the selected simulator. Confirm what actually happened from screenshots.
version=v1.8.0
archive=AXe-macOS-$version-universal.tar.gz
curl --retry 3 --max-time 60 -fsSL "https://github.com/cameroncooke/AXe/releases/download/$version/$archive" -o "$output/$archive"
echo "7b76340b72e90d0f211bc7c4636f15009076eff07acef2f2b632b175debd8834  $output/$archive" | shasum -a 256 -c -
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
    period("Algebra", "Room 101", "#1179ac", -90, 90),
    period("English", "Room 204", "#4f46e5", 120, 150),
    period("Lunch", "Cafeteria", "#137353", 150, 180),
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
  echo "Capturing $2 at $(( $(date +%s) - start )) seconds"
  capture "bell-$2"
}
capture_at 55 current
capture_at 100 passing
capture_at 130 next
capture_at 160 adjacent
capture_at 190 finished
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
