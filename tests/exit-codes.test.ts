/**
 * exit-codes.test.ts — Exit-code contract per the README.
 *
 * The documented contract (cli.ts):
 *   0 — success
 *   1 — integrity mismatch / drift / audit findings (the headline failure)
 *   2 — operator error (missing manifest, bad flag, malformed manifest)
 *   3 — unexpected error (IO failure, internal bug)
 *
 * Stage C — this is the load-bearing security tool contract that CI uses
 * to decide whether to fail a build. Differentiation between integrity-
 * mismatch (1, expected fail) and operator-error (2, fix-your-config)
 * lets the GitHub Action distinguish a real tamper from a misconfigured
 * workflow — silent collapse of those two cases would be a security
 * regression.
 *
 * One test per command per documented exit code, where it's testable from
 * the CLI. Race-class exit 3 paths (IO failure) are NOT exercised here —
 * they're transient by definition and exercising them reliably across
 * platforms requires mocking, not real syscalls.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const BIN = join(import.meta.dirname, '..', 'dist', 'cli.js');

let tempDir: string;
let logosDir: string;
let manifestPath: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'brand-exitcode-test-'));
  logosDir = join(tempDir, 'logos');
  manifestPath = join(tempDir, 'manifest.json');
  mkdirSync(logosDir, { recursive: true });
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function seedLogo(slug: string, ext: string, body = `fake-${ext}-${slug}`): void {
  const dir = join(logosDir, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `readme.${ext}`), body);
}

function runCli(...args: string[]) {
  return spawnSync('node', [BIN, ...args], {
    encoding: 'utf-8',
    timeout: 15_000,
    cwd: tempDir,
  });
}

describe('verify exit codes', () => {
  it('exits 0 on a clean tree', () => {
    seedLogo('alpha', 'png');
    expect(
      runCli('manifest', '--logos', logosDir, '--output', manifestPath).status
    ).toBe(0);

    const r = runCli('verify', '--logos', logosDir, '--manifest', manifestPath);
    expect(r.status).toBe(0);
  });

  it('exits 1 on integrity mismatch (tamper)', () => {
    seedLogo('alpha', 'png', 'original-bytes');
    expect(
      runCli('manifest', '--logos', logosDir, '--output', manifestPath).status
    ).toBe(0);

    writeFileSync(join(logosDir, 'alpha', 'readme.png'), 'TAMPERED');

    const r = runCli('verify', '--logos', logosDir, '--manifest', manifestPath);
    expect(r.status).toBe(1);
  });

  it('exits 2 on operator error (manifest does not exist)', () => {
    seedLogo('alpha', 'png');
    const r = runCli('verify', '--logos', logosDir, '--manifest', manifestPath);
    // Per cli.ts contract: ENOENT on manifest is operator error → exit 2.
    expect(r.status).toBe(2);
  });

  it('exits 2 on operator error (manifest is malformed JSON)', () => {
    seedLogo('alpha', 'png');
    writeFileSync(manifestPath, '{ not valid json', 'utf-8');

    const r = runCli('verify', '--logos', logosDir, '--manifest', manifestPath);
    expect(r.status).toBe(2);
  });

  // CORE-1 — a valid-JSON object with a missing/garbage `assets` is a malformed
  // manifest (operator error, exit 2), NOT a raw TypeError routed to exit 3.
  it('exits 2 when manifest is valid JSON but missing "assets"', () => {
    seedLogo('alpha', 'png');
    writeFileSync(manifestPath, '{"version":"1.0","algorithm":"sha256"}', 'utf-8');
    const r = runCli('verify', '--logos', logosDir, '--manifest', manifestPath);
    expect(r.status).toBe(2);
  });

  it('exits 2 (not phantom-drift exit 1) when "assets" is an array', () => {
    // The old code accepted `assets:[1,2]` and reported array indices as
    // spurious "Removed" drift (exit 1) — silently wrong output from a
    // tamper-detection tool. It must now be rejected as malformed (exit 2).
    seedLogo('alpha', 'png');
    writeFileSync(manifestPath, '{"version":"1.0","algorithm":"sha256","assets":[1,2]}', 'utf-8');
    const r = runCli('verify', '--logos', logosDir, '--manifest', manifestPath);
    expect(r.status).toBe(2);
  });
});

describe('manifest --check exit codes', () => {
  it('exits 0 when manifest matches disk', () => {
    seedLogo('alpha', 'png');
    expect(
      runCli('manifest', '--logos', logosDir, '--output', manifestPath).status
    ).toBe(0);
    const r = runCli(
      'manifest',
      '--logos', logosDir,
      '--output', manifestPath,
      '--check'
    );
    expect(r.status).toBe(0);
  });

  it('exits 1 on drift', () => {
    seedLogo('alpha', 'png');
    expect(
      runCli('manifest', '--logos', logosDir, '--output', manifestPath).status
    ).toBe(0);
    seedLogo('beta', 'png'); // added post-manifest
    const r = runCli(
      'manifest',
      '--logos', logosDir,
      '--output', manifestPath,
      '--check'
    );
    expect(r.status).toBe(1);
  });

  it('exits 2 when --check has no manifest to compare against', () => {
    seedLogo('alpha', 'png');
    const r = runCli(
      'manifest',
      '--logos', logosDir,
      '--output', manifestPath,
      '--check'
    );
    // "No manifest found. Run `brand manifest` to generate one." is an
    // operator-config issue, not a drift signal — exit 2 (F-8aee4160).
    // Same category verify.ts already classifies as exit 2 for the identical
    // ENOENT-on-the-manifest-itself condition; manifest-cmd.ts now matches.
    expect(r.status).toBe(2);
  });

  it('exits 2 when manifest is malformed JSON', () => {
    seedLogo('alpha', 'png');
    writeFileSync(manifestPath, '{ not valid json', 'utf-8');
    const r = runCli(
      'manifest',
      '--logos', logosDir,
      '--output', manifestPath,
      '--check'
    );
    // Malformed JSON is an operator error (or upstream tamper of the
    // manifest itself, in which case the operator should know) — exit 2,
    // matching verify.ts's contract for the same ManifestParseError (F-8aee4160).
    expect(r.status).toBe(2);
  });

  // CORE-1 / F-8aee4160 — valid JSON object missing `assets` routes through
  // ManifestParseError, the SAME error type as malformed-JSON-syntax above,
  // so it gets the same exit code: 2 (operator error), NOT the generic
  // exit-3 TypeError crash the missing guard used to produce, and NOT the
  // drift-equivalent exit 1 this used to collapse into before F-8aee4160.
  // verify.ts already treats this identical scenario as exit 2 (see the
  // 'verify exit codes' describe block above) — manifest-cmd.ts now agrees.
  it('exits 2 (operator error, matching verify\'s contract) when manifest is valid JSON but missing "assets"', () => {
    seedLogo('alpha', 'png');
    writeFileSync(manifestPath, '{"version":"1.0","algorithm":"sha256"}', 'utf-8');
    const r = runCli(
      'manifest',
      '--logos', logosDir,
      '--output', manifestPath,
      '--check'
    );
    expect(r.status).toBe(2);
  });
});

describe('audit exit codes', () => {
  function seedRepo(slug: string, content: string): void {
    const repoDir = join(tempDir, slug);
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, 'README.md'), content, 'utf-8');
  }
  const BRAND_BASE = 'https://raw.githubusercontent.com/mcp-tool-shop-org/brand/main';

  it('exits 0 on a clean audit', () => {
    seedLogo('alpha', 'png');
    seedRepo(
      'alpha',
      `<p align="center"><img src="${BRAND_BASE}/logos/alpha/readme.png" alt="alpha"></p>\n`
    );

    const r = runCli(
      'audit',
      '--repos', tempDir,
      '--logos', logosDir,
      '--brand-base', BRAND_BASE
    );
    expect(r.status).toBe(0);
  });

  it('exits 1 on audit findings', () => {
    seedLogo('alpha', 'png');
    // Still local — fires local-logo-ref.
    seedRepo(
      'alpha',
      `<p align="center"><img src="assets/logo.png" alt="alpha"></p>\n`
    );

    const r = runCli(
      'audit',
      '--repos', tempDir,
      '--logos', logosDir,
      '--brand-base', BRAND_BASE
    );
    expect(r.status).toBe(1);
  });

  // F-09eddfab — full-skip (every slug had no local clone under --repos) is
  // an operator/config error (exit 2), distinct from both a clean pass (0)
  // and real findings (1) — a wrong --repos must never read as "clean".
  it('exits 2 when every slug has no local clone under --repos', () => {
    seedLogo('alpha', 'png');
    // No repo clones at all under tempDir.

    const r = runCli(
      'audit',
      '--repos', tempDir,
      '--logos', logosDir,
      '--brand-base', BRAND_BASE
    );
    expect(r.status).toBe(2);
  });

  // F-d956cd15 — an empty --brand-base is a bad-flag operator error (exit 2),
  // not silently accepted (which would let the anchoring check degrade).
  it('exits 2 when --brand-base is empty', () => {
    seedLogo('alpha', 'png');
    seedRepo(
      'alpha',
      `<p align="center"><img src="${BRAND_BASE}/logos/alpha/readme.png" alt="alpha"></p>\n`
    );

    const r = runCli(
      'audit',
      '--repos', tempDir,
      '--logos', logosDir,
      '--brand-base', ''
    );
    expect(r.status).toBe(2);
  });
});

describe('manifest (generate mode) exit codes', () => {
  // F-0b8e6404 (CRITICAL) — a missing/mistyped --logos must exit 2, not
  // silently write an empty manifest and exit 0. See
  // manifest-cmd.test.ts's "bad --logos does not destroy an existing
  // manifest" describe block for the full byte-for-byte-unchanged assertion;
  // this is the exit-code catalog entry for this file's per-command style.
  it('exits 2 when --logos does not exist', () => {
    const r = runCli(
      'manifest',
      '--logos', join(tempDir, 'no-such-logos'),
      '--output', manifestPath
    );
    expect(r.status).toBe(2);
  });

  // Zero-asset overwrite guard (companion to F-0b8e6404) — --logos exists
  // but now resolves to 0 assets, which would silently zero out a
  // previously non-empty manifest. See manifest-cmd.test.ts's "zero-asset
  // overwrite guard" describe block for the full unchanged-on-disk assertion.
  it('exits 2 when --logos exists but is now empty and would overwrite a non-empty manifest', () => {
    seedLogo('alpha', 'png');
    expect(
      runCli('manifest', '--logos', logosDir, '--output', manifestPath).status
    ).toBe(0);
    rmSync(join(logosDir, 'alpha'), { recursive: true, force: true });

    const r = runCli('manifest', '--logos', logosDir, '--output', manifestPath);
    expect(r.status).toBe(2);
  });

  it('exits 0 for a genuinely empty first run (no prior manifest to lose)', () => {
    const r = runCli('manifest', '--logos', logosDir, '--output', manifestPath);
    expect(r.status).toBe(0);
  });
});

describe('stats exit codes', () => {
  it('exits 2 (matching verify and manifest --check) when manifest is malformed JSON or null (AUD-05)', () => {
    seedLogo('alpha', 'png');
    writeFileSync(manifestPath, '{ broken json', 'utf-8');
    expect(runCli('stats', '--logos', logosDir, '--manifest', manifestPath).status).toBe(2);

    writeFileSync(manifestPath, 'null', 'utf-8');
    expect(runCli('stats', '--logos', logosDir, '--manifest', manifestPath).status).toBe(2);
  });
});
