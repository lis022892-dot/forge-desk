// Pure, Electron-free logic for the local control API.
// Shared by controlServer.ts and scripts/test-control-api.mjs (via dist-electron build).
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';

export const CONTROL_BASE_PORT = 17654;
export const CONTROL_PORT_TRIES = 10; // 17654..17663
export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5MB single-file cap
export const MAX_READ_CHARS = 20000;
export const MAX_BODY_BYTES = 6 * 1024 * 1024; // JSON body cap (5MB file + overhead)

/** Constant-time token comparison. Empty/missing tokens never match. */
export function tokenMatches(provided: string | undefined | null, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * True when `target` is `root` itself or lives underneath it.
 * Both are resolved to absolute paths first, so `..` segments are collapsed
 * before the check (path traversal cannot sneak past).
 * Windows paths compare case-insensitively.
 */
export function isPathInside(root: string, target: string, platform: string = process.platform): boolean {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const r = p.resolve(root);
  const t = p.resolve(target);
  if (platform === 'win32') {
    const rl = r.toLowerCase();
    const tl = t.toLowerCase();
    return tl === rl || tl.startsWith(rl + p.sep);
  }
  return t === r || t.startsWith(r + p.sep);
}

/**
 * Resolve a requested path against the whitelist roots.
 * Relative paths are resolved against the first root.
 * Returns the absolute path when it stays inside some root, else null.
 */
export function resolveWithinRoots(
  requested: string,
  roots: string[],
  platform: string = process.platform,
): string | null {
  if (!requested || roots.length === 0) return null;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const abs = p.isAbsolute(requested) ? p.resolve(requested) : p.resolve(roots[0], requested);
  for (const root of roots) {
    if (isPathInside(root, abs, platform)) return abs;
  }
  return null;
}

export function isFileSizeAllowed(bytes: number): boolean {
  return Number.isFinite(bytes) && bytes >= 0 && bytes <= MAX_FILE_BYTES;
}

export function truncateText(text: string, max: number = MAX_READ_CHARS): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** Port candidates to try in order: base .. base+tries-1. */
export function portCandidates(base: number = CONTROL_BASE_PORT, tries: number = CONTROL_PORT_TRIES): number[] {
  return Array.from({ length: tries }, (_, i) => base + i);
}

/** Human-paced delay before typing: 300–900ms. */
export function humanDelayMs(rand: () => number = Math.random): number {
  return 300 + Math.floor(rand() * 601);
}
