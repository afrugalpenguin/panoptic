// The whole app at every text size (#400), on the preview's fake sidecar. Zooming a webview by z is the same layout as a
// window 1/z the size at z times the pixel density, which is what this sets up; what can break is text clipped by
// rounding, and things that no longer fit the smaller window. At the default window size, 1280x800.
import { unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cdp, page } from "vitest/browser";
import "./app/app.css";
import { mountApp } from "./preview/app";
import { TEXT_SIZES } from "./text-size";

const session = cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> };
const WINDOW = { width: 1280, height: 800 };
const zoomOf = (size: number) => size / 13;

let mounted: Record<string, unknown> | undefined;
afterEach(async () => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
  await session.send("Emulation.clearDeviceMetricsOverride", {});
});

async function show(state: string, size: number): Promise<Document> {
  const zoom = zoomOf(size);
  await page.viewport(Math.floor(WINDOW.width / zoom), Math.floor(WINDOW.height / zoom));
  await session.send("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: zoom, mobile: false });
  mounted = await mountApp(state);
  const ready: Record<string, () => unknown> = {
    query: () => document.querySelectorAll(".inner .window > *").length > 5 && document.querySelector(".monaco-editor .view-line"),
    messages: () => document.querySelector(".messages .message"),
    environment: () => document.querySelector(".pane"),
    connection: () => document.querySelector(".pane"),
  };
  await vi.waitFor(() => expect(ready[state]()).toBeTruthy(), { timeout: 10_000, interval: 50 });
  // The pane's probes and the tree's last loads answer just after.
  await new Promise((r) => setTimeout(r, 300));
  return document;
}

const ink = document.createElement("canvas").getContext("2d")!;

/** Text whose letters (the ink, descenders included) are cut off, top or bottom, by a one-line box that hides overflow. */
function clipped(doc: Document): string[] {
  const out = new Set<string>();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement!;
    const text = n.textContent!.trim();
    if (!text || el.closest("script, style, .monaco-editor, option, .sizer-host") || !el.checkVisibility()) continue;
    const range = doc.createRange();
    range.selectNodeContents(n);
    // One line only: a wrapped text's first and last lines are not this box.
    if (range.getClientRects().length !== 1) continue;
    const style = getComputedStyle(el);
    ink.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const m = ink.measureText(style.textTransform === "uppercase" ? text.toUpperCase() : text);
    const baseline = range.getBoundingClientRect().top + m.fontBoundingBoxAscent;
    const [top, bottom] = [baseline - m.actualBoundingBoxAscent, baseline + m.actualBoundingBoxDescent];
    for (let box: HTMLElement | null = el; box && box !== doc.body; box = box.parentElement) {
      const r = box.getBoundingClientRect();
      // Taller boxes cut lists at the fold, which is scrolling, not clipping.
      if (r.height > 60) break;
      if (getComputedStyle(box).overflowY === "visible") continue;
      if (top < r.top - 0.75 || bottom > r.bottom + 0.75) out.add(`"${text.slice(0, 40)}" in .${box.className}`);
    }
  }
  return [...out];
}

/** Pane cards that hide some of what is in them. */
const cutCards = (doc: Document) =>
  [...doc.querySelectorAll<HTMLElement>(".card:not(.overflow)")]
    .filter((c) => c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1)
    .map((c) => `${c.getAttribute("aria-label")}: ${c.scrollWidth}x${c.scrollHeight} in ${c.clientWidth}x${c.clientHeight}`);

/** Controls that are drawn outside the window. */
function offScreen(doc: Document): string[] {
  const { innerWidth, innerHeight } = doc.defaultView!;
  return [...doc.querySelectorAll<HTMLElement>("button, select, input")]
    .filter((b) => b.checkVisibility() && !b.closest(".monaco-editor, .tabs, .pane, .tree, .panel, [inert]"))
    .filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1);
    })
    .map((b) => b.getAttribute("aria-label") ?? b.textContent!.trim());
}

describe.each(TEXT_SIZES)("at %i px", (size) => {
  it.each(["query", "messages", "environment", "connection"])("%s: no clipped text, nothing off screen", async (state) => {
    const doc = await show(state, size);
    expect(doc.defaultView!.devicePixelRatio).toBeCloseTo(zoomOf(size), 2);
    expect(doc.documentElement.scrollWidth).toBeLessThanOrEqual(doc.defaultView!.innerWidth);
    expect(clipped(doc).join(" | ")).toBe("");
    expect(offScreen(doc).join(" | ")).toBe("");
    expect(cutCards(doc).join(" | ")).toBe("");
    const toolbar = doc.querySelector<HTMLElement>(".toolbar");
    if (toolbar) expect(toolbar.offsetHeight, "the toolbar is one line").toBeLessThan(40);
  }, 30_000);

  it("Settings: every section fits, with Save in reach", async () => {
    const doc = await show("messages", size);
    doc.querySelector<HTMLElement>('button[aria-label="Settings"]')!.click();
    const tabs = await vi.waitFor(() => {
      const found = [...doc.querySelectorAll<HTMLElement>('.sections [role="tab"]')];
      if (!found.length) throw new Error("no dialog yet");
      return found;
    });
    for (const tab of tabs) {
      tab.click();
      if (tab.textContent === "Tabs") await vi.waitFor(() => expect(doc.querySelectorAll(".preview")).toHaveLength(4));
      const panel = [...doc.querySelectorAll<HTMLElement>('dialog [role="tabpanel"]')].find((p) => p.checkVisibility())!;
      expect(panel.scrollWidth, tab.textContent!).toBeLessThanOrEqual(panel.clientWidth);
      expect(offScreen(doc).join(" | ")).toBe("");
    }
    expect(doc.querySelector("dialog")!.getBoundingClientRect().bottom).toBeLessThanOrEqual(doc.defaultView!.innerHeight);
  }, 30_000);
});
