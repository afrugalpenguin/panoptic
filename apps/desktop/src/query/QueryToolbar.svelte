<script lang="ts">
  import ContextMenu, { type MenuItem } from "../app/ContextMenu.svelte";
  import SegmentedLabel from "../app/rows/SegmentedLabel.svelte";
  import type { QueryTab, QueryWorkspace } from "./store.svelte";

  /** The bar over a query tab's editor: Run, what the tab runs against, IntelliSense and the last run. Also drawn by Settings > Tabs. */
  let { tab, workspace, elapsed, onRun }: { tab: QueryTab; workspace: QueryWorkspace; /** Seconds, while a run is going. */ elapsed: number; onRun: () => void } = $props();

  const status = $derived(workspace.intellisenseStatus(tab));
  /** The picker lists the connection's databases, plus the tab's own if the list has not loaded or lacks it. */
  const database = $derived(workspace.databaseOf(tab));
  const look = $derived(workspace.presentations.get(tab.id));
  const databaseOptions = $derived(database && !tab.databases.includes(database) ? [database, ...tab.databases] : tab.databases);
  /**
   * A tab opened on a connection (not a database) runs in the connection's default database until one is picked. The
   * picker says so with its own entry; without it the select would show its first option, which the tab is not using.
   */
  const offersDefault = $derived(workspace.nodeDatabaseOf(tab) === undefined);
  /** Right-click on an error whose detail is only a tooltip, which cannot be selected: Copy (#392). */
  let menu = $state.raw<{ x: number; y: number; items: MenuItem[] }>();
  function errorMenu(e: MouseEvent, text: string | undefined) {
    if (!text) return;
    e.preventDefault();
    menu = { x: e.clientX, y: e.clientY, items: [{ label: "Copy", run: () => void navigator.clipboard.writeText(text).catch(() => {}) }] };
  }
</script>

<div class="toolbar">
  {#if tab.running}
    <button class="cancel" onclick={() => workspace.cancel(tab)}>Cancel</button>
    <span class="running" role="status">Running... {elapsed.toFixed(1)} s</span>
  {:else}
    <button
      class="primary"
      disabled={!tab.target}
      onclick={onRun}
      title={tab.target ? "Run (F5 or Ctrl+Enter); runs the selection if there is one" : "Choose a connection first"}>Run</button
    >
  {/if}
  {#if tab.target && look}<span class="target">
    {#if look.envId !== undefined}<span class="env-chip" style:--env={look.envColor} style:--on-env={look.envOnColor}>{look.envName}</span>{/if}
    <span class="endpoint" title={tab.target.connection}
      ><SegmentedLabel label={look.host} />{#each [database, tab.target.scope.container].filter(Boolean) as part}<span class="part">{` / ${part}`}</span>{/each}</span
    >
    {#if tab.target.readOnly}<span
        class="ro"
        title="SQL runs in a transaction that is rolled back at the end. A COMMIT in the script ends it early (the remaining batches are then skipped), and side effects outside the database transaction (xp_cmdshell, sp_send_dbmail, linked servers) are not rolled back. A read-only login is the real protection."
        >read-only</span
      >{/if}
  </span>{/if}
  {#if databaseOptions.length > 0}
    <select
      class="database"
      aria-label="Database"
      title="Database this tab runs against"
      value={database ?? ""}
      onchange={(e) => workspace.setDatabase(tab, e.currentTarget.value)}
    >
      {#if offersDefault}<option value="">(connection default)</option>{/if}
      {#each databaseOptions as name (name)}<option value={name}>{name}</option>{/each}
    </select>
  {/if}
  {#if tab.databasesError}
    {@const detail = `Could not list databases: ${tab.databasesError}`}
    <span class="databases-error" role="presentation" title={detail} oncontextmenu={(e) => errorMenu(e, detail)}>Databases unavailable</span>
  {/if}
  <button class="link muted" title={status.title ?? "Rebuild completions for this database"} onclick={() => workspace.refreshCatalog(tab)} oncontextmenu={(e) => errorMenu(e, status.title)}
    >{status.text}</button
  >
  <span style:flex="1"></span>
  {#if tab.summary && !tab.running}
    <span class="muted">
      {tab.summary.cancelled ? "Cancelled" : tab.summary.error ? "Failed" : "Done"} in {(tab.summary.elapsedMs / 1000).toFixed(2)} s
      {#if tab.summary.requestCharge != null}, {tab.summary.requestCharge.toFixed(2)} RU{/if}
      {#if tab.summary.rolledBack}, rolled back{/if}
    </span>
    {#if tab.summary.committed}<span class="committed" title="A COMMIT or ROLLBACK in the script ended the read-only transaction. See Messages."
        >Read-only guard bypassed: changes may be committed</span
      >{/if}
  {/if}
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => (menu = undefined)} />
{/if}

<style>
  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    font-size: var(--fs-sm);
    /* Always one line, so the editor does not move when a run ends; the endpoint gives way first. */
    white-space: nowrap;
    overflow: hidden;
  }
  .toolbar > :global(:not(.target)) {
    flex-shrink: 0;
  }
  .toolbar button {
    padding: 2px 14px;
  }
  .cancel {
    color: var(--bad);
  }
  .committed {
    color: var(--bad);
    font-weight: 600;
  }
  .database {
    max-width: 220px;
    padding: 1px 4px;
    font-size: var(--fs-sm);
  }
  .databases-error {
    color: var(--warn);
    font-size: var(--fs-sm);
    cursor: help;
  }
  .toolbar .link {
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .toolbar .link:hover {
    text-decoration: underline;
  }
  .target {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    min-width: 0;
  }
  .env-chip {
    flex: none;
    padding: 2px var(--space-3);
    border-radius: 4px;
    color: var(--on-env);
    background: var(--env);
    font: 700 var(--fs-2xs)/1.2 var(--font-ui);
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
  .endpoint {
    display: flex;
    min-width: 0;
    font-family: var(--font-mono);
    white-space: pre;
  }
  /* The endpoint gives way first. */
  .part {
    flex: none;
  }
  .ro {
    flex: none;
    padding: 0 6px;
    font-size: var(--fs-2xs);
    color: var(--warn);
    border: 1px solid color-mix(in srgb, var(--warn) 40%, transparent);
    border-radius: 8px;
  }
  .running {
    color: var(--accent);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
</style>
