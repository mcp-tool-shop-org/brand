import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { spawn } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// Minimal valid 1x1 PNG (67 bytes)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const SCRIPT_PATH = resolve(import.meta.dirname, '..', 'scripts', 'sync-org-logos.sh');

function findBash(): string {
  if (process.platform === 'win32') {
    const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
    if (existsSync(gitBash)) return gitBash;
  }
  return 'bash';
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
}

interface MockStats {
  methodCounts: Record<string, Record<string, number>>;
  getBytes: number;
  maxInFlight: number;
}

interface MockServer {
  baseUrl: string;
  stats: MockStats;
  resetStats: () => void;
  close: () => Promise<void>;
}

async function startMockServer(
  routes: Record<string, { status: number; body?: Buffer; contentType?: string }>,
  delayMs = 0,
): Promise<MockServer> {
  let inFlight = 0;
  const stats: MockStats = {
    methodCounts: {},
    getBytes: 0,
    maxInFlight: 0,
  };

  const server: Server = createServer((req, res) => {
    const urlPath = req.url ?? '/';
    const method = req.method ?? 'GET';
    stats.methodCounts[urlPath] ??= {};
    stats.methodCounts[urlPath][method] = (stats.methodCounts[urlPath][method] ?? 0) + 1;

    inFlight += 1;
    if (inFlight > stats.maxInFlight) {
      stats.maxInFlight = inFlight;
    }

    const respond = () => {
      inFlight -= 1;
      const route = routes[urlPath];
      if (!route) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end(method === 'HEAD' ? undefined : 'not found');
        return;
      }
      const body = route.body ?? Buffer.alloc(0);
      res.writeHead(route.status, {
        'Content-Type': route.contentType ?? 'image/png',
        'Content-Length': String(body.length),
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        stats.getBytes += body.length;
        res.end(body);
      }
    };

    if (delayMs > 0) {
      setTimeout(respond, delayMs);
    } else {
      respond();
    }
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, '127.0.0.1', () => resolveListen());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock HTTP server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    stats,
    resetStats: () => {
      stats.methodCounts = {};
      stats.getBytes = 0;
      stats.maxInFlight = 0;
    },
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}

function makeFakeGhBin(workDir: string, repoNames: string[]): string {
  const binDir = join(workDir, 'fake-bin');
  mkdirSync(binDir, { recursive: true });
  const ghScript = join(binDir, 'gh');
  const lines = [
    '#!/usr/bin/env bash',
    'if [[ "$1" == "auth" ]]; then',
    '  exit 0',
    'fi',
    'if [[ "$1" == "repo" && "$2" == "list" ]]; then',
    ...repoNames.map((name) => `  printf '%s\\n' '${name}'`),
    '  exit 0',
    'fi',
    'exit 1',
    '',
  ].join('\n');
  writeFileSync(ghScript, lines, { encoding: 'utf8', mode: 0o755 });
  return binDir;
}

describe('scripts/sync-org-logos.sh', () => {
  let tempDir: string;
  let bashBin: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'brand-sync-org-test-'));
    mkdirSync(join(tempDir, 'logos'), { recursive: true });
    bashBin = findBash();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function runSyncScript(
    binDir: string,
    baseUrl: string,
    args: string[] = [],
    extraEnv: Record<string, string> = {},
  ): Promise<{ status: number | null; stdout: string; stderr: string }> {
    const posixBin = toPosixPath(binDir);
    const posixScript = toPosixPath(SCRIPT_PATH);
    return new Promise((resolveRun, rejectRun) => {
      const child = spawn(bashBin, [posixScript, '--org', 'test-org', ...args], {
        cwd: tempDir,
        env: {
          ...process.env,
          PATH: `${posixBin}:${process.env.PATH ?? ''}`,
          SYNC_RAW_BASE_URL: baseUrl,
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        rejectRun(new Error(`sync-org-logos.sh timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 30_000);
      child.on('error', (err) => {
        clearTimeout(timer);
        rejectRun(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolveRun({ status: code, stdout, stderr });
      });
    });
  }

  it('fetches each matching logo with exactly 1 HTTP GET (never double-downloads) and skips second run', async () => {
    const repos = ['alpha', 'beta', 'gamma', 'bad-mime', 'no-logo'];
    const server = await startMockServer({
      '/test-org/alpha/main/readme.png': { status: 200, body: TINY_PNG, contentType: 'image/png' },
      '/test-org/beta/main/logo.png': { status: 200, body: TINY_PNG, contentType: 'image/png' },
      '/test-org/gamma/main/readme.png': { status: 200, body: TINY_PNG, contentType: 'image/png' },
      '/test-org/bad-mime/main/readme.png': {
        status: 200,
        body: Buffer.from('<html>not an image</html>'),
        contentType: 'text/html',
      },
    });

    try {
      const binDir = makeFakeGhBin(tempDir, repos);
      const first = await runSyncScript(binDir, server.baseUrl, [], { SYNC_CONCURRENCY: '3' });
      expect(first.status, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`).toBe(10);

      // Every matching logo URL must be fetched exactly once.
      expect(server.stats.methodCounts['/test-org/alpha/main/readme.png']).toEqual({ GET: 1 });
      expect(server.stats.methodCounts['/test-org/beta/main/logo.png']).toEqual({ GET: 1 });
      expect(server.stats.methodCounts['/test-org/gamma/main/readme.png']).toEqual({ GET: 1 });

      // Total downloaded bytes for valid images + bad-mime HTML must reflect 1 GET each.
      const expectedBytes = TINY_PNG.length * 3 + Buffer.from('<html>not an image</html>').length;
      expect(server.stats.getBytes).toBe(expectedBytes);

      // Logos written to normalized readme.png paths; bad-mime and no-logo not created.
      expect(readFileSync(join(tempDir, 'logos', 'alpha', 'readme.png'))).toEqual(TINY_PNG);
      expect(readFileSync(join(tempDir, 'logos', 'beta', 'readme.png'))).toEqual(TINY_PNG);
      expect(readFileSync(join(tempDir, 'logos', 'gamma', 'readme.png'))).toEqual(TINY_PNG);
      expect(existsSync(join(tempDir, 'logos', 'bad-mime', 'readme.png'))).toBe(false);
      expect(existsSync(join(tempDir, 'logos', 'no-logo'))).toBe(false);

      expect(first.stdout).toContain('New:            3');
      expect(first.stdout).toContain('Rejected:       1');
      expect(first.stdout).toContain('No logo:        1');

      // Re-run with unchanged logos: exit 0 and still exactly 1 GET per logo.
      server.resetStats();
      const second = await runSyncScript(binDir, server.baseUrl, [], { SYNC_CONCURRENCY: '3' });
      expect(second.status, `stdout:\n${second.stdout}\nstderr:\n${second.stderr}`).toBe(0);
      expect(server.stats.methodCounts['/test-org/alpha/main/readme.png']).toEqual({ GET: 1 });
      expect(server.stats.methodCounts['/test-org/beta/main/logo.png']).toEqual({ GET: 1 });
      expect(server.stats.methodCounts['/test-org/gamma/main/readme.png']).toEqual({ GET: 1 });
      expect(second.stdout).toContain('Unchanged:      3');
    } finally {
      await server.close();
    }
  });

  it('uses HTTP HEAD in --dry-run mode with zero body bytes transferred', async () => {
    const repos = ['alpha'];
    const server = await startMockServer({
      '/test-org/alpha/main/readme.png': { status: 200, body: TINY_PNG, contentType: 'image/png' },
    });

    try {
      const binDir = makeFakeGhBin(tempDir, repos);
      const res = await runSyncScript(binDir, server.baseUrl, ['--dry-run']);
      expect(res.status, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).toBe(0);
      expect(server.stats.methodCounts['/test-org/alpha/main/readme.png']).toEqual({ HEAD: 1 });
      expect(server.stats.getBytes).toBe(0);
      expect(existsSync(join(tempDir, 'logos', 'alpha', 'readme.png'))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('checks repos with bounded concurrency (parallel and capped at SYNC_CONCURRENCY)', async () => {
    const repos = Array.from({ length: 12 }, (_, idx) => `repo-${String(idx + 1).padStart(2, '0')}`);
    const routes: Record<string, { status: number; body?: Buffer; contentType?: string }> = {};
    for (const repo of repos) {
      routes[`/test-org/${repo}/main/readme.png`] = {
        status: 200,
        body: TINY_PNG,
        contentType: 'image/png',
      };
    }

    const server = await startMockServer(routes, 250);

    try {
      const binDir = makeFakeGhBin(tempDir, repos);
      const start = Date.now();
      const res = await runSyncScript(binDir, server.baseUrl, [], { SYNC_CONCURRENCY: '4' });
      const elapsedMs = Date.now() - start;

      expect(res.status, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).toBe(10);
      expect(server.stats.maxInFlight).toBeGreaterThanOrEqual(2);
      expect(server.stats.maxInFlight).toBeLessThanOrEqual(4);
      // Verify every single repo was still fetched exactly once.
      for (const repo of repos) {
        expect(server.stats.methodCounts[`/test-org/${repo}/main/readme.png`]).toEqual({ GET: 1 });
      }
      // 12 sequential 250ms requests take >=3000ms even ignoring process startup;
      // 4-way concurrency overlaps network wait and finishes well below that bound.
      expect(elapsedMs).toBeLessThan(3000);
    } finally {
      await server.close();
    }
  });

  it('exits 2 on invalid SYNC_CONCURRENCY', async () => {
    const binDir = makeFakeGhBin(tempDir, []);
    const res = await runSyncScript(binDir, 'http://127.0.0.1:1', [], { SYNC_CONCURRENCY: '0' });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('SYNC_CONCURRENCY');
  });
});
