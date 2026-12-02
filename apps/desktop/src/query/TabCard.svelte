<script lang="ts">
  import { onMount } from "svelte";
  import SegmentedLabel from "../app/rows/SegmentedLabel.svelte";
  import type { TabPresentation } from "./tab-presentation";

  /** A query tab's details on hover (docs/plans/querytabs.md, "Tooltip"). Everything is already known; nothing is fetched. */
  let {
    id,
    anchor,
    look,
    database,
    container,
    readOnly,
  }: { id: string; anchor: DOMRect; look: TabPresentation; database?: string; container?: string; readOnly: boolean } = $props();

  const GAP = 4;
  const EDGE = 8;
  let el: HTMLDivElement;
  let size = $state({ width: 0, height: 0 });
  onMount(() => {
    size = { width: el.offsetWidth, height: el.offsetHeight };
  });

  // Below the tab, shifted left to stay in the window, or above it where there is no room below.
  const left = $derived(Math.max(EDGE, Math.min(anchor.left, window.innerWidth - size.width - EDGE)));
  const below = $derived(anchor.bottom + GAP);
  const above = $derived(anchor.top - GAP - size.height);
  const top = $derived(below + size.height + EDGE > window.innerHeight && above >= EDGE ? above : below);
</script>

<div {id} class="card" role="tooltip" bind:this={el} style:left="{left}px" style:top="{top}px" style:--env={look.envColor}>
  <div class="env"><span class="swatch"></span><b>{look.envName}</b> <span class="muted">· {look.badge.name}</span></div>
  <div class="endpoint"><SegmentedLabel label={look.host} /></div>
  {#if database}<div class="muted">database <span class="value">{database}</span></div>{/if}
  {#if container}<div class="muted">container <span class="value">{container}</span></div>{/if}
  {#if readOnly}<div class="read-only">Read-only</div>{/if}
</div>

<style>
  .card {
    position: fixed;
    z-index: 100;
    display: grid;
    gap: var(--space-2);
    width: 330px;
    max-width: calc(100vw - 16px);
    padding: var(--space-5) var(--space-6);
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-pane);
    box-shadow: var(--shadow-popover);
    font-size: var(--fs-xs);
    pointer-events: none;
  }
  .env {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .env b {
    font-size: var(--fs-sm);
  }
  .swatch {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: var(--env);
  }
  /* The full endpoint: a long one wraps rather than being cut. */
  .endpoint {
    font: var(--fs-sm)/1.4 var(--font-mono);
    overflow-wrap: anywhere;
  }
  .endpoint :global(.segmented) {
    white-space: normal;
  }
  .value {
    color: var(--text);
  }
  .read-only {
    color: var(--warn);
  }
</style>
