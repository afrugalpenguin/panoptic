// The tab strip (docs/plans/querytabs.md): environment segments and the detail card. Runs in headless Chromium: it reads
// computed styles and positions. Synthetic names only.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp } from "vitest/browser";
import "../app/app.css";
import { ENV_COLORS } from "../app/env-palette";
import { registerKinds } from "../app/kinds";
import { BUILTIN_KINDS } from "../app/builtin-kinds";
import { QueryWorkspace } from "./store.svelte";
import TabStrip from "./TabStrip.svelte";

const target = (env: string, core: string, over = {}) => ({
  nodeId: `conn:${core}/db:orders`, label: "orders", connection: core, readOnly: false, language: "pgsql" as const,
  envId: `env:${env}`, envName: env, envColor: "#1971c2", kind: "postgres", host: { prefix: "fabrikam-", core, suffix: ".example.com" },
  capabilities: { databasePicker: false, unknownNameWarnings: true, ddlRefresh: true },
  scope: { connection: `conn:${core}`, database: "orders", label: "orders", connectionLabel: core },
  ...over,
});

let mounted: Record<string, unknown> | undefined;
let host: HTMLElement;
beforeEach(() => {
  registerKinds(BUILTIN_KINDS);
  vi.useFakeTimers();
});
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function show(fill: (ws: QueryWorkspace) => void, width = 900) {
  const workspace = new QueryWorkspace({ executeQuery: async () => ({}) as never, cancelQuery: async () => true });
  fill(workspace);
  host = document.createElement("div");
  host.style.cssText = `width: ${width}px;`;
  document.body.append(host);
  mounted = mount(TabStrip, { target: host, props: { workspace } });
  flushSync();
  return workspace;
}

const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
const labels = () => [...host.querySelectorAll<HTMLElement>(".env-label")];
const card = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const fire = (el: Element, type: string) => (el.dispatchEvent(new PointerEvent(type, { bubbles: type === "pointerdown" })), flushSync());
const wait = (ms: number) => (vi.advanceTimersByTime(ms), flushSync());

const twoEnvs = (ws: QueryWorkspace) => {
  ws.envOrder = ["env:Prod", "env:UAT"];
  ws.open(target("UAT", "uk"), "");
  ws.open(target("Prod", "eu"), "");
};

describe("segments", () => {
  it("label each environment once, in the tree's order, and titles carry no counter", () => {
    show((ws) => (twoEnvs(ws), ws.open(target("Prod", "eu", { label: "billing" }), "")));
    expect(labels().map((l) => l.textContent?.trim())).toEqual(["Prod", "UAT"]);
    expect(tabs().map((t) => t.querySelector(".title")!.textContent?.trim())).toEqual(["orders", "billing", "orders"]);
  });

  it("fill the label of the environment in front with its colour, and no other", () => {
    show(twoEnvs);
    const [prod, uat] = labels().map((l) => getComputedStyle(l).backgroundColor);
    expect(prod).toBe("rgb(25, 113, 194)");
    expect(uat).not.toBe(prod);
  });

  it("show the engine badge only where it tells tabs apart", () => {
    show((ws) => (twoEnvs(ws), ws.open(target("Prod", "eu", { kind: "sql" }), "")));
    expect(tabs().map((t) => !!t.querySelector(".kind-badge"))).toEqual([true, true, false]);
  });

  it("show the host after the title where the engines are the same", () => {
    show((ws) => (twoEnvs(ws), ws.open(target("Prod", "us"), "")));
    expect(tabs().map((t) => t.querySelector(".extra")?.textContent?.trim())).toEqual(["· eu", "· us", undefined]);
  });

  it("give tabs with no connection no label", () => {
    show((ws) => (ws.openUnconnected(), ws.openWhatsNew([], "settings")));
    expect(labels()).toHaveLength(0);
    expect(tabs().map((t) => t.querySelector(".title")!.textContent?.trim())).toEqual(["Query 1", "What's new"]);
  });

  it.each(["light", "dark"])("keep labels readable in every environment colour (%s)", async (scheme) => {
    const session = cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> };
    await session.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    expect(matchMedia("(prefers-color-scheme: dark)").matches).toBe(scheme === "dark");
    const names = Object.keys(ENV_COLORS) as (keyof typeof ENV_COLORS)[];
    show((ws) => {
      for (const name of names) ws.open(target(name, "eu", { envColor: ENV_COLORS[name] }), "");
      ws.openUnconnected();
    });
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (...layers: string[]) => {
      for (const c of layers) (canvas.fillStyle = c), canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const strip = getComputedStyle(host.querySelector('[role="tablist"]')!).backgroundColor;
    for (const label of labels()) {
      const { color, backgroundColor } = getComputedStyle(label);
      const [a, b] = [luminance(paint(strip, backgroundColor, color)), luminance(paint(strip, backgroundColor))];
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), label.textContent!).toBeGreaterThanOrEqual(4.5);
    }
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  });
});

describe("detail card", () => {
  it("opens after the pointer rests for 500 ms, with environment, engine, endpoint and database", () => {
    show((ws) => ws.open(target("Prod", "eu", { readOnly: true }), ""));
    fire(tabs()[0], "pointerenter");
    wait(499);
    expect(card()).toBeNull();
    wait(1);
    const text = card()!.textContent!.replace(/\s+/g, " ");
    for (const part of ["Prod", "Postgres", "fabrikam-eu.example.com", "database orders", "Read-only"]) expect(text).toContain(part);
  });

  it("does not open for a pointer passing over", () => {
    show(twoEnvs);
    fire(tabs()[0], "pointerenter");
    wait(300);
    fire(tabs()[0], "pointerleave");
    fire(tabs()[1], "pointerenter");
    wait(300);
    expect(card()).toBeNull();
  });

  it("swaps at once to another tab while warm, and waits again after 300 ms away", () => {
    show(twoEnvs);
    fire(tabs()[0], "pointerenter");
    wait(500);
    fire(tabs()[0], "pointerleave");
    expect(card()).toBeNull();
    wait(200);
    fire(tabs()[1], "pointerenter");
    expect(card()!.textContent).toContain("UAT");
    fire(tabs()[1], "pointerleave");
    wait(301);
    fire(tabs()[0], "pointerenter");
    expect(card()).toBeNull();
  });

  it("hides on a press, on Escape and when the strip scrolls", () => {
    show(twoEnvs);
    const hides = [
      () => fire(tabs()[0], "pointerdown"),
      () => (window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })), flushSync()),
      () => (host.querySelector('[role="tablist"]')!.dispatchEvent(new Event("scroll")), flushSync()),
    ];
    for (const hide of hides) {
      fire(tabs()[0], "pointerenter");
      wait(500);
      expect(card()).not.toBeNull();
      hide();
      expect(card()).toBeNull();
      fire(tabs()[0], "pointerleave");
      wait(1000);
    }
  });

  it("opens for keyboard focus, described by the card, and closes on blur", () => {
    show(twoEnvs);
    const tab = tabs()[0];
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    tab.focus();
    wait(500);
    expect(tab.getAttribute("aria-describedby")).toBe(card()!.id);
    tab.blur();
    flushSync();
    expect(card()).toBeNull();
  });

  it("stays inside the window for a tab at its right edge", () => {
    show((ws) => ws.open(target("Prod", "eu"), ""));
    host.style.cssText = `position: fixed; left: ${window.innerWidth - 120}px; width: 120px;`;
    fire(tabs()[0], "pointerenter");
    wait(500);
    const r = card()!.getBoundingClientRect();
    expect(r.right).toBeLessThanOrEqual(window.innerWidth);
    expect(r.left).toBeGreaterThanOrEqual(0);
    expect(r.top).toBeGreaterThanOrEqual(tabs()[0].getBoundingClientRect().bottom);
  });

  it("is not shown for a tab with no connection, which keeps a plain title", () => {
    show((ws) => ws.openWhatsNew([], "settings"));
    fire(tabs()[0], "pointerenter");
    wait(600);
    expect(card()).toBeNull();
    expect(tabs()[0].title).toBe("What's new");
  });
});
