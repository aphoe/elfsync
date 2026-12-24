#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { writeFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  decryptOfflineFile,
  formatOfflineList,
  openOfflineFolder,
  type OfflineCredential,
} from '../../engine/src/decrypt';
import { normalizeRecoveryKey } from '../../engine/src/vault';
import { SOURCE_URL } from '../../engine/src/constants';

interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positional: string[];
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      index += 1;
    }
  }
  return { flags, positional };
}

function usage(): string {
  return `ElfSync decryption tool — no Google sign-in required

Restore one encrypted file downloaded from Drive with vault.json:
  elfsync-decrypt --file notes.txt.enc --vault vault.json --output notes.txt
  [--password <password> | --recovery-key <key>]

Restore from a whole downloaded backup folder:
  elfsync-decrypt --folder ./ElfSync --list
  elfsync-decrypt --folder ./ElfSync --all --output ./restored
  elfsync-decrypt --folder ./ElfSync --file-id <id> [--version <id>] --output ./file.txt
  [--password <password> | --recovery-key <key>]

Credentials may instead be set in ELFSYNC_PASSWORD or ELFSYNC_RECOVERY_KEY.
If omitted in a terminal, the tool asks for a password or recovery key.

Exit codes: 0 success, 2 bad usage, 3 wrong password/recovery key, 4 restore failed.
Format documentation and source: ${SOURCE_URL}
`;
}

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

function looksLikeRecoveryKey(value: string): boolean {
  try {
    normalizeRecoveryKey(value);
    return true;
  } catch {
    return false;
  }
}

async function getCredential(flags: Record<string, string | boolean>): Promise<OfflineCredential> {
  const recoveryKey = flagString(flags, 'recovery-key') ?? process.env.ELFSYNC_RECOVERY_KEY;
  if (recoveryKey) return { recoveryKey };
  const password = flagString(flags, 'password') ?? process.env.ELFSYNC_PASSWORD;
  if (password) {
    if (looksLikeRecoveryKey(password) && password.replace(/[^0-9a-fA-F]/g, '').length === 64) {
      return { recoveryKey: password };
    }
    return { password };
  }
  if (!input.isTTY) {
    throw new Error('Provide --password, --recovery-key, ELFSYNC_PASSWORD or ELFSYNC_RECOVERY_KEY');
  }
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question('Password or recovery key: ')).trim();
    return looksLikeRecoveryKey(answer) ? { recoveryKey: answer } : { password: answer };
  } finally {
    rl.close();
  }
}

async function writeVerifiedOutput(outputPath: string, content: Uint8Array): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const temp = `${outputPath}.elfsync-tmp-${Math.random().toString(16).slice(2)}`;
  await writeFile(temp, content);
  try {
    await rename(temp, outputPath);
  } catch {
    await rm(outputPath, { force: true }).catch(() => undefined);
    await rename(temp, outputPath);
  }
}

async function main(): Promise<number> {
  const { flags } = parseArgs(process.argv.slice(2));
  if (flags.help || flags.h || process.argv.length <= 2) {
    process.stdout.write(usage());
    return process.argv.length <= 2 && !flags.help ? 2 : 0;
  }

  const encryptedFile = flagString(flags, 'file');
  const vaultPath = flagString(flags, 'vault');
  const folderPath = flagString(flags, 'folder');

  try {
    const credential = await getCredential(flags);

    if (folderPath) {
      const folder = await openOfflineFolder(folderPath, credential);
      if (flags.list) {
        process.stdout.write(`${formatOfflineList(folder)}\n`);
        return 0;
      }
      if (flags.all) {
        const outDir = flagString(flags, 'output');
        if (!outDir) {
          process.stderr.write('Error: --output <folder> is required with --all\n');
          return 2;
        }
        const summary = await folder.restoreAll(outDir);
        for (const restored of summary.restored) {
          process.stdout.write(`Restored: ${restored.outputPath}\n`);
        }
        for (const skipped of summary.skipped) {
          process.stdout.write(`Skipped: ${skipped.originalPath} (${skipped.reason})\n`);
        }
        for (const failed of summary.failed) {
          process.stderr.write(
            `Failed: ${failed.originalPath}: ${failed.reason}${
              failed.previousVersionId ? ` (previous version: ${failed.previousVersionId})` : ''
            }\n`,
          );
        }
        return summary.failed.length > 0 ? 4 : 0;
      }
      const fileId = flagString(flags, 'file-id');
      if (fileId) {
        const out = flagString(flags, 'output');
        if (!out) {
          process.stderr.write('Error: --output <path> is required with --file-id\n');
          return 2;
        }
        const summary = await folder.restoreFile({
          fileId,
          versionId: flagString(flags, 'version'),
          outputPath: out,
        });
        for (const restored of summary.restored) {
          process.stdout.write(`Restored: ${restored.outputPath}\n`);
        }
        for (const issue of [...summary.skipped, ...summary.failed]) {
          process.stderr.write(
            `${summary.failed.includes(issue) ? 'Failed' : 'Skipped'}: ${issue.originalPath}: ${issue.reason}${
              issue.previousVersionId ? ` (previous version: ${issue.previousVersionId})` : ''
            }\n`,
          );
        }
        return summary.failed.length > 0 ? 4 : 0;
      }
      process.stderr.write('Error: use --list, --all or --file-id with --folder\n');
      return 2;
    }

    if (encryptedFile) {
      const resolvedVault =
        vaultPath ?? path.join(path.dirname(path.resolve(encryptedFile)), 'vault.json');
      if (!existsSync(resolvedVault)) {
        process.stderr.write(`Error: vault.json was not found at ${resolvedVault}\n`);
        return 2;
      }
      const restored = await decryptOfflineFile({
        encryptedFile,
        vaultPath: resolvedVault,
        password: credential.password,
        recoveryKey: credential.recoveryKey,
      });
      const out = flagString(flags, 'output') ?? encryptedFile.replace(/\.enc$/, '');
      await writeVerifiedOutput(out, restored.content);
      process.stdout.write(`Restored: ${out}\n`);
      return 0;
    }

    process.stderr.write('Error: provide --file or --folder. Use --help for usage.\n');
    return 2;
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    const message = error instanceof Error ? error.message : String(error);
    if (code === 'wrong_password' || code === 'invalid_recovery_key' || code === 'weak_password') {
      process.stderr.write(`Error: ${message}\n`);
      return 3;
    }
    process.stderr.write(`Error: ${message}\n`);
    return 4;
  }
}

void main().then((code) => {
  process.exitCode = code;
});
