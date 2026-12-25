import { merge } from 'node-diff3';

export interface TextMergeResult {
  clean: boolean;
  result: string;
}

/** Split text into lines while preserving each line's original ending. */
export function splitLinesKeepEnds(text: string): string[] {
  if (!text) return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Heuristic text detection for sync conflict handling. Content with a NUL byte,
 * invalid UTF-8, or a high share of control characters is treated as binary.
 */
export function isProbablyText(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;
  if (bytes.includes(0)) return false;
  let control = 0;
  for (const byte of bytes) {
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20) || byte === 0x7f) control += 1;
  }
  if (control / bytes.length > 0.05) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Three-way line merge: edits to different lines combine cleanly, edits to the
 * same line report a conflict. The caller must never write a conflicted result
 * into a real synced file.
 */
export function mergeText(base: string, ours: string, theirs: string): TextMergeResult {
  const merged = merge(splitLinesKeepEnds(ours), splitLinesKeepEnds(base), splitLinesKeepEnds(theirs), {
    excludeFalseConflicts: true,
  });
  return {
    clean: !merged.conflict,
    result: merged.result.join(''),
  };
}
