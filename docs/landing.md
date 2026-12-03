# Landing and Seek spec

The empty workspace's start page ("C - Quiet wordmark") and Seek, the one box that finds environments, connections (in an environment or in none, docs/explorer-ux.md "Grouping") and recent objects. Seek lives in its own module (`apps/desktop/src/app/seek.ts`) so a later Ctrl+P palette reuses it unchanged.

## When it shows

The landing shows when no tab is in front **and** nothing is selected in the tree: with no tabs open, or on a start that brought query tabs back (docs/query-editor.md, "Reopened tabs"), whose strip is then above it until one is chosen. It replaces only the detail pane's empty state: a selected node still shows its details. Esc in the tree clears the selection and brings the landing back.

## Layout

A centred column, at most 460px wide:

- Header: the 32px mark (`src-tauri/icons/icon.svg`), `PANOPTIC` (16px, 600, letter-spacing 2.4px, muted), the version in mono 11px on the right.
- The Seek box: 56px tall, radius 12, a cyan border with a 4px cyan ring, placeholder "Environments, connections, recent objects" (what it searches; it does not search inside databases, #215), a `Ctrl P` chip. Focused when the landing shows, except on a first run.
- A muted line saying what Seek looks through: "Seeks 3 environments, 10 connections and the objects you have opened." ("No connections yet" with none.)
- Actions, 44px rows with dividers: New query `Ctrl N`, New connection `Ctrl Shift N` (New environment stays in the explorer footer), Import `Ctrl I` (dimmed). The last place is not repeated here: it is Seek's first row, "Pick up where you left off" (#223).
- **First run** (config loaded, no environments and no connections): Import comes first, then New connection, both undimmed with one muted line each ("Bring in saved connections from SSMS, Azure Data Studio or VS Code.", "Add a server or account by hand."), then New query. Import has focus instead of Seek, which has nothing to find yet (#220).
- Bottom left, mono 11px: a green dot (`--ok`, as in the status bar), "Ready" and "opened in NNN ms" when the engine is up; "Starting database engine..."; or "Database engine stopped" and Restart.
- Bottom right: a faded 300px "Panoptic" wordmark overflowing the corner, `aria-hidden`, behind everything. On a page too narrow for it, it scales with the page width (`20cqi`) so it still reads from "Pan".

The word "sidecar" never appears in user-facing text, here or in the status bar.

## Seek

One index over the loaded environments, their connections, the connections in no environment and the recent objects in usage. A connection in no environment ranks on its own name only and is never shown as, or under, an environment row.

**Nothing typed:** "Pick up where you left off" (the last place, pre-selected), then environments by last use (use count breaks ties, then the tree's order), capped at 5 with a muted "N more, type to find" hint, then connections in no environment (last used first, then by name), also capped at 5 with a hint, then up to 3 recent objects. At most 9 selectable rows; the hints are not rows. No environments and no connections, no rows.

**Typed:** the query splits into tokens, and every token must match (AND). Matching is case-insensitive substring; a prefix of the text scores 3, the start of a word 2, anywhere 1.

1. Environments where every token is in the environment's name or id, one of its hosts' names, or one of its recent objects' labels. Ranked by how well the tokens match the environment's own name, equal matches in the tree's order (explorer.envOrder), capped at 5 with a "more" hint (#222).
2. Every matching environment's connections whose name (with the environment's name) holds every token, grouped by environment in the order the environments rank, by name within each (#228).
3. Connections in no environment whose own name holds every token, best match first, then by name.
4. Recent objects, up to 3: the top environment's whose label or host name (with the environment's name) holds every token, then those on connections in no environment whose label or host name holds every token.

With no environment matching, the connections in no environment and their recent objects still show.

So "uk prod" ranks Prod first with only its `uk-` hosts under it: "uk" is in neither `us-prod-sql-01` nor "Prod".

**Rows:** an environment row shows its colour swatch and, for a read-only environment, the tree's READ ONLY pill; a connection row shows its engine badge, its environment's name and the same pill (#227).

**A miss:** something typed and no rows says what Seek searched: "Nothing matches. Seek looks through environments, connections and objects you have opened; expand a connection in the explorer to find anything else." In the connection picker: "No connection matches." (#215)

**Connections only** (the unconnected tab's picker): every connection, the last used one first when nothing is typed; typed, tokens AND across the host and environment names, the host name counting double, equal matches in the tree's order with connections in no environment last. A connection in no environment matches on its own name only.

**Stale usage:** usage outlives config. A remembered place whose connection has since been removed is never offered, in Seek. A place's environment is looked up from its connection, not remembered, so a connection that moved keeps its places under its new environment (or none).

### Keys

| Key | Does |
| --- | --- |
| Up / Down | Move the highlight |
| Enter | Environment: select it and collapse the others. Connection: the same, with the connection expanded. Either way focus moves to the tree, on that row. Place: reopen it. |
| Ctrl+Enter | A new query tab on the connection (an environment's first one); a place reopens |
| Tab | The next group's first row; past the last group, focus moves on |
| Esc | Clear the query; with nothing typed, focus the tree |

Click is Enter, Ctrl+click is Ctrl+Enter.

## App shortcuts

Ctrl+N is New query: with a node selected that offers it, on that node, as before; otherwise an unconnected tab. Ctrl+Shift+N is New connection (once the engine is ready), Ctrl+I is Import (left to the editor, where it opens suggestions), Ctrl+, opens Settings (once the engine is ready; Cmd+, on macOS, and it works from the editor too), Ctrl+P clears the selection and focuses Seek on the landing; with a tab in front (so no landing), it opens the same Seek box in a modal over the workspace, with the same rows and keys. Enter or Ctrl+Enter acts and closes it; Esc with nothing typed, or a click outside, closes it and focus goes back where it was. None of them fire while a dialog, a confirmation, a context menu or the Seek overlay is open, not even a node's Ctrl+N (#212).

## Usage

Kept in local storage under `panoptic.usage`, on this machine only, never sent anywhere:

- per environment, the last time a query tab was opened in it and how many times (a connection in no environment counts towards none);
- the last place: the environment, connection and node of the last query tab opened;
- recent objects: places below connection level (a database, table, view, procedure or container), newest first, 20 kept.

Pick up where you left off restores the **place only**: the tree focuses the environment and connection, selects the connection, and a new query tab opens on the node. Query tabs and their text come back separately (docs/query-editor.md, "Reopened tabs"). Broken or missing storage just means an empty landing.

## Unconnected query tabs

New query with nothing chosen opens "Query N", not connected: the editor (plain text) and, above it, "Not connected - choose a connection" with Seek scoped to connections. Run is disabled and IntelliSense is off until connected. The last used connection is pre-selected but never connected automatically. Choosing one connects the tab in place: it keeps its title and text, the editor switches to the connection's language, and the catalog loads. See docs/query-editor.md.

## Colours

In `src/app/app.css`, no hex in components. `--brand-cyan` (`#24c8db`) and `--brand-amber` (`#ffc131`) are the icon's two colours, the same in both themes, for the logo and decoration only. Text and outlines in those hues use the role tokens `--text-amber`, `--text-cyan` and `--focus-ring` (the Seek box's border), which keep the brand values in the dark theme and darker AA values in the light one. `--landing-bg`, `--wordmark-faded`, `--kbd-bg` and `--kbd-border` take the design's values in the dark theme and are derived from existing tokens in the light one, so the page stays readable there. `--accent` (blue) is untouched.

## Interpretations

- "Nine rows max" counts selectable rows; the "N more, type to find" line is a hint, not a row (1 resume + 5 environments + 3 recent = 9).
- A recent object is any node a query tab was opened on below connection level, newest first, 20 kept.
- "opened in NNN ms" is launch to engine ready, the moment the landing becomes usable.
- "Do not use the word sidecar anywhere user-facing" covers the status bar and error texts too, not only the landing.
- Light theme: the new variables get derived light values; the spec's exact hexes are the dark values.

## Out of scope for this change

A command palette (Ctrl+P over open tabs is Seek only, see "App shortcuts"), restoring tabs or their text, and indexing objects that have never been opened.
