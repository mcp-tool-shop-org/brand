# brand: how it works

Mapped at 2026-12-29 from commit 8b87d56 by Atlas 1.28.0.

## What this is

11 parts, mostly images (286 files) and Markdown (61); code in TypeScript (44), JavaScript (8), Astro (2), CSS (2) and shell (1). Work enters through 6 doors; CI and Release each reach 4 parts, and CI is followed because a pull request goes through it. It publishes to npm. It deploys a site to GitHub Pages. People run brand.

## What changed since 2026-12-17 (26d8047)

- CI now also runs tests/model-viewer-security-a11y.test.ts.
- Release now also runs tests/model-viewer-security-a11y.test.ts.
- logos/sensor-dramaturg/readme.png is now read by manifest.json.
- site/src/pages/[slug]/view.astro is now read by tests/model-viewer-security-a11y.test.ts.
- 2 files added and 30 changed content, across 6 parts.

## What comes in

1. **CI.** On a pull request; on a push touching 18 paths; or by hand. Runs scripts/check-audit-allowlist.mjs, src/cli.ts, tests/add-gallery.test.ts and 21 more; builds src/.
2. **Release.** When a tag matching `v*` is pushed; or by hand. Runs scripts/check-audit-allowlist.mjs, src/cli.ts, tests/add-gallery.test.ts and 21 more; builds src/.
3. **Deploy site to GitHub Pages.** On a pull request touching 10 paths; on a push to main touching 10 paths; or by hand. Runs scripts/check-audit-allowlist.mjs, site/astro.config.mjs and site/src/; builds src/.
4. **Sync org logos.** On a schedule (`0 6 * * 1`), Monday at 06:00 UTC; or by hand. Runs scripts/sync-org-logos.sh and src/cli.ts; builds src/.
5. **OpenSSF Scorecard.** On a `branch_protection_rule` event; on a schedule (`47 18 * * 5`), Friday at 18:47 UTC; or by hand. Runs no file this map can see.
6. **brand** (a command people run). Runs src/cli.ts.

## What happens through CI

1. The workflow runs scripts/check-audit-allowlist.mjs in scripts, src/cli.ts in src, and 22 files in tests; it builds src/ in src.
2. That reaches the site (1 file).
3. It runs git.
4. It uploads coverage to Codecov.

## Who reads the results

CI writes nothing this map can see.

## The other doors

**Release** runs scripts/check-audit-allowlist.mjs, src/cli.ts, tests/add-gallery.test.ts and 21 more, builds src/, reaches the site, runs git, uploads dist-tarballs/* and files named at run time to the release, and publishes to npm and creates a GitHub release (on a run by hand, only with dry_run false).

**Deploy site to GitHub Pages** runs scripts/check-audit-allowlist.mjs, site/astro.config.mjs and site/src/, builds src/, writes to site/audit-report.json, which is not tracked, and deploys the site on a push to main or by hand.

**Sync org logos** runs scripts/sync-org-logos.sh and src/cli.ts, builds src/, writes to manifest.json, commits logos/ (written by people) and manifest.json, then pushes to a branch for review, never to main, runs git, opens an issue, and opens a pull request.

**OpenSSF Scorecard** runs no file this map can see and uploads a SARIF report to code scanning.

**brand** (a command people run) runs src/cli.ts and runs git.

## What breaks what

- **src** is imported by 1 part (the site), and by 1 more only from tests; it sits on the path of 5 doors.
- **scripts** is imported by no other part and sits on the path of 4 doors.
- **the site** is imported only from tests, by 1 part (tests), and sits on the path of 3 doors.
- **tests** is imported by no other part and sits on the path of 2 doors.
- **manifest.json** is written by .github and read by .github, the site and src; a hand edit reaches every reader.

## What tends to change together

No two source files, other than a file and its own test, changed together often enough to name.

2 files changed together with their own tests, as expected.

Window: 180 days; a pair counts from 3 shared commits, since 0 source files reach 10 revisions; the floor rises to 10 when 25 do.

## What no test touches

Every code part is touched by at least one test.

scripts is touched by tests only through a spawn: a test runs its files as a child process.

## Written but never read

Every written place has a reader.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

Every tracked place code writes here is edited by people too; see Hand-authored.

## Hand-authored

People write .claude/, .githooks/, .github/, assets/, docs/, logos/ and site/. Nothing in this repository writes to them.

- **manifest.json** is written by .github/workflows/sync.yml, and by people: 62 of its 63 commits in the window are theirs.

## Where to start

.github/workflows/ci.yml → src/cli.ts → src/commands/verify.ts → src/manifest.ts → src/utils/path-safety.ts

Read those in order to follow one pull request end to end.

## What this map cannot see

- 6 reads use paths built at run time and are not named here.
- 1 write goes to places this repository does not track, so it is not listed as generated.
- 22 writes and 65 reads go to a path their caller passes, not to this repository.
- 8 reads go to the directory the command is run in (README.md, logos/ and manifest.json), not to this repository.
- Statistics confidence is low: fewer than 25 source files reach 10 revisions in the window.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
