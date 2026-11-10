# Production source recovery, November 10, 2026

The release source is `/home/zion/.cache/quasar-ai-schoology-recovery`, on branch `recovery/ai-schoology-20261110`. It combines current live school release `2ff1be9` with the original AI and Schoology implementation at `0db76f0` and the preserved working changes from `/home/zion/.t3/worktrees/quasar/t3-b9a933a4`.

Use this source as the base for future deployments. The production checkout `/srv/NAS/Private/GitHub/quasar` runs the built `.next` files but its source is older. Building that checkout directly would remove the restored features again.

The School hub, school logos, lunch menu, phone navigation, and saved countdown remain from the live school release. The AI and Schoology gates use `ai-tools` and `schoology-connect`; the old keys were retired. Join codes live only in the production beta registry, managed through `pnpm run beta` in the production checkout.

The deployment script is `/home/zion/.cache/quasar-ai-schoology-recovery-deploy.sh`. It holds `/tmp/quasar-production-deploy.lock`, requires the expected old build, keeps a rollback copy, and checks local health, public health, and exact public JavaScript assets. The original expected build is `zIGJ4DrDlchYttiuhhSYa`. Update the guard only after verifying the current live source.

The production worker still runs source from the production checkout. Preserve its two optional `workLocation` and `workLocationSource` task schema fields until a future source update includes them. This release does not change the worker checkout, push a branch, or merge master.
