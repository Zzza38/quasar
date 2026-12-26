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
"$axe" tap --udid "$device" --label 'Continue with email' --wait-timeout 5
sleep 2
capture email
"$verify" "$output/email.png" 'Send code'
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
    period("Algebra", "Room 101", "#1179ac", -90, 35),
    period("English", "Room 204", "#4f46e5", 55, 75),
    period("Lunch", "Cafeteria", "#137353", 75, 95),
])))
PY
)
SIMCTL_CHILD_QUASAR_BELL_CHECK="$schedule" xcrun simctl launch "$device" "$bundle"
sleep 6
"$axe" button lock --udid "$device"
sleep 2
"$axe" button home --udid "$device"
sleep 3
# On a fresh simulator the first card can ask for permission.
if "$axe" tap --udid "$device" --label Allow; then sleep 2; fi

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

# Don't launch, tap or wake the app between captures. Check the outgoing
# class is gone, since the next class was already in the old card's footer.
result=0
check_at() {
  local delay=$((start + $1 - $(date +%s)))
  local file="bell-$2"
  shift 2
  if (( delay > 0 )); then sleep "$delay"; fi
  capture "$file"
  "$verify" "$output/$file.png" "$@" || result=1
}
check_at 20 current Algebra English 'ENDS IN'
check_at 42 passing English Lunch 'STARTS IN' '!Algebra'
check_at 62 next English Lunch 'ENDS IN' '!Algebra'
check_at 82 adjacent Lunch Cafeteria '!English'
check_at 102 finished "School's out" '!Lunch'
exit "$result"
