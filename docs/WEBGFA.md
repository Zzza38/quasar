# Quasar inside WebGFA

Open Quasar from WebGFA's Tools list. Signed-in members go straight to Quasar's normal name and school setup on their first visit. Guests see a WebGFA login link. WebGFA handles sign-out and email verification.

## Accounts

The tool uses a separate Next.js build with the same Quasar database. On first use the visible app posts to `/tools/quasar/api/webgfa`. Loading a thumbnail, prefetching HTML or checking session status never creates a Quasar account. The server uses only the identity from the WebGFA proxy. A single SQLite transaction finds or creates a Quasar user and saves a unique mapping in `webgfa_accounts`. Retries and simultaneous tabs return the same user. Suspensions apply to tool sessions.

WebGFA assigns a random UUID per account. Changing the signup address does not change that ID. A new user who recycles an old name or email receives a different ID. Quasar stores the WebGFA email at signup as `webgfa_accounts.signup_email` and shows it in Account. On first use a verified email reuses the matching Google account. Older WebGFA logins without recorded verification must confirm the mailbox with a code before matching. Without a Google match the tool creates a workspace with no Google privileges. A subsequent verified Google sign-in can adopt that workspace if WebGFA verified its signup address. Ambiguous matches, owner and staff accounts, suspended accounts and accounts already bound to someone else cannot be automatically linked.

### Add another Google login

Only merge accounts you own. Sync both accounts first. After the merge, either login opens the same account, including private messages and connected services. There is no undo.

1. In WebGFA, choose **Connect another Google account** during setup or in Account. Verify your WebGFA email if prompted. This first code only verifies your mailbox.
2. Check the WebGFA username and email. Choose **Verify with Google** to open Quasar’s `/verify-google` page. Sign in to your other Google account, check its email and choose **Get one-time code**.
3. Return to Quasar inside WebGFA. Enter the Google email and paste the code within ten minutes. **Verify and merge permanently** combines the accounts immediately. There is no separate confirmation.

If only one account has finished setup, Quasar keeps its profile and settings. Otherwise, it keeps the profile and settings of the Google account you’re adding. If neither account has a school and only WebGFA has a name, Quasar keeps the WebGFA name and settings. Two different schools block the merge.

Quasar starts with the timetable on the Google account you’re adding. It uses the WebGFA timetable instead if Google has no saved timetable or only WebGFA has a school. Quasar adds distinct classes and fills compatible open periods, keeping the starting timetable where assignments conflict. Tasks from both accounts keep their class references.

Codes require a recent Google sign-in. Quasar stores only a hash of each code. A code for the older pairing flow cannot authorize a permanent merge.

### Existing pairs

Accounts paired before this change can still switch workspaces. To merge an existing pair, switch to the profile you want to keep and choose **Preview merge**. Check both addresses and the active school. **Keep separate** cancels the preview. **Confirm permanent merge** combines the accounts. Protected owner connections have their own rules and cannot use this flow.

### What happens to your data

The merge keeps task IDs, calendar links, reminders, recurring series and history. It combines classes and fills compatible empty periods. The selected timetable wins conflicts. Quasar supports one active school. Friends, messages, group memberships, blocks, moderation restrictions, subscriptions and connected services follow the merged user. Conversations with the same friend combine. Messages between the two accounts become a private group called Saved messages.

Existing parent links expire so they cannot expose new data without consent. Create a new link after merging. Sign in again on Google devices. If both accounts have billing profiles, AI keys, Schoology connections, schedule feeds or the same calendar subscription, resolve the conflict first. A failed merge leaves both accounts unchanged.

## Proxy contract

WebGFA forwards requests under `/tools/quasar` unchanged to a loopback service. It strips cookies, authorization, forwarding headers and all client-supplied `x-webgfa-*` headers. It also drops response cookies and disables shared caching for personalized content.

- `x-webgfa-bridge` carries the shared secret. The tool requires a constant-time match and a configured secret of at least 32 characters. The normal Quasar build ignores these headers.
- `x-webgfa-user` carries base64url-encoded JSON with `id` (UUID), `username`, `email`, `emailVerified`, `signedAt` (session creation time in milliseconds) and `session` (a hex HMAC of the session ID). Omit it for guests and pending signups. Never accept these fields from a request body.
- `x-webgfa-origin` is the public origin. WebGFA normalizes its own launcher origin to that origin. Mutations require a matching Origin header. Preserve cross-site markings for other callers.

Next.js adds the base path to its own links and assets. Use `withBase` for manually built app URLs and `withoutBase` when reading browser paths. WebGFA owns the service worker, so the tool skips registration, installation prompts and push notifications. It never opens another account's device cache after sign-out.

## Installation

1. Generate a shared secret with `openssl rand -hex 32`. Put it in Quasar's private environment as `WEBGFA_BRIDGE_SECRET` and WebGFA's as `QUASAR_BRIDGE_SECRET`. Keep it out of client environment variables and logs.
2. Keep `NEXTAUTH_URL` set to the public Google sign-in site in both builds. Set Quasar's `DATABASE_PATH` to the same absolute path the main service uses. Build the normal site and run `pnpm build:webgfa` for the tool. The latter writes to `.next-webgfa` and leaves the main build in place.
3. Install `deploy/systemd/quasar-webgfa.service` in the user systemd directory, reload units and start the service. Alternatively run `pnpm start:webgfa`. Both build and start commands set `QUASAR_WEBGFA_TOOL=1` for the tool alone.
4. Restart WebGFA with the companion proxy installed. It uses `http://127.0.0.1:3013` unless `QUASAR_TOOL_URL` overrides the loopback address. Without a configured secret the tool stays hidden.
5. Check guest access, first use, reloading the same account and signing out. For a preview use a private database snapshot as described in AGENTS.md.
