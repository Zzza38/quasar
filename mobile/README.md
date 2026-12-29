# Quasar mobile preview

Quasar uses React Native on iOS and Android. A new install opens on sign-in. A saved device reconnects to the live workspace and uses the school’s local time. Signing out returns to sign-in. Release builds have no demo day.

## Connect a device

1. Sign in at https://getquasarapp.com and join the private mobile beta under Account → Betas.
2. In Quasar on the phone, use the same sign-in method. Google and Apple open the system browser. Confirm the account before returning to the app. Email accounts receive a six-digit code that lasts ten minutes.
3. If the browser can’t return to the app, open Account → Connect mobile app on the website. Generate a single-use code and paste it into Use a sign-in code on the phone within two minutes. The beta join code and the sign-in code are different.

The app saves a device credential in SecureStore. Sign out revokes this device. Disconnect all mobile apps in the browser revokes all devices and outstanding codes. Leaving the beta also disconnects devices.

The web server handles provider credentials. Apple requires a [Sign in with Apple Services ID](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web), the return URL `https://getquasarapp.com/api/auth/callback/apple`, and server-only `APPLE_CLIENT_ID` and `APPLE_CLIENT_SECRET` settings. Renew the client secret before it expires. When Apple is unconfigured the app explains this and offers Google or email. Accounts with the same email from different providers aren’t automatically linked.

Changes go to the live account. The client uses Quasar’s account-scoped API for writes, including the original revision for task and schedule edits. Pull to refresh or return to the app to check for changes. Saving requires a connection. Keep the editor open if a request fails. The preview does not yet include the website’s durable offline queue, every editor option or native push.

Choose Line, Block or Split in Account to change how the Now card shows the next class on your phone and on the web. Tap the countdown to switch to seconds. On Today or Schedule, tap a period to change its class, leave it unset or mark it free. A class assignment applies every time the period meets. Choose Adjust this day to edit times for one date.

## Live Activities on iPhone

On Today, tap Start Live Activity and allow Quasar on the Lock Screen. Class names and rooms can be visible while locked. Tap End Live Activity on Today to stop sharing them.

Quasar sends the remaining bells to iOS. The card moves through classes and passing time without a refresh button. One timer counts down to the next bell. The bottom row shows the following class and its scheduled start time in the school's time zone. The last class has no bottom row. A Live Activity can hold up to 16 periods, fewer with unusually long names or rooms. Reopen Quasar to sync schedule edits or load more classes. The Dynamic Island shows a small sparkle and countdown.

Quasar ends the activity at the last bell while the app is running. It also requests a background refresh for that time. [iOS decides when the refresh runs](https://developer.apple.com/documentation/backgroundtasks/bgtaskrequest/earliestbegindate), so a locked phone may keep the card until Quasar runs again. In the meantime the card shows the next school date, first class, room and start time when available. If the schedule did not sync or the preview did not fit, the card asks you to open Quasar. Tomorrow's schedule never starts a new activity on its own.

On iOS 17 or later, the **Dismiss Finished School Day** action in Shortcuts can clear the card without opening Quasar. To run it at your usual last bell, [add a Time of Day automation](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios) for school days, choose Run Immediately and select the action under Quasar Preview. Allow it to run when locked. If you have different dismissal times, you can add each one. The action checks the last bell synced to the activity and does nothing if any classes remain. It never starts an activity or clears your widget.

On a paired Apple Watch with watchOS 11 or later and an iPhone with iOS 18 or later, the Smart Stack can show a compact version of the Live Activity. It includes the class, room and countdown. The phone sends the activity to the watch.

## Schedule widgets

Open Quasar once, then add the Class schedule widget to the Home Screen in either size, or choose the rectangular Lock Screen widget. The medium widget also shows the following period. Quasar gives WidgetKit a timeline of class starts, breaks and ends. After the last bell, the widget and Watch can show a saved preview of the next school day, even offline. The preview expires when that first class starts. Open Quasar after school to load the full next day.

The app shares only display information with the widget, including class names, rooms, colors and times. Signing out removes the account schedule. Ending a Live Activity leaves the widget in place. The widget needs a shared App Group, and a signer that drops this permission can leave the widget unavailable.

## Apple Watch companion

The paired build includes a watchOS 11 app. It receives the same display data over Watch Connectivity, then uses the bell times on the watch to advance between classes. Open Quasar on the iPhone to send schedule changes. The watch can show the last synced day without a connection and needs the phone to get a new day.

The companion requires its own provisioning. The SideStore and unsigned phone downloads leave it out. Both phone downloads include the Smart Stack layout for forwarded Live Activities.

To run the companion in Xcode, use a fresh generated project. Run `pnpm prebuild:ios` followed by `QUASAR_WATCH=1 pod install --project-directory=ios` from this directory. In `ios/QuasarPreview.xcworkspace`, run QuasarPreview on the iPhone, then QuasarWatch on a paired Apple Watch. Sign in and open Today to check that the watch receives the schedule. For a phone-only build, use a fresh generated project with the normal `pod install --project-directory=ios`.

## Development

Run commands in this directory with Node 24 and pnpm 12. The web app keeps its own npm lockfile.

- `pnpm install --frozen-lockfile` installs the mobile dependencies.
- `pnpm check` checks the types and tests the next school date across weekends, daylight saving time, school closures and personal adjustments.
- `pnpm bundle` exports iOS and Android Hermes bundles into the ignored dist directory. They require a native runtime.
- `pnpm web:sample` produces a separate test export with a simulated day. `pnpm web`, `pnpm bundle` and `pnpm prebuild:ios` clear this fixture before generating release files.
- Follow the repository preview rules before starting Metro. Set DATABASE_PATH to the private snapshot outside this directory. Set EXPO_PACKAGER_PROXY_URL to the private Tailscale HTTPS origin and run `pnpm start --port 8187` with the matching port. Open that origin with the exps:// scheme in Expo Go.

Each command that runs the app or compiler first copies the shared schedule sources and app icon into generated/. Edit the originals and restart after changing them.

## Local rendering

Run `pnpm exec playwright install --with-deps chromium webkit` once on a test machine. Run `pnpm test` to export the React Native Web version and exercise it in WebKit and Chromium. The tests load files directly from the export and intercept API requests with synthetic fixtures. The server tests in src/app/api/mobile exercise the real sync router against a temporary database. Screenshots are written under test-results. These tests don't run UIKit or verify signing.

## SideStore build

The Unsigned iOS preview workflow builds the React Native app on macOS for physical iPhones on pull requests that change the mobile app or its shared sources. The job needs no Apple account. Download the Quasar-SideStore artifact from the Actions run within seven days, unzip the download once, then open Quasar-SideStore.ipa in SideStore. Keep the IPA itself zipped. This copy uses an ad hoc signature to carry the app and widget sharing entitlements. SideStore still needs to sign and refresh it with your personal account. The separate Quasar-unsigned artifact has no signing step and can be used if the signer rejects App Groups. The artifact retention period is independent of the device provisioning period.

Keep private files and account credentials out of this public build. Keep the QuasarActivity extension when signing in SideStore. It needs its own App ID. Removing it disables both widgets and Live Activities.

## iPhone launch check

The Expo template registers its Swift scene delegate as `@objc(SceneDelegate)`. The scene manifest in app.json must use that runtime name so UIKit can start React Native. Recheck the generated SceneDelegate.swift after changing Expo versions.

The macOS job launches a Release build on an iPhone simulator and checks the screen for Google, Apple and email. It waits for the email form's "Send code" button and retries the tap only if a fresh screenshot still shows the sign-in choices.

On relaunch with a simulator-only schedule, Quasar ends any activities left by an earlier process before starting the test day. Foreground refreshes keep the current activity. The job waits up to two minutes for Quasar to confirm one active card with the expected final bell, then checks a fresh sign-in screenshot. A confirmed request with a blank screen fails the check. The job saves crash reports for Quasar and its Live Activity extension across all launches. A crash fails the check even if a reboot restores the card.

The simulator's Always On display can show the clock before the card appears. If the Lock Screen clock is visible but the status icons or countdown seconds are hidden, the test wakes the display and looks for Quasar and the permission prompt again.

The first test class leaves time for slow permission prompts on both Apple silicon and Intel Macs. The test waits for a lit Lock Screen with one visible countdown before tapping a single matching "Allow" or "Always Allow" button. It saves the prompt separately and checks a fresh screenshot for the card with the prompt gone. If the prompt stays open, each retry uses the button's new position. If setup fails or runs too close to the first bell, the job reboots the simulator once and launches Quasar with a fresh test schedule.

After the reboot, ActivityKit can confirm the request while the Lock Screen still shows no card. If four awake screenshots show no sign of Quasar or a permission prompt and at least two minutes remain before recorder startup, the test relaunches the app once with the same bell times. It saves the earlier screenshots and repeats the sign-in and Lock Screen checks. If the card never appears, the simulator artifact includes a scoped activity log in `bell-activity.log`.

The test starts the recorder 95 seconds before the first bell on Apple silicon and 210 seconds before it on Intel, where the first frame has taken over 100 seconds to arrive. Once recording begins, the phone stays locked through passing time, a class change, an adjacent period and the last bell. A recording that misses a bell fails the check.

The Quasar-simulator artifact contains screenshots, input logs and a continuous recording when available. The job finds both class color changes independently. It fails if the changes are more than 2.5 seconds off their scheduled spacing or the video skips 1.5 seconds or more in either window. The Lunch transition determines when to check the later classes and the last bell, so a late first change cannot hide another problem.

The job checks both color changes for a split between the label and timer. It also checks the class colors and looks for text from hidden cards, including tomorrow's room. A quarter of the way into each later class, the countdown must have advanced, even when there was no break before it.

The last check reads to the end of the recording. If a seek fails or misses a bell, the checker logs the frame times and retries from the start of the movie. An incomplete retry fails the job. The checker still saves any screenshots it can recover for diagnosis.

The check verifies a single countdown, the scheduled start times, no footer on the last class and either dismissal or the next school day on the locked phone. Quasar schedules dismissal and the change to the next-day card for the last bell. If iOS keeps the activity on screen, ActivityKit marks its content stale ten seconds later. That lets the countdown finish before iOS replaces the card with a static copy.

The test reports the first next-day frame and scans through the last recorded frame for old classes that flash through the preview or reappear and stay visible. A class still visible five seconds after the expected final bell fails the check, even if the recorder held a single frame across that cutoff. A card that disappears and stays gone is a valid dismissal. If the next day appears, the test opens Quasar from the card and locks the phone again. Dismissal requires an awake Lock Screen with a visible clock and status icons and no remaining Quasar card.

Quasar-simulator-app contains the simulator build for reproducing failures on a compatible Mac. Once the login screen passes, the job packages both phone downloads even if a later interaction fails. The job only passes when the email form and all five Lock Screen states pass. SideStore signing and installation still need a physical device.
