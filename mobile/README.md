# Quasar mobile preview

This Expo Go prototype runs the sample school day from Quasar's schedule engine. Tap a period to advance the simulated clock. Reset returns to 23 minutes into the first class. No login, account data, or network API is connected. Live Activities, widgets and watchOS require separate native targets.

The React Native screen follows the dark Ocean theme. Tap the countdown to switch between minutes and seconds. Schedule scrolls to the timeline and Today returns to the top. Tasks, Classes and People are disabled in this sample.

Run commands in this directory with Node 24 and pnpm 12. The web app keeps its own npm lockfile.

- `pnpm install --frozen-lockfile` installs the mobile dependencies.
- `pnpm check` checks the types.
- `pnpm bundle` exports iOS and Android Hermes bundles into the ignored dist directory. They require a native runtime.
- Follow the repository preview rules before starting Metro. Set DATABASE_PATH to the private snapshot outside this directory. Set EXPO_PACKAGER_PROXY_URL to the private Tailscale HTTPS origin and run `pnpm start --port 8187` with the matching port. Open that origin with the exps:// scheme in Expo Go.

Each command that runs the app or compiler first copies the shared schedule sources and app icon into generated/. Edit the originals and restart after changing them.

## Local rendering

Run `pnpm exec playwright install --with-deps chromium webkit` once on a test machine. Run `pnpm test` to export the React Native Web version and exercise it in WebKit and Chromium. The tests load files directly from the export through Playwright's request interception. Screenshots are written under test-results. These tests don't run UIKit or verify signing.

## SideStore build

The Unsigned iOS preview workflow builds the sample app on macOS for physical iPhones on pull requests that change the mobile app or its shared sources. The job needs no Apple account. Download the Quasar-unsigned artifact from the Actions run within seven days, unzip the download once, then open Quasar-unsigned.ipa in SideStore. Keep the IPA itself zipped. SideStore must sign and refresh the installed app with your personal account. The artifact retention period is independent of the device provisioning period.

Only the sample schedule is bundled. Keep private files and account credentials out of this public build. The preview has no extensions or Watch target.

## iPhone launch check

The Expo template registers its Swift scene delegate as `@objc(SceneDelegate)`. The scene manifest in app.json must use that runtime name so UIKit can start React Native. Recheck the generated SceneDelegate.swift after changing Expo versions.

Before packaging an IPA, the macOS job launches a Release build on an iPhone simulator and checks the screen for Algebra and English. The Quasar-simulator artifact contains the simulator screenshot. This catches a blank window even when the process stays alive. SideStore signing and installation still need a physical device.
