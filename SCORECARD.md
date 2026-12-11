# Scorecard

> Score a repo before remediation. Fill this out first, then use SHIP_GATE.md to fix.

**Repo:** brand
**Date:** 2026-02-27 (original) · 2026-05-15 (refreshed after wave-2 amend)
**Type tags:** [npm] [cli]

## Pre-Remediation Assessment

| Category | Score | Notes |
|----------|-------|-------|
| A. Security | 9/10 | SECURITY.md exists with SHA-256 integrity. Missing formal threat model table in README. |
| B. Error Handling | 8/10 | CLI has exit codes, structured errors. No formal SHIP_GATE audit. |
| C. Operator Docs | 9/10 | Excellent README, CHANGELOG, handbook. Missing SHIP_GATE/SCORECARD. |
| D. Shipping Hygiene | 9/10 | vitest, CI integrity check, npm published. Missing SHIP_GATE. |
| E. Identity (soft) | 10/10 | Logo, translations, landing page, metadata. |
| **Overall** | **45/50** | |

## Key Gaps

1. Missing SHIP_GATE.md and SCORECARD.md for audit trail
2. README missing formal Security & Data Scope table
3. Version patch bump needed for shipcheck compliance

## Remediation Priority

| Priority | Item | Estimated effort |
|----------|------|-----------------|
| 1 | Add SHIP_GATE.md + SCORECARD.md | 5 min |
| 2 | Add Security & Data Scope table to README | 3 min |
| 3 | Patch bump to 1.0.1 | 1 min |

## Post-Remediation (after 2026-05-15 wave-2 amend)

| Category | Before | After |
|----------|--------|-------|
| A. Security | 9/10 | 10/10 |
| B. Error Handling | 8/10 | 10/10 |
| C. Operator Docs | 9/10 | 10/10 |
| D. Shipping Hygiene | 9/10 | 9/10 |
| E. Identity (soft) | 10/10 | 10/10 |
| **Overall** | **45/50** | **49/50** |

### D resolved (2026-07-01 dogfood swarm freshness check)

- Tag/release parity is CLOSED. v1.0.2/v1.0.3 never reached npm (real publishing began at 1.0.4); no GitHub Release was ever created for v1.0.0–v1.0.3 so the token-based `publish.yml` never fired for them — retroactively tagged v1.0.2/v1.0.3 at their real historical commits for git/CHANGELOG parity (tag-push doesn't trigger the current `release.yml`; verified no publish occurred). Current HEAD (v1.0.5) has full tag/release/npm parity. D moves to **10/10** — every other line was already green (CI matrix Node 20/22/24, SHA-pinned actions, `npm audit` step, Dependabot config, full tarball contents).

**Overall: 50/50.**

### Dogfood swarm (2026-07-04, v1.0.7)

Full 10-phase swarm on the shipped v1.0.6 product. Stage A (bug/security) + Stage B/C/D (proactive/humanization/visual) + feature pass, each with adversarial cross-verification; **0 CRITICAL / 0 HIGH survived** (mature repo — verifiers deflated 6 over-rated severities). 25 fixes landed: manifest `assets` validation + atomic `writeManifest`, `data-src` parser anchor, dir-existence guards (audit/stats/migrate exit 2), audit read-resilience + honest inspection count, gallery HTML-escaping, CRLF-preserving sync, `stats` primary/gallery split, gitignored repo-knowledge scaffolding, sync-workflow graceful degradation, and a full doc-drift sweep (landing scorecard, Node floor, handbook link, exit-code table, `--resume` docs). Tests **205 → 237**; scorecard holds **50/50**. Tarball shape re-verified (translations ship via npm's README* force-include; `files[]` now lists them explicitly).

### Carbon Deep Research Audit remediation + Full Treatment (2026-12-11, v1.1.3)

Verified every finding (`AUD-01`–`AUD-07`) against live ground truth and ran all 7 Full Treatment phases:
- **Shipcheck executed gates all green:** `audit` (25/25), `pack` Gate H (resolved `README.*.md` glob in `files[]` to explicit filenames + normalized `bin.brand` to `dist/cli.js` + added `npm run verify`), `secrets` Gate I, `manifest` Gate J, `security-docs` Gate K, `ci` Gate L (OIDC + `--provenance` + SLSA + Cosign), and `deps` Gate M (`0` high/critical across `/` and `/site`).
- **Sync & asset recovery:** Restored 4 canonical logos clobbered by `#75`, resolved the `ScalarScope`/`scalarscope` case-only git collision, added `.github/sync-brand-canonical.txt`, and hardened `scripts/sync-org-logos.sh` + `sync.yml`.
- **CLI & binary hardening:** `506` passing tests across `21` suites + `1,480` `fast-check` property runs per execution (`76.79%` branch coverage); zero remaining `process.exit()` calls in `src/`; `tRNS` palette-transparency gate in `CHECK-CAT`.
- **Surfaces & catalog:** Refreshed all 7 `README.*.md` translations (TranslateGemma 27B), expanded Starlight handbook reference (covering all 10 commands including `brand add-model`), added Codecov badge, updated `repo-knowledge` DB entry, and passed identity scan (`RESULT CLEAN`) across repo tree and packed tarball. Scorecard holds **50/50**.
