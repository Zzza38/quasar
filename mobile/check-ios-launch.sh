#!/bin/bash
set -euo pipefail

device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
print(next(d["udid"] for runtime, group in devices.items() if ".iOS-" in runtime
           for d in group if d["name"].startswith("iPhone")))
')
xcrun simctl bootstatus "$device" -b
xcodebuild -workspace ios/QuasarPreview.xcworkspace \
  -scheme QuasarPreview -configuration Release \
  -destination "platform=iOS Simulator,id=$device" \
  -derivedDataPath "$RUNNER_TEMP/simulator" \
  ONLY_ACTIVE_ARCH=YES build -quiet
app="$RUNNER_TEMP/simulator/Build/Products/Release-iphonesimulator/QuasarPreview.app"
test -s "$app/main.jsbundle"
xcrun simctl install "$device" "$app"
xcrun simctl launch "$device" com.getquasarapp.preview
xcrun swiftc verify-launch.swift -o "$RUNNER_TEMP/verify-launch"
for attempt in 1 2 3 4 5; do
  sleep 3
  xcrun simctl io "$device" screenshot "$RUNNER_TEMP/today.png"
  if "$RUNNER_TEMP/verify-launch" "$RUNNER_TEMP/today.png"; then
    exit 0
  fi
done
xcrun simctl spawn "$device" log show --last 2m --style compact --predicate 'process == "QuasarPreview"' | tail -100
exit 1
