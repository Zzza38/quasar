#!/bin/bash
set -euo pipefail

# SideStore reads entitlements from the Mach-O signature before re-signing.
# Add an ad hoc signature to a copy, keeping the original unsigned IPA intact.
app="$1"
out="$2"
if [[ -d "$app/Watch" ]]; then
  echo "Build the phone-only project before packaging for SideStore." >&2
  exit 1
fi
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir "$root/Payload"
copy="$root/Payload/QuasarPreview.app"
ditto "$app" "$copy"
widget="$copy/PlugIns/QuasarActivity.appex"
entitlements="$(dirname "$0")/Schedule.entitlements"
for framework in "$copy"/Frameworks/*.framework "$widget"/Frameworks/*.framework; do
  if [[ -d "$framework" ]]; then
    codesign --force --sign - --timestamp=none "$framework"
  fi
done
for target in "$widget" "$copy"; do
  codesign --force --sign - --timestamp=none --entitlements "$entitlements" --generate-entitlement-der "$target"
  codesign --verify "$target"
  codesign -d --entitlements - --xml "$target" 2>/dev/null >"$root/check.plist"
  group=$(/usr/libexec/PlistBuddy -c 'Print :com.apple.security.application-groups:0' "$root/check.plist")
  test "$group" = group.com.getquasarapp.preview.schedule
  test ! -f "$target/embedded.mobileprovision"
done
ditto -c -k --norsrc --keepParent "$root/Payload" "$out"
unzip -tq "$out"
