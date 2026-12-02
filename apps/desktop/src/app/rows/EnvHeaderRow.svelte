<script lang="ts">
  import Spinner from "../Spinner.svelte";
  import type { Row } from "../tree-model";
  import ReadOnlyPill from "./ReadOnlyPill.svelte";
  import WarningIcon from "./WarningIcon.svelte";

  let { row }: { row: Extract<Row, { type: "node" }> } = $props();
</script>

<span class="chevron" class:open={row.expanded} class:none={!row.node.hasChildren}></span>
<span class="name">{row.node.label}</span>
{#if row.readOnly}<ReadOnlyPill />{/if}
{#if row.error}<WarningIcon small title="Failed to load. Expand to see why." />{/if}
{#if row.loading}<Spinner label="Loading" />{/if}
<span class="count">{row.count ?? ""}</span>

<style>
  .name {
    color: var(--tree-bright);
    font: 700 var(--fs-md)/1.4 var(--font-ui);
    overflow: hidden;
    white-space: nowrap;
  }
  .count {
    margin-left: auto;
    color: var(--text-muted);
    font: var(--fs-xs)/1 var(--font-ui);
  }
</style>
