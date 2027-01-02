/**
 * Regression tests for:
 *  - P3 Security (532b8aab): legend key hex validation in parseModelView, CLI
 *    add-model boundary, and view.astro defense-in-depth sanitization.
 *  - P2 A11y (b41f0064): 3D viewer contrast, live updates, pressed states,
 *    focus transfer, and inset focus-visible rings in view.astro.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseModelView, ModelViewParseError, MODEL_VIEW_SCHEMA } from '../src/model-view.js';

const CLI_PATH = resolve(__dirname, '..', 'dist', 'cli.js');
const VIEW_ASTRO_PATH = resolve(__dirname, '..', 'site', 'src', 'pages', '[slug]', 'view.astro');

function viewWithLegend(legend: Record<string, unknown>): string {
  return JSON.stringify({
    schema: MODEL_VIEW_SCHEMA,
    asset: 'asset.glb',
    channels: [
      {
        id: 'flat',
        label: 'Flat',
        texture: 'ch_flat.webp',
        filter: 'linear',
        categorical: false,
        legend,
      },
    ],
  });
}

describe('parseModelView legend key hex validation (532b8aab)', () => {
  it('accepts valid lowercase and uppercase #rrggbb legend keys and empty legend', () => {
    const valid = parseModelView(
      viewWithLegend({ '#000000': 'Background', '#3b7dd8': 'Class A', '#FFAA09': 'Class B' }),
      'valid.view.json'
    );
    expect(valid.channels[0].legend).toEqual({
      '#000000': 'Background',
      '#3b7dd8': 'Class A',
      '#FFAA09': 'Class B',
    });

    const empty = parseModelView(viewWithLegend({}), 'empty.view.json');
    expect(empty.channels[0].legend).toEqual({});
  });

  it.each([
    ['CSS injection payload', '#ff0000; --marker-css: MARKER_CSS_INJECTION'],
    ['named colour', 'red'],
    ['short 3-digit hex', '#fff'],
    ['CSS expression', 'expression(alert(1))'],
    ['missing hash', 'ff0000'],
    ['8-digit hex with alpha', '#ff0000ff'],
    ['trailing newline', '#ff0000\n'],
  ])('rejects invalid legend key: %s', (_label, badKey) => {
    expect(() => parseModelView(viewWithLegend({ [badKey]: 'Bad' }), 'bad.view.json')).toThrow(
      ModelViewParseError
    );
    expect(() => parseModelView(viewWithLegend({ [badKey]: 'Bad' }), 'bad.view.json')).toThrow(
      /#rrggbb/
    );
  });

  it('rejects non-string legend values even when the key is valid hex', () => {
    expect(() => parseModelView(viewWithLegend({ '#12ab34': 42 }), 'bad-val.view.json')).toThrow(
      /must be a string/
    );
  });
});

describe('brand add-model CLI rejects injected legend keys (real boundary)', () => {
  it('exits 2 with error "invalid-view-json" on injected legend key', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'brand-legend-cli-'));
    try {
      const logosDir = join(tempDir, 'logos');
      const srcDir = join(tempDir, 'src');
      const manifestPath = join(tempDir, 'manifest.json');
      mkdirSync(join(logosDir, 'subject-a'), { recursive: true });
      writeFileSync(join(logosDir, 'subject-a', 'readme.png'), 'fake-png');
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(join(srcDir, 'asset.glb'), 'fake-glb');
      writeFileSync(join(srcDir, 'ch_flat.webp'), 'fake-webp');
      writeFileSync(
        join(srcDir, 'view.json'),
        viewWithLegend({ '#ff0000; --marker-css: MARKER_CSS_INJECTION': 'Injected' })
      );

      const res = spawnSync(
        process.execPath,
        [
          CLI_PATH,
          'add-model',
          'subject-a',
          '--from',
          srcDir,
          '--logos',
          logosDir,
          '--manifest',
          manifestPath,
          '--dry-run',
          '--json',
        ],
        { encoding: 'utf-8', timeout: 15_000 }
      );

      expect(res.status).toBe(2);
      const payload = JSON.parse(res.stdout.trim());
      expect(payload).toMatchObject({
        ok: false,
        error: 'invalid-view-json',
        slug: 'subject-a',
      });
      expect(payload.message).toMatch(/#rrggbb/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('site/src/pages/[slug]/view.astro security & a11y contracts', () => {
  const source = readFileSync(VIEW_ASTRO_PATH, 'utf-8');

  it('sanitizes legend swatch colours with defense-in-depth hex check', () => {
    expect(source).toContain('const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;');
    expect(source).toContain("const safeColour = HEX_COLOUR.test(colour) ? colour : '#71717a';");
    expect(source).toContain('style={`background:${safeColour}`}');
    expect(source).not.toContain('style={`background:${colour}`}');
  });

  it('uses >= 3:1 interactive border tokens instead of border-white/15 or border-white/10 on controls and viewer containers', () => {
    const channelBtnMatch = source.match(/class="channel-btn[^"]*"/);
    const cameraBtnMatch = source.match(/class="camera-btn[^"]*"/);
    const viewerFrameMatch = source.match(/<div class="mt-6 rounded-lg border[^"]*"/);
    const provenanceMatch = source.match(/<details class="mt-8 rounded border[^"]*"/);
    expect(channelBtnMatch).not.toBeNull();
    expect(cameraBtnMatch).not.toBeNull();
    expect(viewerFrameMatch).not.toBeNull();
    expect(provenanceMatch).not.toBeNull();

    expect(channelBtnMatch![0]).not.toContain('border-white/15');
    expect(channelBtnMatch![0]).not.toContain('border-white/10');
    expect(channelBtnMatch![0]).toContain('border-[color:var(--color-edge-interactive,#71717a)]');

    expect(cameraBtnMatch![0]).not.toContain('border-white/15');
    expect(cameraBtnMatch![0]).not.toContain('border-white/10');
    expect(cameraBtnMatch![0]).not.toContain('opacity-80');
    expect(cameraBtnMatch![0]).toContain('border-[color:var(--color-edge-interactive,#71717a)]');

    expect(viewerFrameMatch![0]).not.toContain('border-white/10');
    expect(viewerFrameMatch![0]).toContain('border-[color:var(--color-edge-interactive,#71717a)]');

    expect(provenanceMatch![0]).not.toContain('border-white/10');
    expect(provenanceMatch![0]).toContain('border-[color:var(--color-edge-interactive,#71717a)]');

    expect(source).not.toContain('border-white/10');
    expect(source).toMatch(/\.channel-btn\[aria-pressed='true'\],\s*\.camera-btn\[aria-pressed='true'\]/);
    expect(source).toContain('border-color: #a1a1aa;');
  });

  it('removes permanent opacity-50 from #mv-status and adds live region semantics', () => {
    const statusMatch = source.match(/<p id="mv-status"[^>]*>/);
    const captionMatch = source.match(/<p id="caption"[^>]*>/);
    expect(statusMatch).not.toBeNull();
    expect(captionMatch).not.toBeNull();

    expect(statusMatch![0]).not.toContain('opacity-50');
    expect(statusMatch![0]).toContain('text-dim');
    expect(statusMatch![0]).toContain('role="status"');

    expect(captionMatch![0]).toContain('aria-live="polite"');
    expect(captionMatch![0]).toContain('aria-atomic="true"');
  });

  it('announces user-triggered channel switches without double-speaking on load and tracks camera pressed state', () => {
    expect(source).toMatch(/async function applyChannel\(id: string,\s*userInitiated = false\)/);
    expect(source).toContain('if (!ch || !mv.model) return;');
    expect(source).toContain('applyChannel(b.dataset.channel!, true)');
    expect(source).toContain('applyChannel(first.id, false)');
    expect(source).toMatch(/<button type="button" data-orbit=\{cam\.orbit\} aria-pressed="false"/);
    expect(source).toContain('const clearCameraPressed = () =>');
    expect(source).toContain("mv.addEventListener('pointerdown', clearCameraPressed);");
    expect(source).toContain("mv.addEventListener('keydown'");
  });

  it('transfers focus to #mv on reveal and uses forced-colors-safe inset focus-visible rings on controls', () => {
    expect(source).toMatch(/<model-viewer[\s\S]*?tabindex="-1"/);
    expect(source).toMatch(/mv\.dismissPoster\(\);\s*mv\.focus\(\);/);
    expect(source).not.toContain('focus-visible:outline-none');

    const mvMatch = source.match(/<model-viewer[\s\S]*?>/);
    const revealBtnMatch = source.match(/<button slot="poster" id="reveal-btn"[\s\S]*?>/);
    const channelBtnMatch = source.match(/class="channel-btn[^"]*"/);
    const cameraBtnMatch = source.match(/class="camera-btn[^"]*"/);
    for (const snippet of [mvMatch?.[0], revealBtnMatch?.[0], channelBtnMatch?.[0], cameraBtnMatch?.[0]]) {
      expect(snippet).toBeTruthy();
      expect(snippet).not.toContain('focus-visible:outline-none');
      expect(snippet).toContain('focus-visible:outline-2');
      expect(snippet).toContain('focus-visible:outline-transparent');
      expect(snippet).toContain('focus-visible:ring-2');
      expect(snippet).toContain('focus-visible:ring-inset');
      expect(snippet).toContain('focus-visible:ring-accent');
    }
    expect(mvMatch?.[0]).toContain('focus-visible:outline-offset-[-2px]');
    expect(revealBtnMatch?.[0]).toContain('focus-visible:outline-offset-[-2px]');
  });
});

describe('site/src/components/Search.astro WCAG 2.2 SC 4.1.3 live status contract (7efe1860)', () => {
  const SEARCH_ASTRO_PATH = resolve(__dirname, '..', 'site', 'src', 'components', 'Search.astro');

  it('mounts a persistent role="status" live region and mirrors Pagefind message updates', () => {
    const src = readFileSync(SEARCH_ASTRO_PATH, 'utf-8');
    expect(src).toContain('data-st-search-status');
    expect(src).toContain('role="status"');
    expect(src).toContain('aria-live="polite"');
    expect(src).toContain('aria-atomic="true"');
    expect(src).toContain("searchRoot.querySelector('.pagefind-ui__message')");
    expect(src).toContain('new MutationObserver(syncStatus)');
    expect(src).toContain('characterData: true');
    expect(src).toContain('liveStatus.textContent = nextMessage');
    expect(src).not.toContain("setAttribute('role', 'status')");
    expect(src).not.toContain("setAttribute('aria-live'");
  });
});
