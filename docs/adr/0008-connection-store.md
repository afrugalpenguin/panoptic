# 0008. Encrypted local connection store

- Status: Accepted (amended 2026-10-30 to describe what was built)
- Recorded: 2026-10-29

## Context

Connections must survive reinstalls and move between machines via a dotfiles repo without exposing secrets.

## Decision

Environments, connections, their secrets (SQL login passwords, Cosmos account keys) and app settings are stored together in one file, `%APPDATA%\Panoptic\store.bin`, encrypted as a single blob with DPAPI in CurrentUser scope (`apps/sidecar/Panoptic.Sidecar/ConfigStore.cs`). Every change rewrites the whole file through a temporary file that is then moved into place. Secrets never leave the sidecar: the config the UI receives carries none. A connection is in one environment or in none; since 31 Oct 2026 the config has a top-level `connections` list for the latter, which loads empty from older stores.

Since 8 Nov 2026 (#241, #196) the temporary file is flushed to disk before the move, and the store it replaces is copied to `store.bin.bak` first. A store that cannot be read is moved aside as before and replaced by that backup when it reads. Settings are checked on load as on save: a stored value a save would refuse loads as its default. Only one Panoptic runs on the default store: a second launch brings the open window forward and exits (tauri-plugin-single-instance); a run with its own store (`PANOPTIC_STORE`) is not limited.

Since 2 Dec 2026 (#403) the text of open query tabs is kept for the next start in a second file, `store.tabs.bin`, encrypted the same way. It is apart from the store because it is rewritten as the user types, and so that turning the setting off deletes it. It holds no secrets of its own, but SQL can contain sensitive values, which is why it is encrypted and can be turned off (docs/query-editor.md, "Reopened tabs").

Entra tokens are not in this file. MSAL caches them in the user profile, also DPAPI-encrypted (`Credentials.cs`, ADR 0007).

## Amendment

As first accepted, this ADR put secrets in Windows Credential Manager and included export and import as a single file. Neither was built: secrets live in the same DPAPI-encrypted file as the rest of the store, and there is no export or import of the store.

Export and import move to M4 (plan.md, milestones): a single file holding environments and connections but no secrets, with credentials re-entered or re-acquired on import.

Built (#28, 2026-11-07): Settings > Connections has **Export to a file** and **Import from a backup**. The file is versioned JSON (`"format": "panoptic.connections"`, `"version": 1`) holding environments (name, colour, read-only) and connections (every setting but the id), and no secrets or settings. The sidecar reads and writes it (`Backup/ConnectionBackup.cs`, RPCs `backup.export`, `backup.read`, `backup.import`), so the UI has no file access and secrets never come near the file. Import shows a preview and adds the chosen connections with new ids: environments join one of the same name here (keeping its colour and read-only flag) or are created; a connection the store already has (the duplicate rule from #269), or of a kind or sign-in this version lacks, is skipped with the reason shown; a file from a newer format version is refused. Secrets, optionally passphrase-encrypted, would need this ADR changed first.

## Consequences

- The store is tied to the Windows user who wrote it. Copying `store.bin` to another machine is not a way to move connections; a backup file is, with passwords and keys entered again on the other machine.
- Settings and secrets share one file and one write, so they cannot get out of step with the connections they belong to.
