/**
 * manifest.ts — SHA-256 integrity manifest for brand assets.
 *
 * The manifest is the trust foundation. It maps every logo file to its
 * SHA-256 hash so you can verify nothing has been tampered with.
 */

import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  renameSync,
  lstatSync,
  realpathSync,
  createReadStream,
  type Dirent,
} from 'node:fs';
import { readdir, lstat, realpath, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, relative, extname, isAbsolute, sep } from 'node:path';
import { globSync } from 'glob';
import { isUnsafePathSegment, SEGMENT_CHAR_HINT } from './utils/path-safety.js';

/**
 * Asset role — "primary" is the one canonical logo (readme.<ext> at the slug
 * root); "gallery" is any image inside a direct subfolder of the slug (e.g.
 * logos/<slug>/turnarounds/*.png). Optional on read so a manifest generated
 * before this field existed still parses; always populated on generate.
 *
 * The three model roles live under the RESERVED `model/` subfolder (MODEL_DIR
 * below) and are scanned by their own path, deliberately NOT through
 * SUPPORTED_FORMATS — see docs/model-channels-spec.md. A model is not an
 * image, and widening the image list to carry non-images would silently
 * change FORMAT_MAP, IMAGE_EXTENSIONS, IMAGE_EXTENSION_ORDER and the stats
 * glob, all of which derive from it.
 *
 *   "model"          — the 3D asset itself (asset.glb)
 *   "channel"        — a switchable texture layer (ch_<id>.png|webp)
 *   "model-manifest" — view.json, the subject-authored channel description
 */
export type AssetRole = 'primary' | 'gallery' | 'model' | 'channel' | 'model-manifest';

export interface AssetEntry {
  hash: string;
  size: number;
  format: string;
  role?: AssetRole;
  /** Present only when role === "gallery" — the direct subfolder name (e.g. "turnarounds"). */
  gallery?: string;
}

export interface Manifest {
  version: string;
  generated: string;
  algorithm: string;
  assets: Record<string, AssetEntry>;
}

export interface VerifyResult {
  verified: string[];
  changed: string[];
  added: string[];
  removed: string[];
  ok: boolean;
}

/**
 * SUPPORTED_FORMATS — single source of truth for image format support.
 *
 * Order matters: findLogoFile probes extensions in this order and returns
 * the first hit. Add new formats here ONLY; FORMAT_MAP, IMAGE_EXTENSIONS,
 * IMAGE_EXTENSION_ORDER, and the stats glob are all derived from this.
 */
export interface SupportedFormat {
  /** Extension WITHOUT the leading dot (e.g. "png") */
  ext: string;
  /** MIME-style format identifier stored in the manifest (e.g. "jpeg" for both .jpg and .jpeg) */
  format: string;
}

export const SUPPORTED_FORMATS: readonly SupportedFormat[] = [
  { ext: 'png', format: 'png' },
  { ext: 'jpg', format: 'jpeg' },
  { ext: 'jpeg', format: 'jpeg' },
  { ext: 'svg', format: 'svg' },
  { ext: 'webp', format: 'webp' },
] as const;

/** Map of ".ext" → format identifier, derived from SUPPORTED_FORMATS. */
const FORMAT_MAP: Record<string, string> = Object.fromEntries(
  SUPPORTED_FORMATS.map(f => [`.${f.ext}`, f.format])
);

/** Image extensions allowed in the manifest (everything else is ignored). Derived from SUPPORTED_FORMATS. */
export const IMAGE_EXTENSIONS = new Set(SUPPORTED_FORMATS.map(f => `.${f.ext}`));

/** Ordered list of extensions (without dot) for probing existence by priority. Derived from SUPPORTED_FORMATS. */
export const IMAGE_EXTENSION_ORDER = SUPPORTED_FORMATS.map(f => f.ext);

/**
 * Build a brace-expansion glob pattern from SUPPORTED_FORMATS for tools
 * (like stats) that need to match a per-slug pattern such as
 * `<slug>/readme.{png,jpg,jpeg,svg,webp}`.
 */
export function getFormatGlob(prefix = '*/readme'): string {
  return `${prefix}.{${SUPPORTED_FORMATS.map(f => f.ext).join(',')}}`;
}

/**
 * Error type thrown by manifest IO operations when reading a specific asset fails.
 * Carries the offending path + Node error code so callers can surface a helpful message
 * and pick the right exit code (operator vs unexpected).
 */
export class ManifestIOError extends Error {
  readonly path: string;
  readonly code: string | undefined;
  constructor(message: string, path: string, code: string | undefined) {
    super(message);
    this.name = 'ManifestIOError';
    this.path = path;
    this.code = code;
  }
}

/**
 * Compute SHA-256 hash of a file, returned as "sha256:<hex>".
 *
 * Hashes RAW, unnormalized bytes for every format — deliberately, not by
 * oversight. The manifest's documented contract (README.md, docs/handbook.md)
 * is "the manifest hash IS the SHA-256 of the file", so an operator's
 * independent `sha256sum <file>` must always agree with what generateManifest
 * stores. Normalizing (e.g. line-ending conversion for a text-based format
 * like svg) would silently break that contract — the stored hash would be of
 * a normalized COPY, not the file — and would weaken tamper detection by
 * making two byte-different files hash identically. A CRLF/LF checkout
 * hazard for text-based logo assets is real, but it belongs at the git
 * layer (`.gitattributes`: `logos/**\/*.svg binary`, so git never applies EOL
 * conversion to a tracked logo SVG), which keeps the checked-out bytes
 * identical on every platform — the hasher never needs to paper over a
 * difference that git no longer allows to exist on disk. (An earlier version
 * of this function normalized svg content before hashing; that was reverted
 * for exactly this reason — see F-b017896c.)
 */
export function hashFile(filePath: string): string {
  try {
    const content = readFileSync(filePath);
    const hex = createHash('sha256').update(content).digest('hex');
    return `sha256:${hex}`;
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    throw new ManifestIOError(
      `Failed to hash ${filePath}: ${e.message}`,
      filePath,
      e.code
    );
  }
}

/**
 * Async streaming counterpart to `hashFile`, returned as "sha256:<hex>".
 *
 * Streams raw, unnormalized bytes from disk via `createReadStream` so large
 * binary assets (3D `.glb` models, `.webp`/`.png` channels, galleries) never
 * require full-file synchronous buffer allocation on the main thread. Any
 * stream failure is wrapped in `ManifestIOError` with the original path and
 * Node error code.
 */
export function hashFileAsync(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(chunk);
    });
    stream.on('end', () => {
      resolve(`sha256:${hash.digest('hex')}`);
    });
    stream.on('error', (err: NodeJS.ErrnoException) => {
      reject(
        new ManifestIOError(
          `Failed to hash ${filePath}: ${err.message}`,
          filePath,
          err.code
        )
      );
    });
  });
}

/** Bounded worker-pool size for concurrent async stat + streaming SHA-256 hashing. */
const HASH_CONCURRENCY = Math.min(16, Math.max(4, availableParallelism() * 2));

/**
 * Run `fn` over `items` with at most `concurrency` workers in flight.
 * If any worker throws, no further items are dequeued, active workers settle
 * cleanly (preventing leaked open file handles on Windows), and the first
 * error is rethrown.
 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  let firstError: unknown = undefined;
  let hasError = false;

  async function worker(): Promise<void> {
    while (!hasError) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]!);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (hasError) throw firstError;
  return results;
}

/** Detect image format from extension */
function detectFormat(filePath: string): string {
  return FORMAT_MAP[extname(filePath).toLowerCase()] ?? 'unknown';
}

/**
 * Symlink / path-escape containment guard.
 *
 * A prior version of this file relied on glob's `follow: false` to "never
 * follow symlinks" (see the historical comment that used to sit on
 * generateManifest). That claim was FALSE: `follow` only controls whether
 * `**` (globstar) patterns descend into symlinked directories — per the
 * glob package's own docs, "Follow symlinked directories when expanding `**`
 * patterns." It has zero effect on the plain single-segment wildcard
 * patterns (a bare `*`, or `*` with a trailing slash) used throughout this
 * file. A directory junction or a file-level symlink placed
 * under logosDir was silently walked and hashed regardless of
 * `follow: false`, because nothing here ever called lstatSync to notice the
 * symlink in the first place (confirmed against glob v11.1.0, installed
 * alongside the ^13.0.6 dependency range: a junction at `logos/<slug>`
 * pointing outside the tree was enumerated as a slug and its content hashed;
 * a file-level symlink at `logos/<slug>/readme.png` pointing at an external
 * file was silently followed by plain readFileSync).
 *
 * The actual defense, applied to every candidate slug dir, gallery folder,
 * and file below: (1) lstat the candidate and reject it if it IS a symlink
 * — this also catches NTFS junctions, which Node's fs.lstatSync reports via
 * isSymbolicLink() === true on Windows — and (2) resolve its REAL path and
 * verify that real path is still contained inside the resolved scan root.
 * Rule (2) is what actually holds even where (1) alone would not: it also
 * rejects an entry reached through a symlink one level up that wasn't
 * re-checked at every step.
 */

/** realpathSync that returns null instead of throwing (root may legitimately not exist, e.g. a fresh repo with no logos/ yet). */
function safeRealpath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * True if `entryPath` is NOT a symlink/junction itself AND its fully-resolved
 * real path is contained inside `rootRealPath` (the already-resolved real
 * path of the scan root). False ("unsafe") on any lstat/realpath failure, or
 * when rootRealPath itself could not be resolved — fails closed.
 */
function isContained(entryPath: string, rootRealPath: string | null): boolean {
  if (rootRealPath === null) return false;

  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(entryPath);
  } catch {
    return false;
  }
  if (st.isSymbolicLink()) return false;

  let real: string;
  try {
    real = realpathSync(entryPath);
  } catch {
    return false;
  }
  if (real === rootRealPath) return true;
  const rel = relative(rootRealPath, real);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Warn (stderr) that a candidate was excluded because it is a symlink/junction or escapes the scan root. */
function warnEscaped(entryPath: string): void {
  process.stderr.write(
    `warning: skipping "${entryPath}" — it is a symlink/junction, or resolves outside the logos directory. Symlinked content is never included in the manifest.\n`
  );
}

/**
 * Find the first existing logo file for a slug under baseDir.
 * Probes extensions in IMAGE_EXTENSION_ORDER and returns the first hit,
 * or null if none exist.
 *
 * Matches case-INsensitively against the REAL directory listing — mirroring
 * generateManifest's own `/^readme\./i` matcher against actual entries —
 * instead of guessing a hardcoded-lowercase `readme.<ext>` path via
 * existsSync. The old existsSync-based probe only "worked" for an
 * uppercase/mixed-case file (e.g. README.PNG) by accident, on a
 * case-insensitive filesystem (Windows/macOS). On a case-sensitive
 * filesystem (Linux — this repo's own CI runs ubuntu-latest), that same
 * existsSync(...,'readme.png') call returns false for a real README.PNG
 * even though generateManifest correctly tracks it in the manifest — the
 * two functions must agree on whether a logo "exists".
 */
export function findLogoFile(slug: string, baseDir: string): { path: string; ext: string } | null {
  const slugPath = join(baseDir, slug);
  if (!existsSync(slugPath)) return null;

  let entries: string[];
  try {
    entries = globSync('*', { cwd: slugPath, nodir: true, follow: false });
  } catch {
    return null;
  }

  const rootRealPath = safeRealpath(baseDir);
  for (const ext of IMAGE_EXTENSION_ORDER) {
    const re = new RegExp(`^readme\\.${ext}$`, 'i');
    const hit = entries.find(f => re.test(f));
    if (!hit) continue;

    const fullPath = join(slugPath, hit);
    // Same containment guard as generateManifest (see isContained's doc) —
    // a symlinked/junctioned "readme" must not be reported as a real asset.
    if (!isContained(fullPath, rootRealPath)) {
      warnEscaped(fullPath);
      continue;
    }
    return { path: fullPath, ext };
  }
  return null;
}

/**
 * Reserved scratch-directory name patterns for `add-gallery`'s transient
 * swap scratch (the staging dir + backup dir it creates during its
 * rename-based directory swap — see src/commands/add-gallery.ts). These are
 * NEVER user content: they exist only for the instant between "copy into
 * staging" and "rename into place," and must be invisible to anything that
 * walks a slug directory looking for real galleries.
 *
 * Why this denylist exists — defense in depth, NOT the primary mechanism:
 * add-gallery.ts's stagingDirFor/backupDirFor helpers already name these
 * dirs with a leading dot, which is why glob's default `dot: false` behavior
 * already excludes them from the wildcard directory-listing pattern below —
 * that naming choice is the PRIMARY defense, and add-gallery.ts owns it
 * (this file only cross-references it). But nothing on THIS side enforced
 * the invariant: a future `dot: true` option, a glob major-version upgrade
 * that changes the default, or a differently-named/legacy scratch dir would
 * silently reintroduce the bug this guards against — generateManifest()
 * adopting a leftover swap-scratch dir left behind by a process that died
 * mid-swap as a second, phantom "gallery," corrupting manifest.json and
 * making a later `brand sync <slug>` fail with "ambiguous gallery" until a
 * human finds and deletes the directory by hand. Proved by the wave-3 audit;
 * tracked as F-ea059f0e.
 *
 * Two forms are matched, both anchored to add-gallery's own vocabulary:
 *   - the current reserved-prefix form: a dot-prefixed sibling named exactly
 *     `.brand-staging-<pid>-<timestamp>` or `.brand-backup-<pid>-<timestamp>`
 *     (stagingDirFor/backupDirFor in add-gallery.ts).
 *   - the legacy suffix form: the scratch marker appended directly onto the
 *     target gallery folder's own name (e.g.
 *     `turnarounds.brand-staging-12345-1690000000000`), as left behind by an
 *     older build that predates the dot-prefix fix — still possible to find
 *     on disk as a leftover from an interrupted run of that older code.
 */
export const GALLERY_SCRATCH_DIR_PATTERNS: readonly RegExp[] = [
  /^\.brand-(staging|backup)-/,
  /\.brand-(staging|backup)-\d+-\d+$/,
];

/** True if `name` matches one of GALLERY_SCRATCH_DIR_PATTERNS (see doc above). */
function isGalleryScratchDir(name: string): boolean {
  return GALLERY_SCRATCH_DIR_PATTERNS.some(re => re.test(name));
}

/**
 * MODEL_DIR — the RESERVED subfolder name under a slug that holds a 3D model
 * and its switchable channels. It is excluded from getGalleryFolders, so a
 * `model/` directory can never be adopted as a gallery.
 *
 * This exclusion is the whole point and it is load-bearing. Before it, the
 * gallery walker caught ANY subdirectory: dropping model files into
 * `logos/<slug>/model/` did not error — it silently registered them as
 * `role: "gallery"`, and `brand stats` counted models as gallery images.
 * That is a wrong manifest that LOOKS right, which is strictly worse than a
 * loud failure. Verified clean before reserving: zero `model/` directories
 * existed under logos/ and the only gallery name in use was "turnarounds",
 * so no existing asset changes role.
 */
export const MODEL_DIR = 'model';

/**
 * MODEL_ASSET_KINDS — extension -> (role, format) for files directly inside
 * `<slug>/model/`. Deliberately SEPARATE from SUPPORTED_FORMATS: that list's
 * own doc comment says "Add new formats here ONLY" precisely because four
 * other consumers derive from it, and none of them should learn about .glb
 * or .json. Anything in `model/` whose extension is not listed here is left
 * untracked rather than guessed at.
 */
const MODEL_ASSET_KINDS: Record<string, { role: AssetRole; format: string }> = {
  '.glb': { role: 'model', format: 'glb' },
  '.png': { role: 'channel', format: 'png' },
  '.webp': { role: 'channel', format: 'webp' },
  '.json': { role: 'model-manifest', format: 'json' },
};

/**
 * GATE-SEQUENCE detection (docs/model-channels-spec.md).
 *
 * Returns manifest keys under `<slug>/model/` that are recorded with a role
 * this build would not assign — in practice `role: "gallery"`, which is what
 * a brand build PREDATING MODEL_DIR produces for the same tree. Callers that
 * are about to write into `model/` (add-model) must refuse on a non-empty
 * result and tell the operator to regenerate the manifest first.
 *
 * The failure this closes is silent: an old build's manifest is structurally
 * valid, verifies clean, and is wrong. Nothing about it looks broken, so the
 * check has to be explicit rather than emergent.
 */
export function findMisroledModelAssets(manifest: Manifest): string[] {
  const modelSegment = `/${MODEL_DIR}/`;
  return Object.entries(manifest.assets)
    .filter(([key, entry]) => {
      if (!key.startsWith('logos/') || !key.includes(modelSegment)) return false;
      const kind = MODEL_ASSET_KINDS[extname(key).toLowerCase()];
      // Unknown extensions inside model/ are not tracked by this build, so a
      // pre-existing entry for one is not evidence of mis-roling.
      if (!kind) return false;
      return entry.role !== kind.role;
    })
    .map(([key]) => key)
    .sort();
}

/**
 * List the direct subfolder names under a slug (existence-based, not
 * filtered by content). Used by add-gallery/sync to discover or disambiguate
 * gallery collections without re-deriving the glob logic in generateManifest.
 *
 * Each candidate subfolder is verified via isContained (lstat + realpath
 * containment against baseDir) before being reported — a symlinked/
 * junctioned "gallery" folder must not be treated as real, whether this is
 * called internally by generateManifest or externally (add-gallery, tests).
 *
 * Also excludes add-gallery's own transient swap-scratch dirs (see
 * GALLERY_SCRATCH_DIR_PATTERNS above) — defense in depth so a leftover
 * `.brand-staging-*`/`.brand-backup-*` sibling from a process that died
 * mid-swap is never adopted as a phantom gallery (F-ea059f0e).
 */
export function getGalleryFolders(slug: string, baseDir: string): string[] {
  const slugPath = join(baseDir, slug);
  if (!existsSync(slugPath)) return [];
  const rootRealPath = safeRealpath(baseDir);
  return globSync('*/', { cwd: slugPath, follow: false })
    .map(d => d.replace(/\/$/, ''))
    .filter(sub => {
      // Defense in depth (F-ea059f0e): reject add-gallery's transient swap
      // scratch dirs explicitly, rather than relying on glob's default
      // dot-file exclusion as the only reason they're invisible here today.
      if (isGalleryScratchDir(sub)) return false;
      // MODEL_DIR is reserved and is scanned by its own path in
      // generateManifest. Excluding it HERE is what stops a `model/` folder
      // from being silently adopted as a gallery — see MODEL_DIR's doc.
      // This also means add-gallery/sync cannot create or target a gallery
      // literally named "model", which is intended.
      if (sub === MODEL_DIR) return false;
      const full = join(slugPath, sub);
      const safe = isContained(full, rootRealPath);
      if (!safe) warnEscaped(full);
      return safe;
    })
    .sort();
}

/** Async realpath that returns null instead of throwing when the target does not exist. */
async function safeRealpathAsync(targetPath: string): Promise<string | null> {
  try {
    return await realpath(targetPath);
  } catch {
    return null;
  }
}

/**
 * Async counterpart to `isContained`: rejects symlinks/junctions via `lstat`
 * and verifies `realpath(entryPath)` stays strictly inside `rootRealPath`.
 */
async function isContainedAsync(entryPath: string, rootRealPath: string | null): Promise<boolean> {
  if (rootRealPath === null) return false;

  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(entryPath);
  } catch {
    return false;
  }
  if (st.isSymbolicLink()) return false;

  let real: string;
  try {
    real = await realpath(entryPath);
  } catch {
    return false;
  }
  if (real === rootRealPath) return true;
  const rel = relative(rootRealPath, real);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Read directory entries asynchronously; returns `[]` on ENOENT and wraps other IO errors. */
async function readdirOrEmpty(dirPath: string): Promise<Dirent[]> {
  try {
    return await readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT') return [];
    throw new ManifestIOError(
      `Failed to read directory ${dirPath}: ${e.message}`,
      dirPath,
      e.code
    );
  }
}

/** True when a symlink/junction target resolves to a directory. */
async function isDirectoryTarget(fullPath: string): Promise<boolean> {
  try {
    return (await stat(fullPath)).isDirectory();
  } catch {
    return false;
  }
}

/** True for real directories and symlinks/junctions whose target is a directory. */
async function isDirectoryLike(entry: Dirent, fullPath: string): Promise<boolean> {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  return isDirectoryTarget(fullPath);
}

/** True for non-directory entries (files, or file/dangling symlinks). */
async function isNonDirectoryLike(entry: Dirent, fullPath: string): Promise<boolean> {
  if (entry.isDirectory()) return false;
  if (!entry.isSymbolicLink()) return true;
  return !(await isDirectoryTarget(fullPath));
}

interface DiscoveredAsset {
  file: string;
  key: string;
  role: AssetRole;
  gallery?: string;
  format?: string;
}

/**
 * Async bounded two-level discovery for a SINGLE slug under `logosDir`:
 *   - `<slug>/readme.<ext>` -> role `"primary"`
 *   - `<slug>/<gallery>/<file>` -> role `"gallery"`, gallery `<gallery>`
 *   - `<slug>/model/<file>` -> role `"model" | "channel" | "model-manifest"`
 *
 * Preserves all containment, reserved-directory (`MODEL_DIR`), scratch-dir
 * (`GALLERY_SCRATCH_DIR_PATTERNS`), and dot-prefixed exclusion rules.
 */
async function discoverSlugFiles(
  logosDir: string,
  realLogosDir: string | null,
  slug: string
): Promise<DiscoveredAsset[]> {
  if (slug.startsWith('.')) return [];
  const slugPath = join(logosDir, slug);

  let slugStat: Awaited<ReturnType<typeof lstat>>;
  try {
    slugStat = await lstat(slugPath);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT') return [];
    throw new ManifestIOError(`Failed to stat ${slugPath}: ${e.message}`, slugPath, e.code);
  }

  if (slugStat.isSymbolicLink()) {
    if (await isDirectoryTarget(slugPath)) {
      warnEscaped(slugPath);
    }
    return [];
  }
  if (!slugStat.isDirectory()) return [];

  if (!(await isContainedAsync(slugPath, realLogosDir))) {
    warnEscaped(slugPath);
    return [];
  }

  const found: DiscoveredAsset[] = [];
  const slugEntries = await readdirOrEmpty(slugPath);
  const galleryDirs: string[] = [];
  let hasModelDir = false;

  for (const entry of slugEntries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(slugPath, entry.name);
    const lowerExt = extname(entry.name).toLowerCase();

    // Primary: direct child files literally named readme.<ext>.
    if (IMAGE_EXTENSIONS.has(lowerExt) && /^readme\./i.test(entry.name)) {
      if (await isNonDirectoryLike(entry, full)) {
        if (await isContainedAsync(full, realLogosDir)) {
          const rel = `${slug}/${entry.name}`;
          found.push({ file: rel, key: `logos/${rel}`.replace(/\\/g, '/'), role: 'primary' });
        } else {
          warnEscaped(full);
        }
        continue;
      }
    }

    // Reserved model/ subfolder — never routed through gallery scanning.
    if (entry.name === MODEL_DIR) {
      if (await isDirectoryLike(entry, full)) {
        if (await isContainedAsync(full, realLogosDir)) {
          hasModelDir = true;
        } else {
          warnEscaped(full);
        }
      }
      continue;
    }

    if (isGalleryScratchDir(entry.name)) continue;

    if (await isDirectoryLike(entry, full)) {
      if (await isContainedAsync(full, realLogosDir)) {
        galleryDirs.push(entry.name);
      } else {
        warnEscaped(full);
      }
    }
  }

  if (galleryDirs.length > 0) {
    galleryDirs.sort();
    const galleryLists = await mapWithConcurrency(galleryDirs, HASH_CONCURRENCY, async (sub) => {
      const subPath = join(slugPath, sub);
      const subEntries = await readdirOrEmpty(subPath);
      const items: DiscoveredAsset[] = [];
      for (const gEntry of subEntries) {
        if (gEntry.name.startsWith('.')) continue;
        if (!IMAGE_EXTENSIONS.has(extname(gEntry.name).toLowerCase())) continue;
        const gFull = join(subPath, gEntry.name);
        if (!(await isNonDirectoryLike(gEntry, gFull))) continue;
        if (!(await isContainedAsync(gFull, realLogosDir))) {
          warnEscaped(gFull);
          continue;
        }
        const rel = `${slug}/${sub}/${gEntry.name}`;
        items.push({
          file: rel,
          key: `logos/${rel}`.replace(/\\/g, '/'),
          role: 'gallery',
          gallery: sub,
        });
      }
      return items;
    });
    for (const list of galleryLists) {
      found.push(...list);
    }
  }

  if (hasModelDir) {
    const modelPath = join(slugPath, MODEL_DIR);
    const modelEntries = await readdirOrEmpty(modelPath);
    for (const mEntry of modelEntries) {
      if (mEntry.name.startsWith('.')) continue;
      const kind = MODEL_ASSET_KINDS[extname(mEntry.name).toLowerCase()];
      if (!kind) continue;
      const mFull = join(modelPath, mEntry.name);
      if (!(await isNonDirectoryLike(mEntry, mFull))) continue;
      if (!(await isContainedAsync(mFull, realLogosDir))) {
        warnEscaped(mFull);
        continue;
      }
      const rel = `${slug}/${MODEL_DIR}/${mEntry.name}`;
      found.push({
        file: rel,
        key: `logos/${rel}`.replace(/\\/g, '/'),
        role: kind.role,
        format: kind.format,
      });
    }
  }

  return found;
}

/**
 * Stat and stream-hash discovered assets under a bounded worker pool,
 * emitting keys in deterministic lexicographical order regardless of
 * worker completion order.
 */
async function hashDiscoveredAssets(
  logosDir: string,
  discovered: readonly DiscoveredAsset[]
): Promise<Record<string, AssetEntry>> {
  const sorted = [...discovered].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const computed = await mapWithConcurrency(sorted, HASH_CONCURRENCY, async (item) => {
    const fullPath = join(logosDir, item.file);
    let size: number;
    try {
      size = (await stat(fullPath)).size;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      throw new ManifestIOError(
        `Failed to stat ${fullPath}: ${e.message}`,
        fullPath,
        e.code
      );
    }
    const hash = await hashFileAsync(fullPath);
    const entry: AssetEntry = {
      hash,
      size,
      format: item.format ?? detectFormat(fullPath),
      role: item.role,
      ...(item.gallery ? { gallery: item.gallery } : {}),
    };
    return [item.key, entry] as const;
  });

  const assets: Record<string, AssetEntry> = {};
  for (const [key, entry] of computed) {
    assets[key] = entry;
  }
  return assets;
}

/**
 * Scan and hash all tracked assets belonging to a single slug under `logosDir`.
 * Shared per-slug scanning primitive backing `updateManifestForSlug` and
 * matching `generateManifest`'s per-slug traversal semantics.
 */
export async function scanSlugAssets(
  logosDir: string,
  realLogosDir: string | null,
  slug: string
): Promise<Record<string, AssetEntry>> {
  const discovered = await discoverSlugFiles(logosDir, realLogosDir, slug);
  return hashDiscoveredAssets(logosDir, discovered);
}

/**
 * Generate a manifest from a BOUNDED two-level async scan of logosDir:
 *   <slug>/readme.<ext>          -> role "primary" (the one canonical logo)
 *   <slug>/model/<file>          -> roles "model" | "channel" | "model-manifest"
 *                                   (RESERVED dir, scanned by its own path via
 *                                   MODEL_ASSET_KINDS — never through
 *                                   SUPPORTED_FORMATS, and never as a gallery)
 *   <slug>/<anyDir>/<file>.<ext> -> role "gallery", gallery: <anyDir> (files
 *                                   directly inside the subfolder; no deeper
 *                                   nesting is tracked)
 */
export async function generateManifest(logosDir: string): Promise<Manifest> {
  const logosRealPath = await safeRealpathAsync(logosDir);
  const rootEntries = await readdirOrEmpty(logosDir);

  const slugCandidates: string[] = [];
  for (const entry of rootEntries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(logosDir, entry.name);
    if (await isDirectoryLike(entry, full)) {
      slugCandidates.push(entry.name);
    }
  }

  const perSlugLists = await mapWithConcurrency(
    slugCandidates,
    HASH_CONCURRENCY,
    slug => discoverSlugFiles(logosDir, logosRealPath, slug)
  );

  const assets = await hashDiscoveredAssets(logosDir, perSlugLists.flat());

  return {
    version: '1.0',
    generated: new Date().toISOString(),
    algorithm: 'sha256',
    assets,
  };
}

/**
 * Write manifest to disk as pretty-printed JSON.
 *
 * Atomic write: stage the new content at <path>.brand-tmp then rename onto the
 * target. On the same volume rename is atomic, so a concurrent reader (`brand
 * verify` / `audit` / `stats`, all of which JSON.parse the manifest) never
 * observes a torn, half-written file — it sees either the complete OLD content
 * or the complete NEW content, never malformed JSON. The manifest is the
 * integrity trust-root, so it gets the same guarantee as the READMEs that
 * sync.ts / migrate.ts rewrite via their own atomicWrite helpers.
 */
export function writeManifest(manifest: Manifest, outputPath: string): void {
  const tmp = `${outputPath}.brand-tmp`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  renameSync(tmp, outputPath);
}

/** Error thrown when the manifest file exists but cannot be parsed as JSON. */
export class ManifestParseError extends Error {
  readonly path: string;
  constructor(message: string, path: string) {
    super(message);
    this.name = 'ManifestParseError';
    this.path = path;
  }
}

/**
 * Manifest schema versions this CLI is compatible with.
 * Adding "2.0" later (with new optional fields) without breaking changes
 * extends this set; a TRULY breaking v2 would mint a new constant and
 * leave v1 readable for the migration window.
 */
export const SUPPORTED_MANIFEST_VERSIONS: ReadonlySet<string> = new Set(['1.0']);

/** Read manifest from disk */
export function readManifest(manifestPath: string): Manifest {
  if (!existsSync(manifestPath)) {
    throw new ManifestIOError(
      `Manifest not found: ${manifestPath}`,
      manifestPath,
      'ENOENT'
    );
  }
  const raw = readFileSync(manifestPath, 'utf-8');
  let parsed: Manifest;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ManifestParseError(
      `Manifest is not valid JSON (${manifestPath}): ${(err as Error).message}`,
      manifestPath
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ManifestParseError(
      `Manifest root must be a JSON object (${manifestPath}); got ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}.`,
      manifestPath
    );
  }
  // The return type promises `assets: Record<string, AssetEntry>`. Enforce that
  // invariant HERE — the one place typed callers trust — instead of letting a
  // valid-JSON-but-missing/garbage-`assets` manifest through to crash them with
  // a raw TypeError (Object.keys(undefined)) routed to the generic exit-3 path.
  // A malformed manifest is an operator error (exit 2 via ManifestParseError),
  // not an unexpected internal bug (exit 3); this guard restores that contract
  // for verifyManifest, `manifest --check`, audit's resolveMatchRole, and sync.
  const assets = (parsed as { assets?: unknown }).assets;
  if (assets === null || assets === undefined || typeof assets !== 'object' || Array.isArray(assets)) {
    throw new ManifestParseError(
      `Manifest is missing a valid "assets" object (${manifestPath}); got ${
        assets === undefined ? 'undefined' : assets === null ? 'null' : Array.isArray(assets) ? 'array' : typeof assets
      }. Re-run \`brand manifest\` to regenerate it.`,
      manifestPath
    );
  }
  // Soft version-check — warn (don't throw) for now; v2 will throw.
  if (parsed.version && !SUPPORTED_MANIFEST_VERSIONS.has(parsed.version)) {
    process.stderr.write(
      `warning: manifest version "${parsed.version}" is newer than this CLI knows about (supports: ${[...SUPPORTED_MANIFEST_VERSIONS].join(', ')}). Results may be incomplete.\n`
    );
  }
  return parsed;
}

/**
 * Incrementally update `manifest.json` for a single mutated `slug` without
 * re-walking or re-hashing unrelated slugs across `logosDir`.
 *
 * Contract:
 *   - Reads `manifestPath` via `readManifest(manifestPath)`.
 *   - If `manifestPath` does not exist yet (`ManifestIOError` with `code === 'ENOENT'`),
 *     falls back cleanly to `await generateManifest(logosDir)` + `writeManifest(...)`.
 *   - Fails loudly on `ManifestParseError` so a corrupt manifest is never
 *     silently overwritten with partial state.
 *   - Strips all existing keys prefixed `logos/${slug}/`, scans ONLY `slug` on
 *     disk (producing `{}` when the slug directory was removed), merges the
 *     updated entries, sorts ALL asset keys lexicographically, refreshes
 *     `generated`, and writes atomically via `writeManifest`.
 */
export async function updateManifestForSlug(
  logosDir: string,
  manifestPath: string,
  slug: string
): Promise<Manifest> {
  if (!slug || slug.trim().length === 0 || isUnsafePathSegment(slug)) {
    throw new ManifestIOError(
      `Invalid slug "${slug}" (${SEGMENT_CHAR_HINT}).`,
      slug,
      'EINVAL'
    );
  }

  let existing: Manifest | null = null;
  try {
    existing = readManifest(manifestPath);
  } catch (err) {
    if (err instanceof ManifestIOError && err.code === 'ENOENT') {
      existing = null;
    } else {
      throw err;
    }
  }

  if (existing === null) {
    const fresh = await generateManifest(logosDir);
    writeManifest(fresh, manifestPath);
    return fresh;
  }

  const realLogosDir = await safeRealpathAsync(logosDir);
  const slugAssets = await scanSlugAssets(logosDir, realLogosDir, slug);

  const slugPrefix = `logos/${slug}/`;
  const mergedEntries: Array<[string, AssetEntry]> = [];
  for (const [key, entry] of Object.entries(existing.assets)) {
    if (!key.startsWith(slugPrefix)) {
      mergedEntries.push([key, entry]);
    }
  }
  for (const [key, entry] of Object.entries(slugAssets)) {
    mergedEntries.push([key, entry]);
  }

  mergedEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const assets: Record<string, AssetEntry> = {};
  for (const [key, entry] of mergedEntries) {
    assets[key] = entry;
  }

  const updated: Manifest = {
    version: existing.version || '1.0',
    generated: new Date().toISOString(),
    algorithm: existing.algorithm || 'sha256',
    assets,
  };

  writeManifest(updated, manifestPath);
  return updated;
}

/** Verify current files against a stored manifest */
export async function verifyManifest(manifestPath: string, logosDir: string): Promise<VerifyResult> {
  const stored = readManifest(manifestPath);
  const current = await generateManifest(logosDir);

  const storedKeys = new Set(Object.keys(stored.assets));
  const currentKeys = new Set(Object.keys(current.assets));

  const verified: string[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  // Check files that exist now
  for (const key of currentKeys) {
    if (!storedKeys.has(key)) {
      added.push(key);
    } else if (stored.assets[key]?.hash !== current.assets[key]?.hash) {
      changed.push(key);
    } else {
      verified.push(key);
    }
  }

  // Check files that were in manifest but no longer exist
  for (const key of storedKeys) {
    if (!currentKeys.has(key)) {
      removed.push(key);
    }
  }

  return {
    verified,
    changed,
    added,
    removed,
    ok: changed.length === 0 && added.length === 0 && removed.length === 0,
  };
}
