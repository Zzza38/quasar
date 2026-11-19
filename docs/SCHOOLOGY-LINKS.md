# Schoology task links

Verified on 2026-11-18 with a fresh Chromium context, without signing in.

The public school picker at https://app.schoology.com/login uses
`GET /register/ajax/school?jq=Friends%20Academy&limit=40` with the
`X-Requested-With: XMLHttpRequest` header. Its exact school record 2561907883
has `domain: fa.schoology.com` and `login_type: external_accounts`.
Record 6398211 is a different entry with `login_type: schoology` and no domain.

Schoology's public `front.js` sends SSO users to the directory record's domain
and replays the item destination there. A fresh browser navigation to both
`https://fa.schoology.com/assignment/123` and
`https://fa.schoology.com/event/123` redirected to the same host's
`/login/external_accounts/send/google_apps`, with `school_nid=2561907883` and
the corresponding `destination=assignment%2F123` or `destination=event%2F123`,
then Google sign-in. No Schoology school picker appeared.

The connected API profile was also checked. `users/{uid}.school_id` was
2561907883; `schools/2561907883` returned the title Friends Academy.
The implementation reads these fields for the current connection on each click,
then selects the exact ID in the public directory response. It does not infer
the school from a name, the Quasar school, or a global SCHOOLOGY_HOST setting.
No additional persisted profile fields or migration are needed.

The resolver accepts only numeric assignment/event paths and Schoology-owned
hosts. It drops source query strings, sends no OAuth credentials to the public
directory, refuses directory redirects and checks that the connection did not
change during resolution. Missing, ambiguous, unsafe or unavailable metadata
leaves the original item host in place. The server applies the existing
schoology-connect beta membership before reading connection metadata.

Only the redirect up to Google sign-in is browser-verified. Final return after
Google authentication and opening an authorized real item were not tested.
The link remains an ordinary item URL on the school's host so Schoology can
use an existing session without forcing a new SSO request.
