# Quasar mobile preview

Quasar uses React Native on iOS and Android. Without an account, Today shows a sample day. Tap a period to move the simulated clock or Reset demo to start over. Sign in switches the app to the live workspace and the school’s local time.

## Connect a device

1. Sign in at https://getquasarapp.com in a regular browser. Join the private mobile beta under Account → Betas.
2. In Account → Connect mobile app, generate a single-use code. Copy it into Sign in in the native app within two minutes. The beta join code and the sign-in code are different.
3. The app saves a device credential in SecureStore. Sign out revokes this device. Disconnect all mobile apps in the browser revokes all devices and outstanding codes. Leaving the beta also disconnects devices.

Changes go to the live account. The client uses Quasar’s account-scoped API for writes, including the original revision for task and schedule edits. Pull to refresh or return to the app to check for changes. Saving requires a connection. Keep the editor open if a request fails. The preview does not yet include the website’s durable offline queue, every editor option, native push, Home Screen widgets or watchOS.

## Live Activities on iPhone

On Today, tap Start Live Activity and allow Quasar on the Lock Screen. Class names and rooms can be visible while locked. Tap End Live Activity on Today to stop sharing them. The sample day works without an account. Jump to another period to test the transition.

iOS runs the countdown and progress bar while the app sleeps. At the bell the card asks you to open Quasar to refresh. While Quasar is active it updates the same card as periods change. Automatic background schedule updates would require additional work. Dynamic Island shows a small sparkle and countdown.

## Development

Run commands in this directory with Node 24 and pnpm 12. The web app keeps its own npm lockfile.

- `pnpm install --frozen-lockfile` installs the mobile dependencies.
- `pnpm check` checks the types.
- `pnpm bundle` exports iOS and Android Hermes bundles into the ignored dist directory. They require a native runtime.
- Follow the repository preview rules before starting Metro. Set DATABASE_PATH to the private snapshot outside this directory. Set EXPO_PACKAGER_PROXY_URL to the private Tailscale HTTPS origin and run `pnpm start --port 8187` with the matching port. Open that origin with the exps:// scheme in Expo Go.

Each command that runs the app or compiler first copies the shared schedule sources and app icon into generated/. Edit the originals and restart after changing them.

## Local rendering

Run `pnpm exec playwright install --with-deps chromium webkit` once on a test machine. Run `pnpm test` to export the React Native Web version and exercise it in WebKit and Chromium. The tests load files directly from the export and intercept API requests with synthetic fixtures. The server tests in src/app/api/mobile exercise the real sync router against a temporary database. Screenshots are written under test-results. These tests don't run UIKit or verify signing.

## SideStore build

The Unsigned iOS preview workflow builds the React Native app on macOS for physical iPhones on pull requests that change the mobile app or its shared sources. The job needs no Apple account. Download the Quasar-unsigned artifact from the Actions run within seven days, unzip the download once, then open Quasar-unsigned.ipa in SideStore. Keep the IPA itself zipped. SideStore must sign and refresh the installed app with your personal account. The artifact retention period is independent of the device provisioning period.

Only the sample schedule is bundled. Keep private files and account credentials out of this public build. Keep the QuasarActivity extension when signing in SideStore. It needs its own App ID. Removing the extension disables the Lock Screen card. The preview has no Watch target.

## iPhone launch check

The Expo template registers its Swift scene delegate as `@objc(SceneDelegate)`. The scene manifest in app.json must use that runtime name so UIKit can start React Native. Recheck the generated SceneDelegate.swift after changing Expo versions.

Before packaging an IPA, the macOS job launches a Release build on an iPhone simulator and checks the screen for Algebra and English. The Quasar-simulator artifact contains the simulator screenshot. This catches a blank window even when the process stays alive. SideStore signing and installation still need a physical device.
