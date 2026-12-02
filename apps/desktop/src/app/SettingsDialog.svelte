<script lang="ts" module>
  const SECTIONS = [
    { id: "general", label: "General" },
    { id: "explorer", label: "Explorer" },
    { id: "editor", label: "Editor" },
    { id: "tabs", label: "Tabs" },
  ] as const;
  type Section = (typeof SECTIONS)[number]["id"];
  /** The section last open, until the app closes. */
  let lastSection: Section = "general";
</script>

<script lang="ts">
  import type { UpdateCheckMode } from "../update-schedule";
  import type { UpdateState } from "../updates";
  import type { AppSettings, EditorSettings } from "./api";
  import { DEFAULT_TEXT_SIZE, TEXT_SIZES } from "../text-size";
  import Dialog from "./Dialog.svelte";

  let {
    settings,
    update,
    onSave,
    onCheckNow,
    onRestartToUpdate,
    hasChangelog,
    onWhatsNew,
    onExportConnections,
    onImportConnections,
    onClose,
  }: {
    settings: AppSettings;
    update: UpdateState | undefined;
    onSave: (settings: AppSettings) => Promise<void>;
    onCheckNow: () => void;
    /** Restart now into a downloaded update; otherwise it installs when Panoptic closes. */
    onRestartToUpdate: () => void;
    /** False when this build carries no release notes; the What's new button is then disabled. */
    hasChangelog: boolean;
    /** Opens the What's new tab with the full history. */
    onWhatsNew: () => void;
    /** Writes a connections backup (#28); resolves to a line saying what was written, or undefined if cancelled. */
    onExportConnections: () => Promise<string | undefined>;
    /** Picks a backup file and opens its import preview; rejects with why when the file cannot be read. */
    onImportConnections: () => Promise<void>;
    onClose: () => void;
  } = $props();

  let section = $state<Section>(lastSection);
  function show(id: Section) {
    section = lastSection = id;
  }
  /** The section list's keys, as in any vertical tab list: the arrows wrap, and focus opens. */
  function onSectionKey(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    const at = SECTIONS.findIndex((s) => s.id === section);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + SECTIONS.length, Home: 0, End: SECTIONS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = SECTIONS[to % SECTIONS.length].id;
    show(next);
    e.currentTarget.querySelector<HTMLElement>(`#s-tab-${next}`)?.focus();
  }

  let backupStatus = $state("");
  async function exportConnections() {
    try {
      backupStatus = (await onExportConnections()) ?? backupStatus;
    } catch (e) {
      backupStatus = `Export failed: ${e instanceof Error ? e.message : e}`;
    }
  }
  async function importConnections() {
    try {
      await onImportConnections();
    } catch (e) {
      backupStatus = `Could not read the backup: ${e instanceof Error ? e.message : e}`;
    }
  }

  const MODES: { value: UpdateCheckMode; label: string }[] = [
    { value: "startup", label: "On startup" },
    { value: "hourly", label: "Hourly" },
    { value: "never", label: "Never" },
  ];

  // svelte-ignore state_referenced_locally
  let updateCheck = $state<UpdateCheckMode>(settings.updateCheck);
  // svelte-ignore state_referenced_locally
  let showKindBadge = $state(settings.explorer.showKindBadge);
  // svelte-ignore state_referenced_locally
  let groupByEngine = $state(settings.explorer.groupByEngine);
  // svelte-ignore state_referenced_locally
  let rowFont = $state(settings.explorer.rowFont);
  // svelte-ignore state_referenced_locally
  let editor = $state<Omit<EditorSettings, "keywordCase"> & { keywordCase: NonNullable<EditorSettings["keywordCase"]> | "default" }>({
    ...settings.editor,
    keywordCase: settings.editor.keywordCase ?? "default",
  });
  // svelte-ignore state_referenced_locally
  let tabStyle = $state(settings.tabs.style);
  // svelte-ignore state_referenced_locally
  let textSize = $state(settings.appearance.textSize);
  // svelte-ignore state_referenced_locally
  let restoreTabs = $state(settings.tabs.restore);
  /** Set once Tabs is first shown: its previews draw the real query tabs, which are not in the start-up JS (#381). */
  let tabStyles = $state<Promise<typeof import("../query/TabStyles.svelte")>>();
  $effect(() => {
    if (section === "tabs") tabStyles ??= import("../query/TabStyles.svelte");
  });
  let saving = $state(false);

  let error = $state("");

  /** The update row's status: the main text, a muted tail, and whether it gets the check mark. */
  const status = $derived.by((): { text: string; tail?: string; ok?: boolean } => {
    switch (update?.kind) {
      case "checking":
        return { text: "Checking..." };
      case "upToDate": {
        const at = new Date(update.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        return { text: `v${update.current}, up to date`, tail: `· checked ${at}`, ok: true };
      }
      case "available":
        return { text: `v${update.next} is available on GitHub Releases` };
      case "downloading":
        return { text: `Downloading v${update.next}...` };
      case "ready":
        return { text: `v${update.next} installs on close` };
      case "error":
        return { text: `Check failed: ${update.message}` };
      case "installFailed":
        return { text: `Update failed: ${update.message}` };
      default:
        return { text: update ? `v${update.current}, not checked yet this session` : "" };
    }
  });

  async function save() {
    saving = true;
    error = "";
    try {
      const keywordCase = editor.keywordCase === "default" ? null : editor.keywordCase;
      await onSave({ ...settings, updateCheck, explorer: { ...settings.explorer, showKindBadge, groupByEngine, rowFont }, editor: { ...editor, keywordCase }, tabs: { ...settings.tabs, style: tabStyle, restore: restoreTabs }, appearance: { ...settings.appearance, textSize } });
      onClose();
    } catch (e) {
      error = String(e instanceof Error ? e.message : e);
    } finally {
      saving = false;
    }
  }
</script>

<Dialog title="Settings" sectioned {onClose}>
  <div class="settings">
    <div class="sections" role="tablist" tabindex="-1" aria-label="Settings sections" aria-orientation="vertical" onkeydown={onSectionKey}>
      {#each SECTIONS as s (s.id)}
        <button
          type="button"
          class="ghost"
          role="tab"
          id="s-tab-{s.id}"
          aria-controls="s-panel-{s.id}"
          aria-selected={section === s.id}
          tabindex={section === s.id ? 0 : -1}
          data-autofocus={section === s.id ? "" : undefined}
          onclick={() => show(s.id)}>{s.label}</button
        >
      {/each}
    </div>

    <!-- Every panel stays mounted, so what was changed in one is kept while another shows. -->
    <div class="panel" role="tabpanel" id="s-panel-general" aria-labelledby="s-tab-general" hidden={section !== "general"}>
      <section>
        <h3>General</h3>
        <div class="row updates">
          <span class="label">Updates</span>
          <div class="control line">
            <span class="status selectable" title={[status.text, status.tail].filter(Boolean).join(" ")}>
              {#if status.ok}<svg class="ok" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>{/if}{status.text}{#if status.tail}<span class="muted">{" " + status.tail}</span>{/if}
            </span>
            <span class="links">
              <!-- Before Check now, which stays where it was: a second click on it must not restart the app (#402). -->
              {#if update?.kind === "ready"}
                <button type="button" class="link" onclick={onRestartToUpdate}>Restart now</button>
                <span class="muted" aria-hidden="true">·</span>
              {/if}
              <button
                type="button"
                class="link"
                disabled={update?.kind === "checking" || update?.kind === "downloading" || update?.kind === "ready"}
                onclick={onCheckNow}>Check now</button>
              <span class="muted" aria-hidden="true">·</span>
              <button
                type="button"
                class="link"
                disabled={!hasChangelog}
                title={hasChangelog ? "Release notes for every version" : "This build has no release notes"}
                onclick={onWhatsNew}>What's new</button
              >
            </span>
          </div>
        </div>
        <div class="row">
          <label class="label" for="s-updates">Check for updates</label>
          <div class="control">
            <select id="s-updates" bind:value={updateCheck}>
              {#each MODES as m}<option value={m.value}>{m.label}</option>{/each}
            </select>
          </div>
        </div>
        <div class="row connections">
          <span class="label">Connections</span>
          <div class="control">
            <span class="links">
              <button type="button" class="link" onclick={exportConnections}>Export to a file</button>
              <span class="muted" aria-hidden="true">·</span>
              <button type="button" class="link" onclick={importConnections}>Import from a backup</button>
            </span>
          </div>
          <p class="help muted selectable">{backupStatus || "Environments and connections only. Passwords and keys are never included."}</p>
        </div>
      </section>

      <section>
        <h3>Appearance</h3>
        <div class="row">
          <label class="label" for="s-text-size">Text size</label>
          <div class="control">
            <select id="s-text-size" bind:value={textSize}>
              {#each TEXT_SIZES as size}<option value={size}>{size} px{size === DEFAULT_TEXT_SIZE ? " (default)" : ""}</option>{/each}
            </select>
          </div>
          <p class="help muted">Everything grows with the text, the SQL editor and results included.</p>
        </div>
      </section>
    </div>

    <div class="panel" role="tabpanel" id="s-panel-explorer" aria-labelledby="s-tab-explorer" hidden={section !== "explorer"}>
      <section>
        <h3>Explorer</h3>
        <div class="row">
          <label class="label" for="s-badges">Engine badges</label>
          <div class="control">
            <label class="check"><input id="s-badges" type="checkbox" bind:checked={showKindBadge} /> Show S, C, Sy badges on connections</label>
          </div>
        </div>
        <div class="row">
          <label class="label" for="s-group-engine">Group by engine</label>
          <div class="control">
            <label class="check"><input id="s-group-engine" type="checkbox" bind:checked={groupByEngine} /> Keep each engine's connections together</label>
          </div>
        </div>
        <div class="row">
          <label class="label" for="s-font">Row font</label>
          <div class="control">
            <select id="s-font" bind:value={rowFont}>
              <option value="mono">Monospace</option>
              <option value="ui">UI font</option>
            </select>
          </div>
        </div>
      </section>
    </div>

    <div class="panel" role="tabpanel" id="s-panel-editor" aria-labelledby="s-tab-editor" hidden={section !== "editor"}>
      <section>
        <h3>Editor</h3>
        <div class="row">
          <label class="label" for="s-intellisense">IntelliSense</label>
          <div class="control">
            <label class="check"
              ><input id="s-intellisense" type="checkbox" bind:checked={editor.intellisense} /> Complete names and show details on hover</label
            >
          </div>
        </div>
        <div class="row">
          <label class="label" for="s-ddl">Refresh after DDL</label>
          <div class="control">
            <label class="check"
              ><input id="s-ddl" type="checkbox" bind:checked={editor.autoRefreshOnDdl} disabled={!editor.intellisense} /> Refresh IntelliSense after CREATE,
              ALTER or DROP</label
            >
          </div>
        </div>
        <div class="row">
          <label class="label" for="s-unknown">Unknown names</label>
          <div class="control">
            <label class="check"
              ><input id="s-unknown" type="checkbox" bind:checked={editor.warnUnknownNames} disabled={!editor.intellisense} /> Warn before running</label
            >
          </div>
        </div>
        <div class="row">
          <label class="label" for="s-case">Keyword case</label>
          <div class="control">
            <select id="s-case" bind:value={editor.keywordCase} disabled={!editor.intellisense}>
              <option value="default">Default (lower for SQL, upper for Cosmos)</option>
              <option value="lower">lower</option>
              <option value="upper">UPPER</option>
              <option value="preserve">As listed</option>
            </select>
          </div>
        </div>
      </section>

      <section>
        <h3>Results</h3>
        <div class="row">
          <label class="label" for="s-max-rows">Row limit</label>
          <div class="control">
            <input id="s-max-rows" type="number" min="1000" max="1000000" step="1000" bind:value={editor.maxRows} />
          </div>
          <p class="help muted">Rows kept per result set; the script still runs to the end. A single SELECT past this can be saved in full with Save all rows.</p>
        </div>
        <div class="row">
          <label class="label" for="s-sample">Cosmos sample size</label>
          <div class="control">
            <input id="s-sample" type="number" min="10" max="500" step="10" bind:value={editor.catalogSampleDocs} disabled={!editor.intellisense} />
          </div>
          <p class="help muted">Documents read from each container to learn its property paths.</p>
        </div>
      </section>
    </div>

    <div class="panel" role="tabpanel" id="s-panel-tabs" aria-labelledby="s-tab-tabs" hidden={section !== "tabs"}>
      <div class="row">
        <label class="label" for="s-restore-tabs">Reopen tabs</label>
        <div class="control">
          <label class="check"><input id="s-restore-tabs" type="checkbox" bind:checked={restoreTabs} /> Bring query tabs back when Panoptic starts</label>
        </div>
        <p class="help muted">
          Their SQL is kept on this computer, encrypted for your Windows account. Queries are not run again. Turning this off deletes what was kept.
        </p>
      </div>
      {#await tabStyles then loaded}
        {#if loaded}<loaded.default bind:value={tabStyle} />{/if}
      {:catch e}
        <p class="help selectable">The tab styles could not be loaded: {e instanceof Error ? e.message : e}</p>
      {/await}
    </div>
  </div>

  {#snippet footer()}
    <span class="error selectable" role="alert">{error}</span>
    <button type="button" onclick={onClose}>Cancel</button>
    <button type="button" class="primary" disabled={saving} onclick={save}>Save</button>
  {/snippet}
</Dialog>

<style>
  /* A fixed height, so the dialog keeps its size from one section to the next; a small window scrolls the panel. */
  .settings {
    display: grid;
    grid-template-columns: 190px minmax(0, 1fr);
    height: min(560px, calc(100vh - 180px));
  }
  .sections {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-5) 0;
    border-right: 1px solid var(--border);
    overflow-y: auto;
  }
  .sections button {
    flex: none;
    padding: var(--space-3) 18px;
    border-radius: 0;
    color: var(--text-muted);
    text-align: left;
  }
  .sections button[aria-selected="true"] {
    color: var(--text);
    font-weight: 600;
    background: color-mix(in srgb, var(--action-primary) 12%, transparent);
    box-shadow: inset 3px 0 0 var(--action-primary);
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    padding: var(--space-7) var(--space-8);
    overflow-y: auto;
    container-type: inline-size;
  }
  .panel[hidden] {
    display: none;
  }
  /* One grid for every row (#360): a fixed label column, then the control. Helper text sits under its control. */
  section {
    max-width: 720px;
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }
  section + section {
    padding-top: var(--space-6);
    border-top: 1px solid var(--border);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text-muted);
  }
  .row {
    display: grid;
    grid-template-columns: 150px minmax(0, 1fr);
    align-items: center;
    column-gap: var(--space-6);
    row-gap: var(--space-1);
  }
  .label {
    color: var(--text-muted);
  }
  .control {
    min-width: 0;
  }
  .control select,
  .control input:not([type="checkbox"]) {
    width: 240px;
    text-overflow: ellipsis;
  }
  .help {
    grid-column: 2;
    margin: 0;
    font-size: var(--fs-sm);
  }
  .line {
    display: flex;
    align-items: baseline;
    gap: var(--space-6);
  }
  .status {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .ok {
    width: 12px;
    height: 12px;
    margin-right: var(--space-2);
    vertical-align: -1px;
    fill: none;
    stroke: var(--ok);
    stroke-width: 2;
  }
  .links {
    display: inline-flex;
    flex: none;
    align-items: baseline;
    gap: var(--space-3);
    white-space: nowrap;
  }
  .error {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--bad);
  }
  .check {
    display: flex;
    gap: var(--space-3);
    align-items: center;
    color: var(--text) !important;
  }
  .check input {
    margin: 0;
  }
</style>
