import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_IGNORE_RULES,
  createIgnoreMatcher,
  previewIgnore,
} from '../../packages/engine/src/ignore';
import { isProbablyText, mergeText, splitLinesKeepEnds } from '../../packages/engine/src/merge';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'elfsync-ignore-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ignore rules', () => {
  it('starts folders with the required default patterns', () => {
    expect(DEFAULT_IGNORE_RULES).toEqual(
      expect.arrayContaining(['node_modules/', '.git/', '*.tmp', '~$*', 'Thumbs.db']),
    );
    const matcher = createIgnoreMatcher(DEFAULT_IGNORE_RULES);
    expect(matcher('node_modules/pkg/index.js')).toBe(true);
    expect(matcher('src/.git/config')).toBe(true);
    expect(matcher('draft.tmp')).toBe(true);
    expect(matcher('~$report.docx')).toBe(true);
    expect(matcher('nested/Thumbs.db')).toBe(true);
    expect(matcher('src/index.ts')).toBe(false);
    // A project's own .gitignore often excludes secrets that must be backed up.
    expect(matcher('.env')).toBe(false);
  });

  it('supports gitignore syntax, negation, comments and Windows separators', () => {
    const matcher = createIgnoreMatcher([
      ...DEFAULT_IGNORE_RULES,
      '# generated files',
      '*.log',
      'build/',
      '!important.log',
      'secret/**/keys.txt',
    ]);
    expect(matcher('debug.log')).toBe(true);
    expect(matcher('important.log')).toBe(false);
    expect(matcher('build/output.js')).toBe(true);
    expect(matcher('src\\debug.log')).toBe(true);
    expect(matcher('secret/a/b/keys.txt')).toBe(true);
    expect(matcher('secret/keys.txt')).toBe(true);
    expect(matcher('src/keep.txt')).toBe(false);
  });

  it('lists which files a rule would skip before it is saved, without following symlinks', async () => {
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(path.join(dir, 'build'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'keep.ts'), 'keep');
    await writeFile(path.join(dir, 'src', 'debug.log'), 'skip');
    await writeFile(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'skip');
    await writeFile(path.join(dir, 'build', 'out.js'), 'skip');
    await writeFile(path.join(dir, 'notes.tmp'), 'skip');

    const preview = await previewIgnore(dir, [...DEFAULT_IGNORE_RULES, '*.log', 'build/']);
    expect(preview.skipped.sort()).toEqual(
      ['build/out.js', 'node_modules/pkg/index.js', 'notes.tmp', 'src/debug.log'].sort(),
    );
    expect(preview.kept).toEqual(['src/keep.ts']);
  });
});

describe('three-way text merge', () => {
  const base = 'line 1\nline 2\nline 3\nline 4\n';

  it('merges edits to different lines cleanly', () => {
    const ours = 'line 1 ours\nline 2\nline 3\nline 4\n';
    const theirs = 'line 1\nline 2\nline 3\nline 4 theirs\n';
    const merged = mergeText(base, ours, theirs);
    expect(merged.clean).toBe(true);
    expect(merged.result).toBe('line 1 ours\nline 2\nline 3\nline 4 theirs\n');
  });

  it('reports a conflict when both edit the same line differently', () => {
    const ours = 'line 1\nline 2 ours\nline 3\nline 4\n';
    const theirs = 'line 1\nline 2 theirs\nline 3\nline 4\n';
    const merged = mergeText(base, ours, theirs);
    expect(merged.clean).toBe(false);
    expect(merged.result).toContain('line 2 ours');
    expect(merged.result).toContain('line 2 theirs');
    expect(merged.result).not.toBe(ours);
    expect(merged.result).not.toBe(theirs);
  });

  it('treats identical edits as a clean merge', () => {
    const changed = 'line 1\nline 2\nline 3\nline 4 same\n';
    const merged = mergeText(base, changed, changed);
    expect(merged.clean).toBe(true);
    expect(merged.result).toBe(changed);
  });

  it('preserves line endings and trailing newline state', () => {
    expect(splitLinesKeepEnds('a\r\nb\nc')).toEqual(['a\r\n', 'b\n', 'c']);
    const crlfBase = 'one\r\ntwo\r\nthree\r\n';
    const ours = 'one ours\r\ntwo\r\nthree\r\n';
    const theirs = 'one\r\ntwo\r\nthree theirs\r\n';
    const merged = mergeText(crlfBase, ours, theirs);
    expect(merged.clean).toBe(true);
    expect(merged.result).toBe('one ours\r\ntwo\r\nthree theirs\r\n');
  });

  it('distinguishes text from binary content', () => {
    expect(isProbablyText(new TextEncoder().encode('hello\nworld'))).toBe(true);
    expect(isProbablyText(new TextEncoder().encode('héllo wörld'))).toBe(true);
    expect(isProbablyText(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]))).toBe(false);
    expect(isProbablyText(Uint8Array.from([0xff, 0xfe, 0xfd]))).toBe(false);
    expect(isProbablyText(new Uint8Array())).toBe(true);
  });
});
