<script lang="ts">
  import QueryToolbar from "./QueryToolbar.svelte";
  import { QueryWorkspace, type QueryTab } from "./store.svelte";
  import { DEFAULT_TAB_STYLE, tabStyleName, type TabStyleName } from "./tab-presentation";
  import TabStrip from "./TabStrip.svelte";
  import type { QueryTarget } from "./types";

  /** Settings > Tabs (docs/plans/querytabs.md, "Tabs section"). value is tabs.style as stored, which may be a newer version's. */
  let { value = $bindable() }: { value: string } = $props();

  const STYLES: { id: TabStyleName; name: string; description: string }[] = [
    { id: "chip", name: "Environment chip", description: "Coloured environment pill before the name. Compact and scannable." },
    { id: "engine", name: "Engine badge + colour", description: "Environment colour edge and the tree's engine badge on every tab." },
    { id: "twoLine", name: "Two-line", description: "Environment and host under the name. Most detail, widest tabs." },
    { id: "grouped", name: "Grouped by environment", description: "One label per environment. Engine badge only when names collide." },
  ];

  /** The width the previews are laid out at; each is then scaled to its card. */
  const PREVIEW_WIDTH = 690;
  let widths = $state<Record<string, number>>({});

  const sample = (env: string, envColor: string, kind: string, core: string, label: string): QueryTarget => ({
    nodeId: `sample:${core}/${label}`,
    label,
    connection: `fabrikam-${core}`,
    envId: `sample:${env}`,
    envName: env,
    envColor,
    readOnly: env === "Prod",
    kind,
    host: { prefix: "fabrikam-", core, suffix: ".example.com" },
    language: "sql",
    capabilities: { databasePicker: false, unknownNameWarnings: false, ddlRefresh: false },
    scope: { connection: `sample:${core}`, database: label, label, connectionLabel: `fabrikam-${core}` },
  });

  /** A workspace of its own for each preview, with nothing behind it, so the real strip and toolbar draw it. */
  const previews = STYLES.map(({ id }) => {
    const workspace = new QueryWorkspace({ executeQuery: () => Promise.reject(new Error("preview")), cancelQuery: async () => false });
    workspace.tabStyle = id;
    workspace.setEnvOrder(["sample:Prod", "sample:UAT", "sample:Dev"]);
    const front = workspace.open(sample("Prod", "#e03131", "postgres", "prod", "orders"), "");
    workspace.open(sample("Prod", "#e03131", "sql", "prod-sql", "orders"), "");
    workspace.open(sample("UAT", "#f08c00", "postgres", "uat", "orders"), "");
    workspace.open(sample("Dev", "#2f9e44", "postgres", "dev", "billing"), "");
    for (const t of workspace.tabs) (t as QueryTab).catalogKey = "sample";
    workspace.catalogs.apply({ key: "sample", state: "current" });
    workspace.activeId = front.id;
    return { id, workspace, front };
  });
  const previewOf = (id: TabStyleName) => previews.find((p) => p.id === id)!;
</script>

<h3>Tab style</h3>
<p class="muted">How query tabs show which environment and server they belong to. Applies to open tabs when you save.</p>

<div class="styles" role="radiogroup" aria-label="Tab style">
  {#each STYLES as s (s.id)}
    {@const preview = previewOf(s.id)}
    <!-- for is needed: without it a click goes to the first control inside, which is one of the preview's buttons. -->
    <label for="s-tab-style-{s.id}" class:chosen={tabStyleName(value) === s.id}>
      <div class="preview" inert aria-hidden="true" bind:clientWidth={widths[s.id]}>
        <div class="scaled" style:width="{PREVIEW_WIDTH}px" style:transform="scale({Math.min(1, (widths[s.id] ?? PREVIEW_WIDTH) / PREVIEW_WIDTH)})">
          <TabStrip workspace={preview.workspace} />
          <QueryToolbar tab={preview.front} workspace={preview.workspace} elapsed={0} onRun={() => {}} />
        </div>
      </div>
      <span class="choice">
        <input type="radio" id="s-tab-style-{s.id}" name="tab-style" value={s.id} checked={tabStyleName(value) === s.id} onchange={() => (value = s.id)} />
        <span class="name">{s.name}{#if s.id === DEFAULT_TAB_STYLE}{" "}<span class="default">Default</span>{/if}</span>
      </span>
      <span class="muted description">{s.description}</span>
    </label>
  {/each}
</div>
<p class="muted">Hover a tab for its full environment, engine and host.</p>

<style>
  h3 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 700;
  }
  p {
    margin: 0;
    font-size: var(--fs-sm);
  }
  .styles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-7);
  }
  @container (max-width: 900px) {
    .styles {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  label {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-6);
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
  }
  label.chosen {
    border-color: var(--action-primary);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--action-primary) 18%, transparent);
  }
  .preview {
    height: 92px;
    margin-bottom: var(--space-3);
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-pane);
  }
  .scaled {
    transform-origin: 0 0;
  }
  .choice {
    display: flex;
    align-items: center;
    gap: var(--space-4);
  }
  input {
    margin: 0;
    accent-color: var(--action-primary);
  }
  .name {
    color: var(--text);
    font-weight: 600;
  }
  .default {
    margin-left: var(--space-2);
    padding: 0 var(--space-3);
    border: 1px solid var(--border);
    border-radius: 8px;
    color: var(--text-muted);
    font-size: var(--fs-2xs);
    font-weight: 400;
  }
  .description {
    font-size: var(--fs-sm);
  }
</style>
