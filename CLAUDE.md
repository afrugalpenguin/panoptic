# Panoptic

Fast Windows desktop database client. One explorer tree holds every environment (dev, UAT, prod) and every engine (SQL Server, Azure SQL, Synapse, Cosmos DB, PostgreSQL); the query editor, results grid and panes hang off the selected node. Public MIT repo, open core (ADR 0016).

## Layout

- `apps/desktop/` Svelte 5 UI (`src/`) in a Tauri 2 shell (`src-tauri/`, Rust, thin: window, updater, sidecar supervisor).
  - `src/app/` explorer, tree, Seek, dialogs, panes (`pane/` holds shared pane pieces). `src/query/` tabs, Monaco editor, grid, `intellisense/` (web worker).
  - `src/sidecar-types.generated.ts` is generated from the C# records: never hand-edit, run `pnpm types`.
  - `src/preview/` fake-sidecar preview for screenshots (`preview.html?app=...`). `src/bench/` perf harness.
- `apps/sidecar/` .NET 10 sidecar: all data access, auth, the encrypted (DPAPI) config store. JSON-RPC 2.0 over stdio.
  - `Backends/` one `IBackend` (+ `IQueryBackend` if it can query) per engine, registered in `BackendRegistry`.
- `docs/` specs per surface (`explorer-ux.md`, `query-editor.md`, `sidecar-protocol.md`, `design-tokens.md`, ...), `adr/`, `plan.md`, `benchmarks.md`, `release.md`.
- `changes/` one change fragment per user-visible PR. `scripts/` PowerShell build, release and dev-db helpers. `docker/` local dev databases.

## Commands (PowerShell, Windows)

```powershell
pnpm install
pnpm dev          # app with a framework-dependent sidecar
pnpm dev:seeded   # same, on a separate seeded store
pnpm test         # svelte-check (warnings fail), vitest (unit + headless Chromium browser tests), dotnet test
pnpm types        # regenerate UI types after changing a C# record
pnpm build        # release build and installer
.\scripts\dev-db.ps1          # local SQL Server, Postgres, Cosmos emulator (passwords in docker\.env)
```

Integration tests skip unless their env var is set (`PANOPTIC_TEST_SQL_PASSWORD`, `PANOPTIC_TEST_COSMOS=1`, see `IntegrationFacts.cs`). Skipped is reported as skipped, not passed.

## Architecture rules

- **The UI never names an engine.** It does not parse node ids or branch on connection kind. Labels, badges, auths, fields, actions, `dragText`, `copyText`, capabilities and error classification all come from the sidecar (`backends.describe`, node meta, `query.template`). New engine behaviour goes behind `IBackend`/`IQueryBackend`, not into the UI.
- Services and RPC methods reach a backend only through `BackendRegistry`. Optional contract members have defaults; `IQueryBackend` is all or nothing.
- Every request is cancellable (`$/cancelRequest`); pass the token down to the driver. Intentional aborts are not errors (no error row, no Problems entry).
- IntelliSense reads a sidecar-built catalog snapshot in a worker. Never a sidecar call per keystroke.
- Warm-up (`WarmUpAsync`) and reachability probes never sign in or run a query.
- Never log request params (they carry secrets); check driver messages for secrets before surfacing them.
- Read-only environments are a guard against mistakes, not a permission boundary. Fail closed.
- Performance budgets are real: window under 500 ms, node expand under 300 ms, 100k-row grid at 60 fps; build sizes gated by `scripts/check-sizes.ps1` (`docs/benchmarks.md`).

## UI rules

- Colours, sizes and spacing come only from the tokens in `src/app/app.css` (`docs/design-tokens.md`); light and dark both pass WCAG AA (`theme-contrast` test). Stay on the `--fs-*` scale; add no new in-between sizes.
- No `window.confirm/alert/prompt` (no-ops in Tauri): use `ConfirmDialog`. Every delete path goes through `App`'s `deleteConfig` (both enforced by source-scanning tests).
- User-facing word is "engine", not "kind" (the contract keeps `kind`).
- Layout must survive text sizes 12 to 18 in a 1280x800 window (`text-size-layout.browser.test.ts`).

## Workflow

- Feature branch and PR; never commit to `main`. Every merge to `main` releases, so CI is the only gate.
- Commit as `afrugalpenguin <35603421+afrugalpenguin@users.noreply.github.com>`, always with `git commit -s` (DCO check fails otherwise), plus a `Co-Authored-By: Claude` trailer.
- Conventional commits, scope required: `type(scope): description`, subject 72 chars max. Reference the issue (`Fixes #n`).
- `feat`/`fix` PRs add one `changes/<slug>.md`: a single plain user-facing line starting `Added:`, `Changed:`, `Fixed:` or `Removed:`. No PR numbers or code paths. Never edit a merged fragment.
- Read the relevant ADR before changing what it covers; new decisions get an ADR before the code.
- Dependencies: caret ranges in `package.json`, lock files committed (NuGet uses `packages.lock.json`, locked on CI). Pins only with a reason in CONTRIBUTING.md. Sidecar builds warnings-as-errors.
- No real server names, tenants or credentials anywhere, including tests, docs and screenshots. Synthetic data under `.example.test` (mockups use the fictional Fabrikam estate).

## Style

- Formatting per `.editorconfig`: LF, 2 spaces; 4 for C#, Rust, PowerShell, SQL; CRLF for `.ps1`/`.slnx`.
- SQL keywords lowercase in code and docs (Cosmos SQL stays UPPERCASE).
- Docs and UI text: plain, short sentences in British English. No em or en dashes anywhere.
- Comments explain why, and cite the issue (`#185`) or spec section they come from.
