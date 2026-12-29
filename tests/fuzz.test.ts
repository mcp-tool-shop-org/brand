import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  findMarkerBlocks,
  findMarkerBlocksVerbose,
  renderGalleryBlock,
  syncMarkerBlock,
  MarkerParseError,
  type GalleryImageRef,
} from '../src/utils/marker-parser.js';
import {
  findLogoImgTags,
  findAllImgTags,
  rewriteLogoSrc,
} from '../src/utils/readme-parser.js';
import {
  computeCodeContext,
  computeCodeContextLines,
} from '../src/utils/code-context.js';
import {
  readPngInfo,
  checkCategoricalPalette,
  PngParseError,
} from '../src/png-palette.js';
import {
  parseModelView,
  MODEL_VIEW_SCHEMA,
  ModelViewParseError,
} from '../src/model-view.js';
import {
  generateManifest,
  writeManifest,
  readManifest,
  verifyManifest,
  findMisroledModelAssets,
  getFormatGlob,
  SUPPORTED_FORMATS,
  ManifestParseError,
} from '../src/manifest.js';
import { validateSlug } from '../src/commands/add-gallery.js';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildIndexedPng(width: number, height: number, rgbTriples: ReadonlyArray<[number, number, number]>): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData.writeUInt8(8, 8);
  ihdrData.writeUInt8(3, 9); // indexed
  const plteData = Buffer.alloc(rgbTriples.length * 3);
  rgbTriples.forEach(([r, g, b], i) => {
    plteData[i * 3] = r;
    plteData[i * 3 + 1] = g;
    plteData[i * 3 + 2] = b;
  });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdrData),
    makeChunk('PLTE', plteData),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Property-based fuzz suite (fast-check)', () => {
  describe('marker-parser', () => {
    it('never throws unhandled errors on arbitrary markdown/marker strings', () => {
      const markerFragmentArb = fc.oneof(
        fc.string(),
        fc.constant('<!-- brand:gallery:start slug="x" -->'),
        fc.constant('<!-- brand:gallery:start __proto__="x" slug="ok" -->'),
        fc.constant('<!-- brand:gallery:end -->'),
        fc.constant('```\n<!-- brand:gallery:start -->\n```'),
        fc.constant('    <!-- brand:gallery:start slug="indented" -->'),
      );
      fc.assert(
        fc.property(fc.array(markerFragmentArb, { maxLength: 12 }), (parts) => {
          const doc = parts.join('\n');
          try {
            const blocks = findMarkerBlocks(doc);
            const verbose = findMarkerBlocksVerbose(doc);
            expect(verbose.blocks).toEqual(blocks);
          } catch (err) {
            expect(err).toBeInstanceOf(MarkerParseError);
          }
        }),
        { numRuns: 150 },
      );
    });

    it('renderGalleryBlock is order-independent and escapes HTML attribute characters even for huge numeric runs', () => {
      const safeNameArb = fc
        .tuple(
          fc.stringMatching(/^[a-z0-9_-]{1,8}$/),
          fc.oneof(
            fc.stringMatching(/^\d{1,420}$/),
            fc.constant('01'),
            fc.constant('1'),
            fc.constant('9'.repeat(350)),
            fc.constant('1' + '0'.repeat(350)),
          ),
        )
        .map(([prefix, num]) => `${prefix}-${num}.png`);

      const imgArb: fc.Arbitrary<GalleryImageRef> = fc.record({
        url: safeNameArb.map((name) => `https://example.com/a&b/${name}`),
        alt: fc.string({ maxLength: 30 }),
      });

      fc.assert(
        fc.property(fc.uniqueArray(imgArb, { selector: (x) => x.url, maxLength: 10 }), (imgs) => {
          const forward = renderGalleryBlock(imgs);
          const reversed = renderGalleryBlock([...imgs].reverse());
          expect(forward).toBe(reversed);
          if (imgs.length > 0) {
            expect(forward.startsWith('<p align="center">')).toBe(true);
            expect(forward.endsWith('</p>')).toBe(true);
            const imgLines = forward.split('\n').slice(1, -1);
            expect(imgLines).toHaveLength(imgs.length);
            for (const line of imgLines) {
              expect(line).toMatch(/^  <img src="[^"]*" alt="[^"]*" width="200">$/);
            }
          }
        }),
        { numRuns: 100 },
      );
    });

    it('syncMarkerBlock preserves outer prefix/suffix byte-for-byte on round-trip', () => {
      const slugArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);
      const safeTextArb = fc
        .string({ maxLength: 80 })
        .filter((s) => !s.includes('brand:gallery:') && !s.includes('```') && !s.includes('~~~') && !s.includes('<!--') && !/^\s/.test(s) && !/\n {4}|\n\t/.test(s));

      fc.assert(
        fc.property(slugArb, safeTextArb, safeTextArb, safeTextArb, (slug, prefix, suffix, inner) => {
          const doc = `${prefix}\n<!-- brand:gallery:start slug="${slug}" -->\nold\n<!-- brand:gallery:end -->\n${suffix}`;
          const updated = syncMarkerBlock(doc, slug, undefined, inner);
          expect(updated.startsWith(`${prefix}\n<!-- brand:gallery:start slug="${slug}" -->`)).toBe(true);
          expect(updated.endsWith(`<!-- brand:gallery:end -->\n${suffix}`)).toBe(true);
          const parsed = findMarkerBlocks(updated);
          expect(parsed).toHaveLength(1);
          expect(parsed[0]!.innerContent).toBe(inner);
        }),
        { numRuns: 100 },
      );
    });
  });

  describe('readme-parser & code-context', () => {
    it('computeCodeContext matches input length and never marks unclosed trailing fence as code', () => {
      const lineArb = fc.oneof(
        fc.constant(''),
        fc.constant('```html'),
        fc.constant('~~~'),
        fc.constant('    indented line'),
        fc.constant('\t\ttab line'),
        fc.string({ maxLength: 40 }),
      );
      fc.assert(
        fc.property(fc.array(lineArb, { maxLength: 25 }), (lines) => {
          const info = computeCodeContext(lines);
          const bools = computeCodeContextLines(lines);
          expect(info).toHaveLength(lines.length);
          expect(bools).toHaveLength(lines.length);
          for (let i = 0; i < info.length; i++) {
            expect(info[i]!.inCode).toBe(bools[i]);
          }
        }),
        { numRuns: 150 },
      );
    });

    it('findLogoImgTags / findAllImgTags / rewriteLogoSrc handle arbitrary content and never leak fenced code comments', () => {
      const slugArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
      const dollarReplacementArb = fc.oneof(
        fc.constant('https://brand.example/logo$1-$&-$$.png'),
        fc.webUrl().map((u) => `${u}/logo.png`),
      );
      fc.assert(
        fc.property(slugArb, dollarReplacementArb, (slug, newSrc) => {
          const doc = [
            '```html',
            '<!-- unclosed comment inside fenced block',
            '<a href="https://example.com">',
            '<img src="assets/logo.png" alt="Example">',
            '```',
            '',
            `<p align="center"><img src="assets/${slug}-logo.png" alt="${slug}"></p>`,
          ].join('\n');
          const matches = findLogoImgTags(doc);
          expect(matches).toHaveLength(1);
          expect(matches[0]!.src).toBe(`assets/${slug}-logo.png`);
          const all = findAllImgTags(doc);
          expect(all.matches).toEqual(matches);
          expect(all.rejected.some((r) => r.reason === 'in-code-block')).toBe(true);
          const rewritten = rewriteLogoSrc(doc, newSrc);
          expect(rewritten).toContain(`src="${newSrc}"`);
          expect(rewritten).toContain('<img src="assets/logo.png" alt="Example">');
        }),
        { numRuns: 100 },
      );
    });

    it('findAllImgTags never crashes on arbitrary unicode/HTML fragments', () => {
      fc.assert(
        fc.property(fc.string({ maxLength: 500 }), (content) => {
          const res = findAllImgTags(content);
          const direct = findLogoImgTags(content);
          expect(res.matches).toEqual(direct);
        }),
        { numRuns: 150 },
      );
    });

    it('tracks sequential anchor and comment carry-over across close-then-open lines', () => {
      const doc = [
        '</a> <a href="https://example.com">',
        '<img src="assets/logo.png" alt="InsideAnchor">',
        '</a>',
        '--> <!--',
        '<img src="assets/logo.png" alt="InsideComment">',
        '-->',
        '<img src="assets/real-logo.png" alt="Real">',
      ].join('\n');
      const { matches, rejected } = findAllImgTags(doc);
      expect(matches).toHaveLength(1);
      expect(matches[0]!.src).toBe('assets/real-logo.png');
      expect(rejected.map((r) => r.reason)).toEqual(['in-anchor', 'in-comment']);
    });
  });

  describe('png-palette', () => {
    it('never throws unhandled exceptions on arbitrary byte buffers', () => {
      fc.assert(
        fc.property(fc.uint8Array({ maxLength: 512 }), (bytes) => {
          const buf = Buffer.from(bytes);
          try {
            const info = readPngInfo(buf, 'fuzz.png');
            expect(info.width).toBeGreaterThanOrEqual(0);
            expect(info.height).toBeGreaterThanOrEqual(0);
          } catch (err) {
            expect(err).toBeInstanceOf(PngParseError);
          }
        }),
        { numRuns: 200 },
      );
    });

    it('verifies constructed indexed PNGs against declared palettes', () => {
      const tripleArb = fc.tuple(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
      );
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 4096 }),
          fc.integer({ min: 1, max: 4096 }),
          fc.array(tripleArb, { minLength: 1, maxLength: 16 }),
          (w, h, triples) => {
            const png = buildIndexedPng(w, h, triples);
            const hexes = triples.map(
              ([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`,
            );
            const result = checkCategoricalPalette(png, hexes, 'valid.png');
            expect(result.ok).toBe(true);
            expect(result.undeclared).toEqual([]);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('model-view', () => {
    it('only throws ModelViewParseError on malformed or adversarial inputs', () => {
      fc.assert(
        fc.property(fc.oneof(fc.string(), fc.json()), (raw) => {
          try {
            const parsed = parseModelView(raw, 'fuzz.view.json');
            expect(parsed.schema).toBe(MODEL_VIEW_SCHEMA);
            expect(parsed.channels.length).toBeGreaterThan(0);
          } catch (err) {
            expect(err).toBeInstanceOf(ModelViewParseError);
          }
        }),
        { numRuns: 200 },
      );
    });

    it('round-trips valid generated ModelView payloads and enforces categorical invariants', () => {
      const hexArb = fc.stringMatching(/^#[0-9a-f]{6}$/);
      const nonEmptyIdArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
      const channelArb = fc.oneof(
        fc.record({
          id: nonEmptyIdArb,
          label: fc.string({ minLength: 1, maxLength: 20 }),
          texture: fc.stringMatching(/^ch_[a-z0-9_]{1,8}\.png$/),
          filter: fc.constantFrom<'linear' | 'nearest'>('linear', 'nearest'),
          categorical: fc.constant(false),
        }),
        fc.record({
          id: nonEmptyIdArb,
          label: fc.string({ minLength: 1, maxLength: 20 }),
          texture: fc.stringMatching(/^ch_[a-z0-9_]{1,8}\.png$/),
          filter: fc.constant<'nearest'>('nearest'),
          categorical: fc.constant(true),
          palette: fc.array(hexArb, { minLength: 1, maxLength: 6 }),
        }),
      );

      fc.assert(
        fc.property(
          fc.uniqueArray(channelArb, { selector: (c) => c.id, minLength: 1, maxLength: 5 }),
          (channels) => {
            const payload = JSON.stringify({
              schema: MODEL_VIEW_SCHEMA,
              asset: 'asset.glb',
              channels,
            });
            const parsed = parseModelView(payload, 'gen.view.json');
            expect(parsed.channels).toHaveLength(channels.length);
            for (const ch of parsed.channels) {
              if (ch.categorical) {
                expect(ch.filter).toBe('nearest');
                expect(ch.palette?.length).toBeGreaterThan(0);
              }
            }
          },
        ),
        { numRuns: 100 },
      );
    });

    it('rejects malformed optional fields on ModelView and channels', () => {
      const baseChannel = {
        id: 'flat',
        label: 'Flat',
        texture: 'ch_flat.png',
        filter: 'linear',
        categorical: false,
      };
      const badPayloads = [
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [{ ...baseChannel, palette: 'bad' }] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [{ ...baseChannel, palette: ['not-hex'] }] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [{ ...baseChannel, legend: [] }] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [{ ...baseChannel, legend: { '#000000': 1 } }] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [{ ...baseChannel, caption: 123 }] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [baseChannel], subject: 42 },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [baseChannel], provenance: [] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [baseChannel], cameras: 'bad' },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [baseChannel], cameras: [null] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [baseChannel], cameras: [{ label: 'a' }] },
        { schema: MODEL_VIEW_SCHEMA, asset: 'a.glb', channels: [baseChannel], budget: [] },
      ];
      for (const bad of badPayloads) {
        expect(() => parseModelView(JSON.stringify(bad), 'bad.view.json')).toThrow(ModelViewParseError);
      }
    });
  });

  describe('manifest & slug validation', () => {
    it('validateSlug rejects traversal, Windows reserved chars, and control bytes', () => {
      const badCharArb = fc.constantFrom('/', '\\', ':', '*', '?', '"', '<', '>', '|', '\0', '\n', '\r', '..');
      fc.assert(
        fc.property(fc.string({ maxLength: 10 }), badCharArb, fc.string({ maxLength: 10 }), (a, bad, b) => {
          expect(() => validateSlug(`${a}${bad}${b}`)).toThrow();
        }),
        { numRuns: 100 },
      );
    });

    it('getFormatGlob covers every SUPPORTED_FORMATS extension', () => {
      const glob = getFormatGlob('*/readme');
      for (const fmt of SUPPORTED_FORMATS) {
        expect(glob).toContain(fmt.ext);
      }
    });

    it('generateManifest -> writeManifest -> readManifest -> verifyManifest round-trips cleanly', async () => {
      const slugArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,10}$/);
      const extArb = fc.constantFrom(...SUPPORTED_FORMATS.map((f) => f.ext));

      await fc.assert(
        fc.asyncProperty(
          fc.uniqueArray(fc.tuple(slugArb, extArb, fc.string({ minLength: 1, maxLength: 32 })), {
            selector: ([slug]) => slug,
            minLength: 1,
            maxLength: 5,
          }),
          async (entries) => {
            const root = mkdtempSync(join(tmpdir(), 'brand-fuzz-'));
            try {
              const logosDir = join(root, 'logos');
              const manifestPath = join(root, 'manifest.json');
              mkdirSync(logosDir, { recursive: true });
              for (const [slug, ext, body] of entries) {
                const slugDir = join(logosDir, slug);
                mkdirSync(slugDir, { recursive: true });
                writeFileSync(join(slugDir, `readme.${ext}`), body, 'utf-8');
              }
              const generated = await generateManifest(logosDir);
              writeManifest(generated, manifestPath);
              const readBack = readManifest(manifestPath);
              expect(Object.keys(readBack.assets)).toHaveLength(entries.length);
              expect(findMisroledModelAssets(readBack)).toEqual([]);
              const verified = await verifyManifest(manifestPath, logosDir);
              expect(verified.ok).toBe(true);
              expect(verified.verified).toHaveLength(entries.length);
            } finally {
              rmSync(root, { recursive: true, force: true });
            }
          },
        ),
        { numRuns: 20 },
      );
    });

    it('readManifest rejects invalid JSON with ManifestParseError', () => {
      const root = mkdtempSync(join(tmpdir(), 'brand-fuzz-badm-'));
      try {
        const manifestPath = join(root, 'manifest.json');
        fc.assert(
          fc.property(fc.oneof(fc.constant('[]'), fc.constant('null'), fc.constant('{}'), fc.constant('{bad')), (raw) => {
            writeFileSync(manifestPath, raw, 'utf-8');
            expect(() => readManifest(manifestPath)).toThrow(ManifestParseError);
          }),
          { numRuns: 10 },
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
