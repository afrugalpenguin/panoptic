# Query tab styles

Decided 2 Dec 2026. Mockups: "Panoptic query tab concepts" canvas, artboards A to D (the four styles) and "Settings - Tabs". All mock data is the fictional Fabrikam estate.

## Problem

Query tabs show only the database name plus an open counter (`orders (8)`). With the same database open in several environments or on several servers, every tab looks the same and the 3px colour band is too thin to tell them apart. The engine badge alone does not fix it: tabs on two Postgres servers carry the same badge.

## Principles

- The environment is the primary differentiator, as in the explorer. Engine and host are secondary and appear when they are needed to tell two tabs apart.
- One tab component, driven by a resolved style spec. The four styles are presets over the spec, not four components. The tab bar never reads the preset name.
- Everything the tab draws is precomputed when the tab set or the config changes (same rule as the tree). Render reads fields, it never computes labels, collisions or colours.
- Renaming, recolouring or reordering environments, and moving a connection, update open tabs.
- Colours and sizes come from the tokens in `app.css` (docs/design-tokens.md), so both themes work. The hex values below are the dark mockups', for reference.

## Tab data

`QueryTarget` (`apps/desktop/src/query/types.ts`) carries its connection's look: `envId`, `envName`, `envColor`, `readOnly`, `kind` and `host`. `QueryWorkspace.restyle` replaces it after every config change, as it already did for the colour and the read-only flag. A tab whose connection was removed keeps the last look it had, which ids alone could not give it. The connection's id is `scope.connection`.

`QueryWorkspace` derives one `TabPresentation` per query tab whenever `tabs`, the environments, the connections or the tab settings change:

```ts
interface TabPresentation {
  envId: string;
  envName: string;          // as in the tree
  envColor: string;         // --env
  envOnColor: string;       // text colour on a solid --env fill (contrast rule from environment-pane.md)
  badge: KindBadge;         // from kinds.ts, same letters and colours as the tree
  host: LabelSegments;      // the connection's { prefix, core, suffix } from labels.ts
  title: string;            // database / container / connection name, no counter
  showBadge: boolean;       // resolved from the spec and the collision rule
  disambiguator?: string;   // last-resort suffix, see Collisions
}
```

What's new, Problems and unconnected query tabs have no presentation and keep their current look in every style. A connection in no environment has the name `Ungrouped`, as in the tree, and the muted text colour.

### Titles

The visible title is the target label alone. The ` (n)` counter is dropped from the tab; it stays in the store and is used only as the last-resort disambiguator. An unconnected `Query 1` tab takes its target's label when it connects.

### Collisions

Two tabs collide when they share `envId` and `title`. These are added in order, each only to the tabs the ones before it leave alike, so two tabs on one server and a third on another read `orders · eu · 1`, `orders · eu · 2` and `orders · us`:

1. Engine badge, if the engines differ.
2. Host core (`host.core`), dim, after the title: `orders · eu`.
3. The counter: `orders · 2`.

Steps 2 and 3 apply in every style. Step 1 applies when the spec's `engineBadge` is `collision`; with `always` the badge is already shown and step 1 is skipped, with `never` it is skipped too.

## Style spec

```ts
interface TabStyleSpec {
  marker: "chip" | "edge" | "label";     // how the environment is shown on the tab
  engineBadge: "always" | "never" | "collision";
  hostLine: boolean;                     // second line with env name and host
  grouped: boolean;                      // tabs grouped into one segment per environment
}
```

Presets:

| Preset    | marker | engineBadge | hostLine | grouped |
| --------- | ------ | ----------- | -------- | ------- |
| `chip`    | chip   | collision   | false    | false   |
| `engine`  | edge   | always      | false    | false   |
| `twoLine` | label  | never       | true     | false   |
| `grouped` | label  | collision   | false    | true    |

`resolveTabStyle(settings): TabStyleSpec` is the only place that knows the presets. A future `custom` preset reads `tabs.custom` instead (see Future).

## Shared tab anatomy

Tab bar background `#15181e`, hairline `#1c2029` bottom border and between tabs. Horizontal scroll on overflow as now. Tab content order: spinner (when running), environment marker, badge, title, close. 8px gaps. Title 12.5px, `#a8afbd` inactive, white 600 active. Close button `x` in `#5f6878`, `#8a93a3` on the active tab. Max width 240px single-line, 280px two-line; the title ellipsises first, the marker never shrinks.

### Tooltip

Every style shows the same hover card on query tabs. It replaces the current `title` attribute.

- Opens after the pointer has rested on a tab for 500ms. Passing over tabs on the way somewhere else never opens it: the timer starts on `pointerenter` and is cancelled on `pointerleave`.
- Once a card is open, moving to another tab swaps the content at once. That warm state lasts 300ms after the pointer leaves the tab bar.
- Hidden on `pointerdown`, on horizontal scroll of the tab bar, on a tab drag and on Escape. Keyboard focus on a tab opens it after the same 500ms.
- Anchored below the tab, left-aligned, flipped or shifted to stay inside the window. Width 330px, background `#1a1e26`, 1px `#2a2f3a` border, radius 8px, padding 10px 12px, shadow `0 8px 24px rgba(0,0,0,.45)`.
- Content, one row each: env swatch (8px, radius 2px) with env name 12px 700 and `· engine name` 11px muted; the full endpoint in mono 12px with the host segments (dim, bright 700, dim); `database name` 11px muted with the value in text colour (the database the tab runs in, so it follows the toolbar's picker), and `container name` for Cosmos; `Read-only` in the warn colour when the environment is read-only.
- Built from the tab's `TabPresentation`; nothing is fetched on hover.
- Tabs with no connection keep a plain `title` attribute.

Engine badge: 16px square, 3px radius, letters 9px bold (8px for two letters), colours from `kinds.ts`.

## Styles

### A. Environment chip (`chip`)

- Height 36px. Top border 2px, transparent; env colour on the active tab.
- Chip before the title: env name uppercase, 10px weight 700, letter-spacing .05em, padding 2px 6px, radius 4px. Inactive: text a lightened env colour, background env at 16%, 1px border env at 45%. Active: solid env background, `envOnColor` text.
- Active tab background `#0f1115` and overlaps the bar's bottom border.

### B. Engine badge + colour (`engine`)

- Height 36px. 4px env-colour bar on the tab's left edge, no left padding before it.
- Background `linear-gradient(90deg, env 14%, transparent 70%)`; active `env 28%` to `env 6%`.
- Badge always shown. No env name on the tab; the tooltip carries it.

### C. Two-line (`twoLine`)

- Height 46px. Top border 2px, env colour at 55%; full env colour when active.
- Line 1: title 12.5px. Line 2: env name in the UI font 10.5px weight 700 in the lightened env colour, then ` · ` and `host.prefix + host.core` in mono 10.5px `#6a7384` (`#9aa3b5` active). The suffix is never shown.
- Spinner sits after the title on line 1.

### D. Grouped by environment (`grouped`, default)

- Height 38px. Tabs are drawn in segments, one per environment that has an open tab, 6px apart. Segment order follows `explorer.envOrder`, so it matches the tree; Ungrouped comes after the environments, and the tabs with no connection last, without a label. Within a segment, tabs keep their open order.
- Each segment starts with a label cell: env name uppercase 10px weight 700, padding 0 8px, lightened env text on env at 14%. The segment holding the active tab has a solid env label with `envOnColor` text. A 2px env-colour line runs under the whole segment.
- Tabs inside a segment have no marker. Active tab background env at 16%.
- Closing the active tab shows the one beside it in the strip, not in open order.
- A newly opened tab joins its environment's segment, creating the segment if needed. Tabs cannot be dragged between segments.

## Query toolbar

In every style the target in the query toolbar shows the env chip (solid, as on an active style A tab) followed by the endpoint in mono 12.5px with the host segments (dim prefix, bright 700 core, dim suffix) and ` / database` (then ` / container` for Cosmos), following the database picker. The connection's display name is its `title`. No chip for a connection in no environment. This replaces the current 3px `--band` shadow on `.target`. The read-only pill stays where it is.

## Settings dialog

`SettingsDialog.svelte` becomes a sectioned dialog: a 190px section list on the left (`role="tablist"`, vertical), the section's panel on the right, Cancel and Save in a footer. Width `min(1200px, 92vw)`. Save and Cancel behave as now; nothing applies until Save.

Sections:

- **General**: update check mode, Check now, changelog link, connections export and import.
- **Explorer**: `explorer.showKindBadge`, `explorer.groupByEngine`, `explorer.rowFont`.
- **Editor**: the editor settings that are in the dialog today, with Row limit and Cosmos sample size under a Results heading.
- **Tabs**: Tab style, below.

Active section item: background amber `#f2a33a` at 12%, 3px amber inset bar on the left, white 600 text. The last open section is remembered for the session. Arrow keys, Home and End move between sections, and the dialog opens with focus on the open one. Every section has the same height, and a small window scrolls the panel.

### Tabs section

Heading `Tab style` 16px 700, then one 12.5px muted line: `How query tabs show which environment and server they belong to. Applies to open tabs when you save.`

A `role="radiogroup"` grid, `repeat(2, minmax(0, 1fr))`, gap 16px; one column when the panel is under 900px wide. One card per preset, in the order A, B, C, D:

- Card: whole card is the `<label>`, background `#12151b`, 1px `#232833` border, radius 10px, padding 13px. Selected: amber border and a 3px amber ring at 18%.
- Preview box: 92px tall, radius 6px, hairline border, `aria-hidden`. The preview is the real tab bar and query toolbar rendered with fixed sample data (the Fabrikam set from the mockups) and the preset's spec, scaled to fit. It is inert, and loads when the section is first shown, so it stays out of the start-up JS. Not an image, so it can never drift from the real tabs.
- Below: radio (amber `accent-color`), name 13.5px 600, one 12px muted description:
  - Environment chip: `Coloured environment pill before the name. Compact and scannable.`
  - Engine badge + colour: `Environment colour edge and the tree's engine badge on every tab.`
  - Two-line: `Environment and host under the name. Most detail, widest tabs.`
  - Grouped by environment, `Default` tag: `One label per environment. Engine badge only when names collide.`
- Below the grid, one 12px muted line: `Hover a tab for its full environment, engine and host.`

## Settings

```
tabs.style   enum   chip | engine | twoLine | grouped   default grouped
```

Stored as the preset name. Unknown values (a newer build's preset) fall back to `grouped` without rewriting the stored value. The sidecar therefore checks only that the value looks like a preset name, not that it knows it.

## Phases

Each phase is its own PR with a change fragment in `changes/`.

1. Tab presentation: `QueryTarget` ids, `TabPresentation` derivation, titles without the counter, the collision rule, the tooltip, the toolbar target. Ships style D only, through `resolveTabStyle` with no setting yet. (#393)
2. Sectioned Settings dialog: General, Explorer, Editor, with today's settings moved across unchanged. No new settings. (#395)
3. Tabs section and styles A, B and C, with live previews and `tabs.style`. (#397)

## Future

- **Custom style.** A fifth card, `Custom`. Choosing it shows controls for the four spec fields, seeded from the preset that was selected. Stored as `tabs.style = custom` plus `tabs.custom: TabStyleSpec`. Needs no tab bar change if phases 1 and 3 keep the spec as the only input.

## Out of scope

Dragging tabs between environment segments, pinned tabs, tab colour overrides per tab, light theme.
