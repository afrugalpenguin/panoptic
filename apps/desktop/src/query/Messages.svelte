<script lang="ts">
  import type { Snippet } from "svelte";
  import ContextMenu, { type MenuItem } from "../app/ContextMenu.svelte";
  import type { QueryMessage } from "./store.svelte";

  /** A query tab's Messages. Every row is plain text that can be selected and copied (#392). */
  let {
    messages,
    error,
    onReveal,
    empty,
  }: {
    messages: QueryMessage[];
    /** The run's error, shown when no message carries one. */
    error?: string;
    /** An error with a place was clicked: move the editor's cursor to it. */
    onReveal: (message: QueryMessage) => void;
    /** Shown when there is nothing to list. */
    empty?: Snippet;
  } = $props();

  let list: HTMLDivElement;
  let menu = $state.raw<{ x: number; y: number; items: MenuItem[] }>();

  /** The text selected in the list, if any. */
  function selected(): string {
    const s = getSelection();
    return s && !s.isCollapsed && s.containsNode(list, true) ? s.toString() : "";
  }

  // A row with a place is not a <button>: Chromium does not let text inside one be dragged over.
  function onRowClick(m: QueryMessage) {
    // The end of a drag over the text is also a click.
    if (!selected()) onReveal(m);
  }
  function onRowKey(e: KeyboardEvent, m: QueryMessage) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    onReveal(m);
  }

  function openMenu(e: MouseEvent, message: string) {
    e.preventDefault();
    const text = selected() || message;
    menu = { x: e.clientX, y: e.clientY, items: [{ label: "Copy", run: () => void navigator.clipboard.writeText(text).catch(() => {}) }] };
  }
</script>

{#snippet content(m: QueryMessage)}<span class="muted time">{(m.elapsedMs / 1000).toFixed(2)} s</span>{m.text}{/snippet}

<div class="messages" bind:this={list}>
  {#each messages as m (m.id)}
    {#if m.at}
      <div
        class="message error place"
        role="button"
        tabindex="0"
        title="Show in the editor"
        onclick={() => onRowClick(m)}
        onkeydown={(e) => onRowKey(e, m)}
        oncontextmenu={(e) => openMenu(e, m.text)}
      >{@render content(m)}</div>
    {:else}
      <div class="message" class:error={m.kind === "error"} role="presentation" oncontextmenu={(e) => openMenu(e, m.text)}>{@render content(m)}</div>
    {/if}
  {/each}
  {#if error && !messages.some((m) => m.kind === "error")}
    <div class="message error" role="presentation" oncontextmenu={(e) => openMenu(e, error)}>{error}</div>
  {/if}
  {#if !messages.length && !error}{@render empty?.()}{/if}
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => (menu = undefined)} />
{/if}

<style>
  .messages {
    height: 100%;
    overflow: auto;
    padding: 8px 12px;
    font: var(--fs-sm)/1.6 var(--font-mono);
    user-select: text;
  }
  /* Postgres errors carry DETAIL and HINT lines: kept, and hung under the text rather than the time. */
  .message {
    white-space: pre-wrap;
    padding-left: 64px;
    text-indent: -64px;
  }
  /* Left out of a selection, so what is copied is the message. */
  .time {
    display: inline-block;
    width: 64px;
    text-indent: 0;
    user-select: none;
  }
  .error {
    color: var(--bad);
  }
  /* Moves the editor's cursor to its error: still reads as a line of text. */
  .place {
    cursor: pointer;
  }
  .place:hover {
    background: var(--bg-hover);
  }
  .place:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
</style>
