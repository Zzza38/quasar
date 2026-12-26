#!/bin/bash
set -euo pipefail

device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
print(next(d["udid"] for runtime, group in devices.items() if ".iOS-" in runtime
           for d in group if d["name"].startswith("iPhone")))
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
xcodebuild -workspace ios/QuasarPreview.xcworkspace \
  -scheme QuasarPreview -configuration Release \
  -destination "platform=iOS Simulator,id=$device" \
  -derivedDataPath "$RUNNER_TEMP/simulator" \
  ONLY_ACTIVE_ARCH=YES build -quiet
app="$RUNNER_TEMP/simulator/Build/Products/Release-iphonesimulator/QuasarPreview.app"
test -s "$app/main.jsbundle"
test -x "$app/PlugIns/QuasarActivity.appex/QuasarActivity"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Info.plist")" = \
  "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/PlugIns/QuasarActivity.appex/Info.plist")"
test "$(/usr/libexec/PlistBuddy -c 'Print :NSSupportsLiveActivities' "$app/Info.plist")" = true
xcrun simctl bootstatus "$device" -b
launch_log="$RUNNER_TEMP/quasar-launch.log"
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
    bash live/check-lock.sh "$device"
    exit 0
  fi
done
# Capture only this preview's crash reports, never the runner's full diagnostics.
for directory in "$HOME/Library/Logs/DiagnosticReports" "$HOME/Library/Developer/CoreSimulator/Devices/$device/data/Library/Logs/CrashReporter"; do
  for report in "$directory"/QuasarPreview*.ips; do
    if [[ -f "$report" ]]; then cp "$report" "$RUNNER_TEMP/"; fi
  done
done
xcrun simctl spawn "$device" log show --last 5m --style compact --predicate 'process == "QuasarPreview"' | tail -150
exit 1
