<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import KindBadge from "../app/rows/KindBadge.svelte";
  import Spinner from "../app/Spinner.svelte";
  import logo from "../../src-tauri/icons/icon.svg";
  import type { QueryWorkspace } from "./store.svelte";
  import TabCard from "./TabCard.svelte";

  /** The workspace's tabs, in one labelled segment per environment (docs/plans/querytabs.md). */
  let { workspace }: { workspace: QueryWorkspace } = $props();

  /** The pointer (or keyboard focus) rests this long on a tab before its card opens. */
  const REST_MS = 500;
  /** After a card closes because the pointer left, another tab's opens at once for this long. */
  const WARM_MS = 300;
  const CARD_ID = "query-tab-card";

  let strip = $state<HTMLDivElement>();
  const byId = $derived(new Map(workspace.tabs.map((t) => [t.id, t])));
  const activeSegment = $derived(workspace.segments.find((s) => workspace.activeId !== undefined && s.tabIds.includes(workspace.activeId))?.key);

  let card = $state.raw<{ id: string; anchor: DOMRect }>();
  const cardTab = $derived(card && byId.get(card.id));
  const cardLook = $derived(card && workspace.presentations.get(card.id));
  let opening: ReturnType<typeof setTimeout> | undefined;
  let cooling: ReturnType<typeof setTimeout> | undefined;
  let warm = false;

  function open(id: string, el: HTMLElement) {
    if (workspace.presentations.has(id) && el.isConnected) card = { id, anchor: el.getBoundingClientRect() };
  }

  function rest(id: string, el: HTMLElement) {
    clearTimeout(opening);
    if (warm) open(id, el);
    else opening = setTimeout(() => open(id, el), REST_MS);
  }

  function leave() {
    clearTimeout(opening);
    if (!card) return;
    card = undefined;
    warm = true;
    clearTimeout(cooling);
    cooling = setTimeout(() => (warm = false), WARM_MS);
  }

  /** A press, Escape or lost focus: the card goes, and stays away until the pointer or focus comes back. */
  function dismiss() {
    clearTimeout(opening);
    card = undefined;
    warm = false;
  }

  onDestroy(() => {
    clearTimeout(opening);
    clearTimeout(cooling);
  });

  /** Closing the focused tab's x removes the button: focus moves to the tab now shown, not to the page (#216). */
  async function close(id: string) {
    workspace.close(id);
    await tick();
    if (!document.activeElement || document.activeElement === document.body) strip?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && dismiss()} />

<div class="tabs" role="tablist" bind:this={strip} onscroll={() => (card = undefined)}>
  {#each workspace.segments as segment (segment.key)}
    <div
      class="segment"
      class:env={segment.envName !== undefined}
      class:front={segment.key === activeSegment}
      role="presentation"
      style:--env={segment.envColor}
      style:--on-env={segment.envOnColor}
    >
      {#if segment.envName !== undefined}<span class="env-label" aria-hidden="true">{segment.envName}</span>{/if}
      {#each segment.tabIds as id (id)}
        {@const tab = byId.get(id)}
        {@const look = workspace.presentations.get(id)}
        {#if tab}
          {@const title = look?.title ?? tab.title}
          {@const name = [title, look?.disambiguator, look?.envName].filter(Boolean).join(", ")}
          <div
            class="tab"
            class:on={id === workspace.activeId}
            role="tab"
            tabindex="0"
            aria-selected={id === workspace.activeId}
            aria-label={name}
            aria-describedby={card?.id === id ? CARD_ID : undefined}
            title={look ? undefined : title}
            onclick={() => (workspace.activeId = id)}
            onkeydown={(e) => e.key === "Enter" && (workspace.activeId = id)}
            onauxclick={(e) => e.button === 1 && close(id)}
            onpointerenter={(e) => rest(id, e.currentTarget)}
            onpointerleave={leave}
            onpointerdown={dismiss}
            onfocus={(e) => document.documentElement.dataset.input !== "pointer" && e.currentTarget.matches(":focus-visible") && rest(id, e.currentTarget)}
            onblur={dismiss}
          >
            {#if tab.kind === "query" && tab.running}<Spinner size={9} />{/if}
            {#if tab.kind === "whats-new"}<img class="icon" src={logo} alt="" />{/if}
            {#if look?.showBadge}<KindBadge badge={look.badge} size={16} />{/if}
            <span class="title">{title}</span>
            {#if look?.disambiguator}<span class="extra">· {look.disambiguator}</span>{/if}
            <button class="close ghost" aria-label="Close {name}" onclick={(e) => (e.stopPropagation(), close(id))}>x</button>
          </div>
        {/if}
      {/each}
    </div>
  {/each}
</div>

{#if card && cardLook && cardTab?.kind === "query" && cardTab.target}
  <TabCard
    id={CARD_ID}
    anchor={card.anchor}
    look={cardLook}
    database={workspace.databaseOf(cardTab)}
    container={cardTab.target.scope.container ?? undefined}
    readOnly={cardTab.target.readOnly}
  />
{/if}

<style>
  .tabs {
    display: flex;
    flex: none;
    gap: var(--space-3);
    overflow-x: auto;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }
  .segment {
    display: flex;
    flex: none;
    height: 38px;
  }
  .segment.env {
    border-bottom: 2px solid var(--env);
  }
  .env-label {
    display: flex;
    align-items: center;
    padding: 0 var(--space-4);
    /* Half text colour: the bare environment colour is below AA on its own tint in either theme (#239). */
    color: color-mix(in srgb, var(--env) 50%, var(--text));
    background: color-mix(in srgb, var(--env) 14%, transparent);
    font: 700 var(--fs-2xs)/1 var(--font-ui);
    letter-spacing: 0.05em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .front .env-label {
    color: var(--on-env);
    background: var(--env);
  }
  .tab {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    max-width: 240px;
    padding: 0 var(--space-3) 0 var(--space-6);
    border-right: 1px solid var(--border);
    color: var(--text-muted);
    font-size: var(--fs-sm);
    cursor: default;
    white-space: nowrap;
  }
  .tab:hover {
    background: var(--bg-hover);
    color: var(--text);
  }
  .tab.on {
    background: var(--bg-pane);
    color: var(--text);
    font-weight: 600;
    box-shadow: inset 0 -2px 0 var(--accent);
  }
  .env .tab.on {
    background: color-mix(in srgb, var(--env) 16%, var(--bg));
    box-shadow: none;
  }
  .icon {
    width: 14px;
    height: 14px;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The title gives way first: this is what tells the tab from its namesake. */
  .extra {
    flex: 0 0.01 auto;
    margin-left: calc(-1 * var(--space-2));
    overflow: hidden;
    color: var(--text-muted);
    font-weight: 400;
    text-overflow: ellipsis;
  }
  .close {
    margin-left: auto;
    padding: 0 5px;
    color: var(--text-muted);
    font-size: var(--fs-xs);
  }
  .close:hover {
    color: var(--text);
  }
</style>
