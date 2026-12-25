# Recovering and restoring ElfSync files

ElfSync restores files with the password or recovery key used to encrypt the vault. There is no email password reset. If both the password and the recovery key are lost, the files cannot be recovered.

## In the app

- **Forgotten password:** choose **Recovery key** on the unlock screen or the restore wizard's unlock step, then enter the saved 64-character key. There is no email reset.
- **Restore an existing backup on a new computer:** install ElfSync, choose **Restore an existing one**, sign in to the same Google account, let ElfSync find the folder and `vault.json`, then unlock with the password or recovery key. Browse files by original path (deleted files and older versions are included), choose **Download selected**, **Quick restore selected** or **Quick restore everything**, and review the final restored/skipped/failed summary.
- **Changed Windows username or drive letter:** quick restore proposes a new root for each original root; edit the mapping before restoring. Existing different files trigger a replace / keep both / skip choice that can apply to all conflicts in that restore.
- **Old version or rollback:** in Item detail, expand a file's version history and choose **Preview** or **Restore**. Restoring an old version writes a new current version, so the rollback can itself be undone.
- **Changed password:** Settings → Change password asks for the current password, re-locks the vault key with the new password and does not re-upload files; the recovery key stays valid. New passwords need at least 12 characters with a capital letter, a number and a symbol.
- **Password may have leaked:** Settings → Replace vault key re-encrypts and re-uploads every content object, replaces records, snapshots and vault metadata, and issues a new recovery key. Destroy the old recovery key afterwards.

Quick restore leaves deleted files out unless they are selected. Each restored file is decrypted and checked in a temporary location before it is moved into place, and automatic backup of restored items starts only after the restore finishes, so a half-restored folder is never recorded as a mass deletion.

## Without the app or Google sign-in

The offline tool is built from `lib/decrypt-cli` and uses the same format implementation. Download the backup folder, or one `.enc` file plus `vault.json`, from the Google Drive website and run:

```powershell
# One file
node dist/decrypt-cli/elfsync-decrypt.cjs --file notes.txt.enc --vault vault.json --output notes.txt

# Whole folder: list everything, including older versions and deleted files
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --list

# Restore current active files (deleted files are left out unless selected)
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --all --output .\restored

# Choose a deleted file or older version individually
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --file-id <fileId> --version <versionId> --output .\one-file.txt
```

In an installed build, use `release\win-unpacked\resources\decrypt-tool\elfsync-decrypt.cmd` (or `resources\decrypt-tool\elfsync-decrypt.cmd` next to the installed app) instead of `node dist\decrypt-cli\elfsync-decrypt.cjs`. The tool asks for a password or recovery key if not supplied through `--password` / `--recovery-key` or the environment variables `ELFSYNC_PASSWORD` / `ELFSYNC_RECOVERY_KEY`. It needs no Google sign-in and no network access, but it does need the password or recovery key.

The tool refuses altered, swapped, wrong-version or wrong-path objects and reports when a previous version is available. Exit codes are 0 for success, 2 for bad usage, 3 for a wrong password or recovery key, and 4 for a restore failure. When restoring one encrypted file without `--vault`, the tool looks for `vault.json` beside the `.enc` file. When `--output` is omitted for a single file, the `.enc` suffix is removed.

## Keep these outside the backup

Your encryption password and recovery key are the only ways in. Keep your Google password, its two-step backup codes and the recovery key somewhere outside the protected folders and outside Google Drive. A dead laptop that held the only Google password and the only recovery key locks the owner out of both. BitLocker or device encryption is recommended for a stolen laptop.

The recovery key is displayed as 64 uppercase hexadecimal characters in sixteen groups of four. Setup offers it as a downloadable file and a printable page, and it is never emailed or uploaded. The app warns if the saved key file is inside a protected folder, where it would be locked inside the vault it is meant to open. If setup is closed after the vault is created but before the recovery key is saved and confirmed, the vault uses the password you set; the recovery key can be regenerated later from Settings → Replace vault key using the current password. Complete the recovery-key step before closing setup.

See [SECURITY_MODEL.md](SECURITY_MODEL.md) for the full security model and [FORMAT.md](../FORMAT.md) for the backup format and offline decryption details.
