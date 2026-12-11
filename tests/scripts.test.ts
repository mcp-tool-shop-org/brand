/**
 * scripts.test.ts — Direct verification of repository tooling scripts under scripts/.
 *
 * Covers AUD-06:
 *   - scripts/check-audit-allowlist.mjs (fail-closed CVE waiver gate used by
 *     ci.yml, pages.yml, and release.yml)
 *   - scripts/install-hooks.mjs (non-fatal git core.hooksPath setup run by
 *     `npm prepare`)
 *   - scripts/sync-org-logos.sh argument & slug-resolution / canonical-allowlist
 *     guards (when bash is available on PATH)
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const CHECK_ALLOWLIST = join(import.meta.dirname, '..', 'scripts', 'check-audit-allowlist.mjs');
const INSTALL_HOOKS = join(import.meta.dirname, '..', 'scripts', 'install-hooks.mjs');
const SYNC_SCRIPT = join(import.meta.dirname, '..', 'scripts', 'sync-org-logos.sh');

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'brand-scripts-test-'));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function runAllowlist(reportPath: string, allowlistPath: string, exitCodeArg?: string) {
  const args = [CHECK_ALLOWLIST];
  if (reportPath) args.push(reportPath);
  if (allowlistPath) args.push(allowlistPath);
  if (exitCodeArg !== undefined) args.push(exitCodeArg);
  return spawnSync('node', args, {
    encoding: 'utf-8',
    timeout: 10_000,
    cwd: tempDir,
  });
}

describe('scripts/check-audit-allowlist.mjs', () => {
  it('exits 1 when required CLI arguments are missing', () => {
    const res = spawnSync('node', [CHECK_ALLOWLIST], { encoding: 'utf-8', timeout: 10_000 });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Usage:');
  });

  it('exits 0 immediately when npmAuditExitCode is 0', () => {
    const res = runAllowlist('nonexistent-report.json', 'nonexistent-allowlist.json', '0');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('no high/critical advisories');
  });

  it('exits 0 when every high/critical advisory is covered by a non-expired exception', () => {
    const reportPath = join(tempDir, 'audit.json');
    const allowPath = join(tempDir, 'allow.json');
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    writeFileSync(
      reportPath,
      JSON.stringify({
        vulnerabilities: {
          picomatch: {
            severity: 'high',
            via: ['tinyglobby', { source: 1247710, title: 'ReDoS' }],
          },
          cssWhat: {
            severity: 'moderate',
            via: [{ source: 9999999, title: 'Moderate ignored at high gate' }],
          },
        },
      }),
      'utf-8'
    );
    writeFileSync(
      allowPath,
      JSON.stringify({
        exceptions: [{ id: '1247710', package: 'picomatch', expiresOn: tomorrow }],
      }),
      'utf-8'
    );

    const res = runAllowlist(reportPath, allowPath, '1');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('1247710 is covered');
  });

  it('exits 1 (fails closed) when an exception is expired', () => {
    const reportPath = join(tempDir, 'audit.json');
    const allowPath = join(tempDir, 'allow.json');

    writeFileSync(
      reportPath,
      JSON.stringify({
        vulnerabilities: {
          picomatch: {
            severity: 'high',
            via: [{ source: 1247710, title: 'ReDoS' }],
          },
        },
      }),
      'utf-8'
    );
    writeFileSync(
      allowPath,
      JSON.stringify({
        exceptions: [{ id: '1247710', package: 'picomatch', expiresOn: '2020-01-01' }],
      }),
      'utf-8'
    );

    const res = runAllowlist(reportPath, allowPath, '1');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('no valid exception: 1247710');
  });

  it('exits 1 when one critical advisory is uncovered even if another is covered', () => {
    const reportPath = join(tempDir, 'audit.json');
    const allowPath = join(tempDir, 'allow.json');
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    writeFileSync(
      reportPath,
      JSON.stringify({
        vulnerabilities: {
          coveredPkg: { severity: 'high', via: [{ source: 111 }] },
          uncoveredPkg: { severity: 'critical', via: [{ source: 222 }] },
        },
      }),
      'utf-8'
    );
    writeFileSync(
      allowPath,
      JSON.stringify({
        exceptions: [{ id: '111', expiresOn: tomorrow }],
      }),
      'utf-8'
    );

    const res = runAllowlist(reportPath, allowPath, '1');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('no valid exception: 222');
  });

  it('fails closed when audit-report.json is missing, unparseable, or lacks high/critical advisory objects', () => {
    const allowPath = join(tempDir, 'allow.json');
    writeFileSync(allowPath, JSON.stringify({ exceptions: [] }), 'utf-8');

    // Missing report file
    const missing = runAllowlist(join(tempDir, 'missing.json'), allowPath, '1');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Could not read audit report');

    // Unparseable JSON (e.g. network error output)
    const corruptPath = join(tempDir, 'corrupt.json');
    writeFileSync(corruptPath, 'npm ERR! network failure', 'utf-8');
    const corrupt = runAllowlist(corruptPath, allowPath, '1');
    expect(corrupt.status).toBe(1);
    expect(corrupt.stderr).toContain('not return parseable JSON');

    // Non-zero exit code with zero high/critical advisory objects
    const emptyVulnsPath = join(tempDir, 'empty.json');
    writeFileSync(emptyVulnsPath, JSON.stringify({ vulnerabilities: {} }), 'utf-8');
    const empty = runAllowlist(emptyVulnsPath, allowPath, '1');
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('no high/critical advisory objects were found');
  });

  it('fails closed when allowlist.json exists but is malformed JSON', () => {
    const reportPath = join(tempDir, 'audit.json');
    const allowPath = join(tempDir, 'allow.json');
    writeFileSync(
      reportPath,
      JSON.stringify({
        vulnerabilities: { pkg: { severity: 'high', via: [{ source: 555 }] } },
      }),
      'utf-8'
    );
    writeFileSync(allowPath, '{ broken json', 'utf-8');

    const res = runAllowlist(reportPath, allowPath, '1');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('not valid JSON');
  });
});

describe('scripts/install-hooks.mjs', () => {
  it('exits 0 silently outside a git repository (tarball / extracted package install)', () => {
    const res = spawnSync('node', [INSTALL_HOOKS], {
      encoding: 'utf-8',
      timeout: 10_000,
      cwd: tempDir,
    });
    expect(res.status).toBe(0);
    expect(res.stderr).toBe('');
  });

  it('configures core.hooksPath to .githooks inside a git repository and warns on shadowed hooks', () => {
    execFileSync('git', ['init'], { cwd: tempDir, stdio: 'ignore' });
    mkdirSync(join(tempDir, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(tempDir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', 'utf-8');

    const res = spawnSync('node', [INSTALL_HOOKS], {
      encoding: 'utf-8',
      timeout: 10_000,
      cwd: tempDir,
    });
    expect(res.status).toBe(0);
    expect(res.stderr).toContain('pre-push');

    const configured = execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: tempDir,
      encoding: 'utf-8',
    }).trim();
    expect(configured).toBe('.githooks');
  });
});

describe('scripts/sync-org-logos.sh guards', () => {
  const hasBash = spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0;

  it.runIf(hasBash)('exits 2 on an unknown CLI flag without making network calls', () => {
    // Pass script via stdin (`bash -s -- ...`) so Windows hosts where `bash`
    // resolves to WSL `System32/bash.exe` don't choke on `E:/...` drive paths.
    const scriptContent = readFileSync(SYNC_SCRIPT, 'utf-8').replace(/\r\n/g, '\n');
    const res = spawnSync('bash', ['-s', '--', '--not-a-valid-flag'], {
      input: scriptContent,
      encoding: 'utf-8',
      timeout: 10_000,
    });
    expect(res.status).toBe(2);
    expect(res.stdout + res.stderr).toContain('Unknown option');
  });

  it.runIf(hasBash)('resolves existing slug directories case-insensitively and honors sync-brand-canonical.txt', () => {
    // Extract the two pure helper functions from sync-org-logos.sh and exercise
    // them in an isolated temp workspace via stdin (works across WSL, Git Bash, Linux, macOS).
    const scriptContent = readFileSync(SYNC_SCRIPT, 'utf-8').replace(/\r\n/g, '\n');
    const resolveFn = scriptContent.match(/resolve_slug_name\(\)\s*\{[\s\S]*?\n\}/)?.[0];
    const canonicalFn = scriptContent.match(/is_brand_canonical\(\)\s*\{[\s\S]*?\n\}/)?.[0];
    expect(resolveFn).toBeTruthy();
    expect(canonicalFn).toBeTruthy();

    const harness = [
      'set -euo pipefail',
      'tmp="$(mktemp -d)"',
      'trap \'rm -rf "$tmp"\' EXIT',
      'cd "$tmp"',
      'LOGOS_DIR="logos"',
      'CANONICAL_ALLOWLIST=".github/sync-brand-canonical.txt"',
      'mkdir -p logos/ScalarScope .github',
      'printf "# comment\\nScalarScope\\nmotif  # inline comment\\n" > "$CANONICAL_ALLOWLIST"',
      resolveFn!,
      canonicalFn!,
      'printf "resolved_scalar=%s\\n" "$(resolve_slug_name scalarscope)"',
      'printf "resolved_new=%s\\n" "$(resolve_slug_name brand-new-tool)"',
      'if is_brand_canonical "scalarscope"; then echo "canon_scalar=yes"; else echo "canon_scalar=no"; fi',
      'if is_brand_canonical "MOTIF"; then echo "canon_motif=yes"; else echo "canon_motif=no"; fi',
      'if is_brand_canonical "unlisted"; then echo "canon_unlisted=yes"; else echo "canon_unlisted=no"; fi',
    ].join('\n');

    const res = spawnSync('bash', ['-s'], {
      input: harness,
      encoding: 'utf-8',
      timeout: 10_000,
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('resolved_scalar=ScalarScope');
    expect(res.stdout).toContain('resolved_new=brand-new-tool');
    expect(res.stdout).toContain('canon_scalar=yes');
    expect(res.stdout).toContain('canon_motif=yes');
    expect(res.stdout).toContain('canon_unlisted=no');
  });
});
