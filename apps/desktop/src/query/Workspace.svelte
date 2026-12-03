<script lang="ts">
  import ProblemsView from "./ProblemsView.svelte";
  import QueryView from "./QueryView.svelte";
  import TabStrip from "./TabStrip.svelte";
  import WhatsNewView from "./WhatsNewView.svelte";
  import type { SeekHost, SeekIndex } from "../app/seek";
  import type { QueryTab, QueryWorkspace } from "./store.svelte";

  let {
    workspace,
    onLinkError,
    seekIndex,
    onConnect,
  }: {
    workspace: QueryWorkspace;
    /** For an unconnected tab's connection picker. */
    seekIndex: SeekIndex;
    onConnect: (tab: QueryTab, host: SeekHost) => void;
    /** A What's new link failed to open; the message goes to the status bar. */
    onLinkError: (message: string) => void;
  } = $props();
</script>

<div class="workspace" class:strip={!workspace.active}>
  <TabStrip {workspace} />
  {#each workspace.tabs as tab (tab.id)}
    <!-- Every tab stays mounted so its editor keeps its undo history and cursor; only the active one shows. -->
    <div class="body" hidden={tab.id !== workspace.activeId}>
      {#if tab.kind === "query"}
        <!-- A restored tab gets its editor when it is first shown (#403). -->
        {#if !tab.asleep}<QueryView {tab} {workspace} {seekIndex} {onConnect} />{/if}
      {:else if tab.kind === "problems"}
        <ProblemsView {tab} />
      {:else}
        <WhatsNewView {tab} {onLinkError} />
      {/if}
    </div>
  {/each}
</div>

<style>
  .workspace {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  /* No tab in front: only the strip shows, over what App puts below it. */
  .workspace.strip {
    flex: none;
    height: auto;
  }
  .body {
    flex: 1;
    min-height: 0;
  }
  .body[hidden] {
    display: none;
  }
</style>
