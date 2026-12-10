/**
 * Runs once when a Next.js server starts (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation.md).
 *
 * Instance watch: a production server announces its public address, Git repository, commit and version to
 * getquasarapp.com, so the owner can see where Quasar runs. No user data is sent, and servers on
 * loopback or private addresses send nothing. The ping is fired and forgotten, so startup never waits on it.
 */
export function register() {
  // NEXT_RUNTIME is replaced at build time, so the edge bundle never includes the Node-only module.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    void import('./server/instance-ping').then(({ sendInstancePing }) => sendInstancePing()).catch(() => undefined);
  }
}
