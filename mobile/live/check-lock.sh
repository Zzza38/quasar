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

# Log each hardware press separately so we can match it to the screen.
send_input() {
  local log="$output/input-$1.log"
  shift
  echo "Simulator input: $*" | tee "$log"
  "$axe" "$@" --udid "$device" 2>&1 | tee -a "$log"
}
tap_visible() {
  local frame=$1 point x y
  shift
  point=$("$verify" "$output/$frame.png" --point "$@") || return 1
  read -r x y <<< "$point"
  send_input "$frame" tap -x "$x" -y "$y"
}

open_email() {
  local attempt retries=0
  tap_visible login 'Continue with email' || true
  for attempt in 1 2 3 4; do
    sleep 3
    if ! capture email; then continue; fi
    if "$verify" "$output/email.png" 'Send code'; then return 0; fi
    # AXe can report a successful tap while the screen stays unchanged.
    # Recheck the login options before retrying, then only observe.
    if (( attempt < 4 )) && "$verify" "$output/email.png" Google Apple 'Continue with email' '!Send code' >/dev/null; then
      retries=$((retries + 1))
      case $retries in
        1) send_input email-label tap --label 'Continue with email' --wait-timeout 5 || true ;;
        2) tap_visible email 'Continue with email' || true ;;
      esac
    fi
  done
  return 1
}

result=0
if ! open_email; then
  echo "::warning::Could not open the email form. Continuing to the independent bell checks."
  result=1
fi

# On Intel, simctl has taken 110 seconds to deliver its first video frame.
# Budget this separately from the permission prompt on both launches.
lead=95
if [[ $(uname -m) == x86_64 ]]; then lead=210; fi
phase=45
setup_margin=60
cold_setup=600
# Both Mac architectures have taken over nine minutes to grant permission.
first_bell=$((cold_setup + setup_margin + lead))

# A returned PID can still mean the app is on its launch screen.
wait_for_login() {
  local frame=$1 attempt
  for attempt in 1 2 3 4 5; do
    sleep 5
    if capture "$frame" && "$verify" "$output/$frame.png" Google Apple email; then return 0; fi
  done
  echo "::error::Could not verify Quasar after $frame."
  return 1
}

launch_day() {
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
  request_day "$1"
}

request_day() {
  local console="$output/quasar-fixture-$1.log" status requested
  request_ready=0
  requested=$(date +%s)
  # The schedule is a launch environment variable. Start a fresh process
  # even if iOS already restored Quasar after the simulator rebooted.
  # Clear the log before starting the background command. The first poll
  # must never read a ready message left by an earlier invocation.
  : >"$console"
  SIMCTL_CHILD_QUASAR_BELL_CHECK="$schedule" xcrun simctl launch --console --terminate-running-process \
    "$device" "$bundle" >>"$console" 2>&1 &
  local launcher=$!
  # React requests the activity after restoring the signed-out session.
  # A slow simulator can spend all five screenshots on the launch screen
  # before that happens. Give the new process its full startup window first.
  for _ in {1..60}; do
    if grep -q '^QUASAR_BELL_CHECK ' "$console" || ! kill -0 "$launcher" 2>/dev/null; then break; fi
    sleep 2
  done
  # The last write can arrive between the first read and the process exit.
  status=$(grep -m1 '^QUASAR_BELL_CHECK ' "$console" || true)
  grep '^QUASAR_BELL_TRACE ' "$console" || true
  if [[ -n $status ]]; then
    echo "$status"
  elif kill -0 "$launcher" 2>/dev/null; then
    echo "Timed out waiting for Quasar to confirm the Live Activity request."
  else
    echo "Simulator launch exited before Quasar confirmed the Live Activity request."
  fi
  echo "Checked the Live Activity request after $(( $(date +%s) - requested ))s."
  if [[ $status == 'QUASAR_BELL_CHECK ready' ]]; then
    # Require fresh sign-in pixels even when the native request succeeded.
    if ! wait_for_login bell-launch; then
      tail -30 "$console"
      return 1
    fi
    request_ready=1
  else
    # Keep evidence from each failed start across the simulator reboot.
    capture "bell-launch-failed-$1" || true
    tail -30 "$console"
  fi
}

show_lock_screen() {
  local stage=$1 frame=$2 action=${3:-lock} cycle home clock=--lock-clock
  # A card can be absent on Always On even when ActivityKit accepted it.
  # Verify dismissal with the display awake after returning to Quasar.
  if [[ $stage == return ]]; then clock=--awake-lock; fi
  for cycle in 1 2; do
    if [[ $action == lock || $cycle == 2 ]]; then
      send_input "$stage-$cycle-lock" button lock
      sleep 5
      # Home can unlock an already awake phone. A sleeping simulator can
      # also refuse a screenshot, so wake it only when needed.
      if capture "$frame" && "$verify" "$output/$frame.png" "$clock"; then return 0; fi
    fi
    wake_sent=1
    send_input "$stage-$cycle-wake" button home
    home=0
    for _ in 1 2 3 4; do
      sleep 5
      if ! capture "$frame"; then home=0; continue; fi
      # The first frame after Home can still be the Always On display.
      if "$verify" "$output/$frame.png" --awake-lock; then return 0; fi
      # A stale app frame or a blank screen is never a reason to toggle
      # the lock again. Require the app grid in two fresh captures.
      if "$verify" "$output/$frame.png" Search Utilities 'Quasar Preview' >/dev/null; then
        home=$((home + 1))
        if (( home == 2 )); then break; fi
      else
        home=0
      fi
    done
    if (( home < 2 || cycle == 2 )); then break; fi
    echo "Confirmed Home Screen twice. Trying the lock again."
    cp "$output/$frame.png" "$output/bell-$stage-home.png"
  done
  echo "Could not verify the Lock Screen during $stage."
  return 1
}

prepare_lock() {
  local attempt=0 taps=0 confirm=0 frame="$output/bell-initial.png" prompt empty=$((run == 2))
  local absent=('!Quasar' '!Algebra' '!English' '!Lunch' '!Physics' '!Next school day'
                '!Room 101' '!Room 204' '!Cafeteria' '!ENDS IN' '!STARTS IN' '!Allow' '!Live Activities')
  sleep 2
  wake_sent=0
  show_lock_screen start bell-initial || return 0
  while (( attempt < 4 || confirm )); do
    attempt=$((attempt + 1))
    confirm=0
    if (( attempt > 1 )); then
      sleep 5
      if ! capture bell-initial; then empty=0; continue; fi
    fi
    if "$verify" "$frame" --lock-clock Algebra Quasar 'ENDS IN' --dimmed-countdown >/dev/null ||
       "$verify" "$frame" --dimmed-lock '!Swipe up to open' >/dev/null; then
      if (( wake_sent )); then empty=0; continue; fi
      if (( empty )) && ! "$verify" "$frame" "${absent[@]}" >/dev/null; then empty=0; fi
      echo "The Lock Screen is dimmed. Waking the display."
      cp "$frame" "$output/bell-dimmed.png"
      show_lock_screen start bell-initial wake || return 0
      attempt=0
      continue
    fi
    if ! "$verify" "$frame" --awake-lock Algebra Quasar 'ENDS IN' --one-countdown; then
      if (( empty )) && ! "$verify" "$frame" --awake-lock "${absent[@]}" >/dev/null; then empty=0; fi
      continue
    fi
    empty=0
    if "$verify" "$frame" 'Allow Live Activities' >/dev/null; then
      # AXe can report success without closing the prompt. Locate the
      # button again on each fresh frame and always observe the last tap.
      if (( taps >= 3 || attempt > 4 )); then continue; fi
      taps=$((taps + 1))
      prompt="bell-permission-$run-$taps"
      cp "$frame" "$output/$prompt.png"
      tap_visible "$prompt" Allow 'Always Allow' || true
      confirm=1
    elif (( attempt > 1 )) && "$verify" "$frame" '!Allow' >/dev/null; then
      # A previously approved card can appear before a follow-up prompt.
      card_ready=1
      return 0
    fi
  done
  # Only a full set of four awake, card-free frames permits an unlock.
  # A partial card, prompt, missing capture or uncertain display blocks it.
  empty_lock=$empty
}

wait_until() {
  local delay=$((start + $1 - $(date +%s)))
  if (( delay > 0 )); then sleep "$delay"; fi
}

# A cold host can miss the card altogether or finish permission setup
# after the last bell. Reboot once before recording, without relying on a
# missing card to reopen the app. Keep the installation and permissions.
for run in 1 2; do
  empty_lock=0
  card_ready=0
  launch_day "$run"
  if (( request_ready )); then prepare_lock; fi
  setup=$(( $(date +%s) - start ))
  if (( card_ready && setup <= first_bell - lead )); then break; fi
  if (( run == 2 )); then break; fi
  echo "Setup took ${setup}s. ActivityKit ready: $request_ready. Card visible: $card_ready. Restarting the simulator."
  if [[ -s $output/bell-initial.png ]]; then cp "$output/bell-initial.png" "$output/bell-restart.png"; fi
  xcrun simctl shutdown "$device"
  xcrun simctl bootstatus "$device" -b
  # A missing card leaves the first permission prompt unmeasured. The tap
  # alone has taken over five minutes on a slow host.
  retry_setup=$setup
  if (( ! card_ready )); then
    retry_setup=$((setup + 360))
    if (( retry_setup < cold_setup )); then retry_setup=$cold_setup; fi
  fi
  first_bell=$((retry_setup + setup_margin + lead))
  echo "Retrying with the first bell at ${first_bell}s, including ${lead}s for recorder startup."
done
# ActivityKit can report an active request while SpringBoard never shows
# a card. Reopen once on the warm simulator, keeping the same absolute
# schedule and recording deadline. Never unlock over a visible prompt.
if (( run == 2 && request_ready && empty_lock && setup + 120 <= first_bell - lead )); then
  echo "Four awake Lock Screen checks missed Quasar. Requesting a fresh activity for the same bells."
  mv "$output/bell-initial.png" "$output/bell-before-relaunch.png"
  mv "$output/bell-launch.png" "$output/bell-launch-before-relaunch.png"
  send_input relaunch button home
  sleep 2
  run=3
  request_day "$run"
  if (( request_ready )); then prepare_lock; fi
  setup=$(( $(date +%s) - start ))
fi
echo "Lock Screen setup took ${setup}s. First bell at ${first_bell}s, then every ${phase}s."
if (( ! card_ready )); then
  echo "::error::Could not verify Quasar's Live Activity before recording. ActivityKit ready: $request_ready."
  # A successful ActivityKit request doesn't guarantee the extension rendered.
  # Regular widget placeholder reloads can fill the entire log tail.
  # Keep the scoped history as well as the most recent messages.
  xcrun simctl spawn "$device" log show --last 30m --style compact --info \
    --predicate '(process == "QuasarActivity" OR ((process == "liveactivitiesd" OR process == "chronod" OR process == "SpringBoard") AND eventMessage CONTAINS "com.getquasarapp.preview")) AND NOT (eventMessage CONTAINS "QuasarSchedule")' \
    > "$output/bell-activity.log" || true
  tail -80 "$output/bell-activity.log"
  exit 1
fi
if (( setup > first_bell - phase )); then
  echo "::error::Not enough time left to record the first class after resetting the test day."
  exit 1
fi
# Leave time for a slow recorder launch. Avoid other simulator I/O until
# the recording is complete, including all screenshot requests.
wait_until $((first_bell - lead))
echo "Starting simulator recorder $((start + first_bell - $(date +%s)))s before the first bell."
xcrun simctl io "$device" recordVideo --codec=h264 "$output/bells.mp4" &
recording=$!
finish_recording() {
  kill -INT "$recording" 2>/dev/null || true
  # CoreSimulator can take over a minute to finalize the MP4 on Intel.
  for _ in {1..90}; do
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
if ! "$output/capture-bells" "$output/bells.mp4" "$elapsed" "$phase"; then
  # Keep the failure, but still check the screenshots and the tap back
  # into Quasar if the recorder recovered the final frame.
  result=1
  [[ -s "$output/bell-finished.png" ]] || exit 1
fi
english=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["periods"][1]["startsAt"])' <<< "$schedule")
lunch=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["periods"][-1]["startsAt"])' <<< "$schedule")
next_day=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["nextDay"]["dateLabel"])' <<< "$schedule")

# Check the outgoing class is gone, since the next class was already in
# the previous card's footer. Report every mismatch in the same run.
today=('!Next school day' '!Physics' '!Room 303')
"$verify" "$output/bell-current.png" Algebra English 'ENDS IN' '!Lunch' '!STARTS IN' --one-countdown "$english" '!Allow Live Activities' "${today[@]}" || result=1
"$verify" "$output/bell-passing.png" English Lunch 'STARTS IN' '!Algebra' '!ENDS IN' --one-countdown "$lunch" "${today[@]}" || result=1
"$verify" "$output/bell-next-early.png" English 'ENDS IN' '!Algebra' '!STARTS IN' "--first-half=$phase" "${today[@]}" || result=1
"$verify" "$output/bell-next.png" English Lunch 'ENDS IN' '!Algebra' '!STARTS IN' --one-countdown "$lunch" "${today[@]}" || result=1
"$verify" "$output/bell-adjacent-early.png" Lunch 'ENDS IN' '!English' --no-footer "--first-half=$phase" "${today[@]}" || result=1
"$verify" "$output/bell-adjacent.png" Lunch Cafeteria 'ENDS IN' '!English' '!Last period' --no-footer --one-countdown "${today[@]}" || result=1
# The simulator can suspend the app past the final bell. Only accept a
# verified dismissal on a visible Lock Screen or the actual next-day card.
finished=('!Algebra' '!English' '!Lunch' '!ENDS IN' '!STARTS IN' "!School's out")
dismissed() {
  "$verify" "$output/$1.png" --awake-lock '!Quasar' '!Physics' '!Next school day' "${finished[@]}"
}
if dismissed bell-finished; then
  echo "Live Activity dismissed after the final bell."
elif "$verify" "$output/bell-finished.png" 'Next school day' Physics "$next_day" 'Room 303' '8:00 AM' "${finished[@]}"; then
  # Reopen from the fallback and look at the Lock Screen again. Neither a
  # stale screenshot of the card nor a blank screen can pass this check.
  tap_visible bell-finished Physics
  wait_for_login bell-returned
  show_lock_screen return bell-dismissed
  result_after_resume=1
  for attempt in 1 2 3; do
    if (( attempt > 1 )); then
      sleep 5
      capture bell-dismissed
    fi
    if dismissed bell-dismissed; then
      echo "Verified the old Live Activity was removed on return to Quasar."
      result_after_resume=0
      break
    fi
  done
  if (( result_after_resume )); then result=1; fi
else
  result=1
fi
exit "$result"
