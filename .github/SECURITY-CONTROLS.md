# Security controls — operator notes

This is an **internal, operator-facing** threat-model note: what the
integrity pipeline actually defends against, what it does not, and what
would need to change to close the gap. It is deliberately separate from
[`SECURITY.md`](../SECURITY.md), which is the public-facing vulnerability
reporting policy — edit that one for disclosure process, edit this one for
"what does our own control actually do."

State below was measured directly against this repo (branch protection API,
commit signature status), not estimated. Re-measure
before trusting a stale copy of this table.

## What the SHA-256 manifest actually defends against

`manifest.json` + `brand verify` (CI job `integrity` in
[`ci.yml`](workflows/ci.yml)) is a **consistency check**, and it is good at
exactly that:

- **Accidental overwrite or corruption** — a bad merge, a botched local edit,
  a truncated download, a disk error. Any of these change a logo's bytes
  without updating its hash in `manifest.json`, and `brand verify` catches
  the mismatch on the next CI run.
- **Drift between `logos/` and `manifest.json`** — a logo added or removed
  without regenerating the manifest. `verify` reports it as `added`/
  `removed`/`changed`, not silently.
- **An upstream org repo publishing a bad or unexpected image** — the weekly
  sync ([`sync.yml`](workflows/sync.yml) +
  [`scripts/sync-org-logos.sh`](../scripts/sync-org-logos.sh)) rejects
  non-images (magic-byte / MIME check), enforces a 10 MB cap and a 30s
  timeout per download, resolves slug directories case-insensitively, and
  routes every change through a PR for human review before it reaches `main`.

## What it does NOT defend against

**A contributor, or CI itself, with write access to this repo.** If that
access is used to swap a logo file's bytes and then *also* regenerate
`manifest.json` (a single `brand manifest` invocation), the hash in the
manifest now matches the tampered file. `brand verify` passes. The manifest
proves internal consistency — that `logos/` agrees with `manifest.json` —
not provenance of what's actually in either one. This is true whether the
access came from a merged PR, a direct push, or a compromised CI run that
had write credentials.

This is not a hypothetical edge case being dismissed — it is the literal
scenario this document exists to name plainly, because the fix is not
"a better hash."

## Controls that would close (or narrow) that gap

| Control | Status today (re-measured 2026-12-11) | What it adds / would add |
|---|---|---|
| Required status checks on `main` | **Enabled** — `integrity`, `lint-test-build (22)`, `lint-test-build (24)` | Blocks unverified merges onto `main` when manifest integrity, tests, coverage, Atlas checks, or `npm audit` fail. |
| Required PR review | **Not enabled** — measured: 0 required reviews (solo-maintainer repo; GitHub blocks self-approval) | Would require a second human reviewer on every change to `main` once a multi-maintainer team is active. |
| `enforce_admins: true` | **Not enabled** — measured: `non_admins` | Without this, an org/repo admin can bypass branch protection rules directly. |
| Required signed commits | **Not enabled** — measured: 0 signed commits in history | Git commit `author`/`committer` fields are self-reported strings, not verified today. Signed + verified commits (GPG/SSH) would make authorship forgery cryptographically detectable. |
| Sync tripwire + brand-canonical preservation | **Enabled** — [`scripts/sync-org-logos.sh`](../scripts/sync-org-logos.sh), [`.github/sync-brand-canonical.txt`](sync-brand-canonical.txt), and `.github/workflows/sync.yml` | Preserves non-bot `brand` commits from stale upstream root-logo clobbering, tracks acknowledged brand-canonical slugs in `.github/sync-brand-canonical.txt`, and opens or updates a `logo-divergence-suspicious` issue whenever unacknowledged divergences change. |

None of the "not enabled" rows above were turned on by this change —
enabling branch protection settings is the Director's call, and this
document only measures and reports state, per the constraint this change
shipped under. The gap is real until someone flips those settings.

### The sync tripwire, precisely

The weekly sync downloads every upstream org repo's root logo (`readme.png`,
`readme.jpg`, `logo.png`, `logo.jpg`) to compare against this registry's copy
— that comparison is an **independent witness** a same-repo tamper cannot
silence, because silencing it requires also compromising the upstream repos,
not just this one.

When a registry copy differs from the freshly-downloaded upstream file:
1. If the slug is listed in [`.github/sync-brand-canonical.txt`](sync-brand-canonical.txt)
   (acknowledged maintainer-authored logo in `brand` superseding a legacy root
   logo upstream), the registry copy is preserved without firing a false alarm.
2. Otherwise, the sync script asks: *was the most recent commit to touch this
   exact file on the default branch the sync automation's own commit* (author
   `github-actions[bot]`, message `chore: sync org logos ...`)? If yes, the
   diff is explained by upstream updating since the last sync and is staged for
   the sync PR. If no, the registry copy is **preserved** (never auto-clobbered)
   and flagged as suspicious in the run summary and via a labelled GitHub issue
   (`logo-divergence-suspicious`, automatically updated in place + commented
   whenever the divergent slug set changes).

**Honestly stated limits, not hidden:**

- This is a heuristic on commit **authorship metadata**, which — per the
  "required signed commits" row above — is self-reported and not
  cryptographically verified today. A determined attacker with write access
  could set their commit's author name and message to imitate the bot and
  defeat this specific check.
- It raises the bar (the attacker must now also forge history convincingly
  across both fields) rather than closing the gap outright.
- The half of this tripwire that **cannot** be defeated by compromising only
  this repo is the upstream cross-reference itself: upstream's real content
  is what it is, independent of anything done here. The authorship check is
  the supporting, weaker signal on top of that.
- It does not auto-revert anything. A tripwire that silently "fixes" a
  suspicious divergence would destroy the evidence it exists to preserve —
  it reports, and leaves the sync PR to go through normal human review like
  any other day.

## Why cosign / sigstore was deliberately NOT adopted

Signing the manifest or the logo files with cosign/sigstore was considered
and rejected for now, for a specific reason: **consumers don't verify
anything today.** Every documented consumption path
(`raw.githubusercontent.com/mcp-tool-shop-org/brand/main/logos/<slug>/...`,
referenced directly from other repos' READMEs — see
[`../SECURITY.md`](../SECURITY.md)'s incident-response section) fetches the
file at `HEAD` over plain HTTPS and uses it as-is. Nothing on the consuming
side checks a signature, a hash, or anything else.

A signature nobody checks adds no protection — it adds a signing step and a
false sense of rigor, without changing what an attacker who compromises this
repo can get a consumer to render. Signing becomes worthwhile the moment
there is a **consumer-side verification step** to pair it with (e.g. a
`brand-verify` action or library that downstream repos actually run before
trusting a fetched logo). Until that consumer-side half exists, the
cosign/sigstore investment would be pure theater. Revisit this the moment
consumer-side verification is on the roadmap, not before.
