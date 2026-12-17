# Quasar mobile preview

This Expo Go prototype runs the sample school day from Quasar's schedule engine. Tap a period to advance the simulated clock. Reset returns to 23 minutes into the first class. No login, account data, or network API is connected. Live Activities, widgets and watchOS require separate native targets.

Run commands in this directory with Node 24 and pnpm 12. The web app keeps its own npm lockfile.

- `pnpm install --frozen-lockfile` installs the mobile dependencies.
- `pnpm check` checks the types.
- `pnpm bundle` exports iOS and Android Hermes bundles into the ignored dist directory. They require a native runtime.
- Follow the repository preview rules before starting Metro. Set DATABASE_PATH to the private snapshot outside this directory. Set EXPO_PACKAGER_PROXY_URL to the private Tailscale HTTPS origin and run `pnpm start --port 8187` with the matching port. Open that origin with the exps:// scheme in Expo Go.

Each command that runs the app or compiler first copies the shared schedule sources and app icon into generated/. Edit the originals and restart after changing them.
