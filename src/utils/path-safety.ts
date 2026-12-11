/**
 * path-safety.ts — Shared single-segment path validation and atomic file writes.
 *
 * Centralizes two load-bearing primitives previously duplicated across
 * add-gallery.ts, remove.ts, history.ts, sync.ts, and migrate.ts so security
 * fixes (such as blocking ASCII control characters \x00-\x1f) never drift
 * across subcommands (AUD-05).
 */

import { writeFileSync, renameSync } from 'node:fs';

/**
 * Characters forbidden inside a single path segment (slug or gallery name).
 * Blocks path separators (/ and \), Windows reserved filename characters
 * (: * ? " < > |), and ASCII control bytes (\x00-\x1f — NUL in particular
 * throws ERR_INVALID_ARG_VALUE inside fs / child_process syscalls, turning
 * an operator error into an unexpected runtime crash if unvalidated).
 */
export const INVALID_SEGMENT_CHARS = /[/\\:*?"<>|\x00-\x1f]/;

/** Human-readable restriction list included in operator-error diagnostics. */
export const SEGMENT_CHAR_HINT = 'no /, \\, :, *, ?, ", <, >, |, control chars, or ..';

/**
 * True when `value` contains unsafe characters or traversal tokens (`.`, `..`)
 * that disqualify it as a single bounded path segment. Callers check
 * `!value || value.trim().length === 0` separately for tailored empty-value
 * messages.
 */
export function isUnsafePathSegment(value: string): boolean {
  return INVALID_SEGMENT_CHARS.test(value) || value.includes('..') || value === '.';
}

/**
 * Stage `content` at `<targetPath>.brand-tmp` then atomically rename onto
 * `targetPath` (same-volume atomic, preventing torn reads on interruption).
 */
export function atomicWriteFile(targetPath: string, content: string): void {
  const tmp = `${targetPath}.brand-tmp`;
  writeFileSync(tmp, content, 'utf-8');
  renameSync(tmp, targetPath);
}
