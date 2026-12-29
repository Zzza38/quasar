#!/bin/bash
set -euo pipefail

device=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
devices = json.load(sys.stdin)["devices"]
ios = sorted((runtime for runtime in devices if ".iOS-" in runtime),
             key=lambda name: tuple(map(int, re.findall(r"\d+", name.split(".iOS-")[1]))), reverse=True)
print(next(d["udid"] for runtime in ios for d in devices[runtime] if d["name"].startswith("iPhone")))
')
xcrun swiftc modules/quasar-live/apple/BellSchedule.swift live/check-schedule.swift -o "$RUNNER_TEMP/check-schedule"
"$RUNNER_TEMP/check-schedule"

# The companion is provisioned separately. Check its Swift code without
# requiring an installed watchOS simulator runtime on the phone build runner.
if watch_sdk=$(xcrun --sdk watchsimulator --show-sdk-path 2>/dev/null); then
  xcrun swiftc -typecheck -parse-as-library -sdk "$watch_sdk" \
    -target "$(uname -m)-apple-watchos11.0-simulator" \
    modules/quasar-live/apple/{BellSchedule,ScheduleStore}.swift \
    live/Countdown.swift watch/QuasarWatch.swift
fi

# Keep the simulator off while the runner compiles both binaries.
xcrun swiftc verify-launch.swift -o "$RUNNER_TEMP/verify-launch"
xcrun swiftc live/capture-bells.swift -o "$RUNNER_TEMP/capture-bells"
xcodebuild -workspace ios/QuasarPreview.xcworkspace \
  -scheme QuasarPreview -configuration Release \
  -destination "platform=iOS Simulator,id=$device" \
  -derivedDataPath "$RUNNER_TEMP/simulator" \
  ONLY_ACTIVE_ARCH=YES build -quiet
app="$RUNNER_TEMP/simulator/Build/Products/Release-iphonesimulator/QuasarPreview.app"
test -s "$app/main.jsbundle"
test -x "$app/PlugIns/QuasarActivity.appex/QuasarActivity"
test -s "$app/PlugIns/QuasarActivity.appex/Manrope_800ExtraBold.ttf"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Info.plist")" = \
  "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/PlugIns/QuasarActivity.appex/Info.plist")"
test "$(/usr/libexec/PlistBuddy -c 'Print :NSSupportsLiveActivities' "$app/Info.plist")" = true
# Save the unmodified simulator binary before installing. The simulator's
# data container and the test schedule aren't part of this archive.
ditto -c -k --norsrc --keepParent "$app" "$RUNNER_TEMP/QuasarPreview-simulator.zip"
xcrun simctl bootstatus "$device" -b
open -g "$(xcode-select -p)/Applications/Simulator.app" --args -CurrentDeviceUDID "$device" || true
xcrun simctl list devices booted
launch_log="$RUNNER_TEMP/quasar-launch.log"
save_crash_reports() {
  # Include crashes on relaunch as well as the first launch. Only keep
  # reports from this preview created after the simulator app was built.
  local directory report
  crashed=0
  for directory in "$HOME/Library/Logs/DiagnosticReports" "$HOME/Library/Developer/CoreSimulator/Devices/$device/data/Library/Logs/CrashReporter"; do
    for report in "$directory"/{QuasarPreview,QuasarActivity}*.ips; do
      if [[ -f "$report" && "$report" -nt "$RUNNER_TEMP/QuasarPreview-simulator.zip" ]]; then
        cp "$report" "$RUNNER_TEMP/"
        echo "::error::Simulator crash. See ${report##*/}."
        crashed=1
      fi
    done
  done
}
cleanup() {
  if [[ -f "$launch_log" ]]; then tail -100 "$launch_log"; fi
  if [[ -n "${console_pid:-}" ]]; then kill "$console_pid" 2>/dev/null || true; fi
  xcrun simctl shutdown "$device" || true
}
trap cleanup EXIT
xcrun simctl install "$device" "$app"
# Stream stdout and stderr from launch, including crashes before React mounts.
xcrun simctl launch --console "$device" com.getquasarapp.preview >"$launch_log" 2>&1 &
console_pid=$!
for attempt in 1 2 3 4 5; do
  sleep 5
  xcrun simctl io "$device" screenshot "$RUNNER_TEMP/login.png"
  if ! kill -0 "$console_pid" 2>/dev/null; then
    echo "::error::Quasar exited before sign-in appeared."
    break
  fi
  if "$RUNNER_TEMP/verify-launch" "$RUNNER_TEMP/login.png" Google Apple email '!Algebra' '!sample'; then
    # Preserve both IPAs if an interaction fails. The final workflow step
    # still fails this same job unless the whole screen check passed.
    lock_status=0
    bash live/check-lock.sh "$device" 2>&1 | tee "$RUNNER_TEMP/lock-check.log" || lock_status=$?
    save_crash_reports
    if (( lock_status )); then
      echo "::warning::Simulator interactions failed. See the screenshots and input logs."
    elif (( ! crashed )); then
      touch "$RUNNER_TEMP/lock-check-passed"
    fi
    exit 0
  fi
done
save_crash_reports
xcrun simctl spawn "$device" log show --last 5m --style compact --predicate 'process == "QuasarPreview"' | tail -150
exit 1
