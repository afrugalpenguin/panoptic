// Query tabs come back on the next start (#403), in the whole app on the preview's fake sidecar. Twenty of them must cost a
// strip and their text only: no editor and no request until one is chosen (docs/benchmarks.md, Budgets).
import { unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import "./app/app.css";
import { mountApp } from "./preview/app";
import { fake } from "./preview/fake-sidecar";
import { SAVE_DELAY_MS } from "./query/tab-keeper";
import type { SavedTab } from "./sidecar-types.generated";

beforeAll(() => page.viewport(1280, 800));

let mounted: Record<string, unknown> | undefined;
function close() {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
}
beforeEach(() => void (fake.methods = []));
afterEach(() => {
  close();
  fake.tabs = [];
});

const saved = (n: number): SavedTab[] =>
  Array.from({ length: n }, (_, i) => ({ title: "Sales", text: `SELECT ${i} AS restored`, nodeId: i % 2 ? "conn:uk-prod-sql-01/db:Sales" : "conn:dev-sql-01/db:Sales", database: null }));
const strip = () => [...document.querySelectorAll<HTMLElement>('.tabs [role="tab"]')];
/** Longer than waitFor's 1 s: the first start in this file also loads the workspace's modules, unbundled, which a busy CI runner is slow at. */
const restored = (n: number) => vi.waitFor(() => expect(strip()).toHaveLength(n), { timeout: 10_000 });
/** The editors tabs have; the warm-up's own is dropped again and is not in the workspace. */
const editors = () => document.querySelectorAll(".workspace .monaco-editor[role=code], .workspace .editor").length;
const lines = () => [...document.querySelectorAll<HTMLElement>(".workspace .body:not([hidden]) .view-line")].map((l) => l.textContent!.replace(/ /g, " "));
const settle = () => new Promise((r) => setTimeout(r, SAVE_DELAY_MS + 500));

it("brings twenty back over the landing with no editor and no request, and wakes only the one chosen", async () => {
  fake.tabs = saved(20);
  mounted = await mountApp("start");
  await restored(20);
  await settle();

  expect(strip().filter((t) => t.getAttribute("aria-selected") === "true")).toHaveLength(0);
  expect(editors()).toBe(0);
  expect(fake.methods.filter((m) => /^(catalog|query|connection)\.|^tabs\.save/.test(m))).toEqual([]);
  // The landing is below the strip, in the window, and usable.
  const landing = document.querySelector(".landing")!.getBoundingClientRect();
  expect(landing.top).toBeGreaterThanOrEqual(strip()[0].getBoundingClientRect().bottom);
  expect(landing.bottom).toBeLessThanOrEqual(800);
  expect(landing.height).toBeGreaterThan(500);

  strip()[0].click();
  await vi.waitFor(() => expect(lines()[0]).toMatch(/^SELECT \d+ AS restored$/), { timeout: 10_000 });
  expect(editors()).toBeGreaterThan(0);
  expect(document.querySelectorAll(".workspace .view")).toHaveLength(1);
  expect(document.querySelector(".landing")).toBeNull();
  expect(fake.methods.filter((m) => m === "catalog.get")).toHaveLength(1);
  expect(fake.methods).not.toContain("query.execute");
}, 30_000);

it("keeps what is typed in Seek while the tabs arrive", async () => {
  fake.tabs = saved(3);
  mounted = await mountApp("start");
  const seek = await vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>(".landing input");
    if (!input) throw new Error("no landing yet");
    return input;
  });
  seek.value = "uk-prod";
  seek.dispatchEvent(new Event("input", { bubbles: true }));
  await restored(3);
  expect(document.querySelector(".landing input")).toBe(seek);
  expect(seek.value).toBe("uk-prod");
});

it("saves what is typed and has it on the next start, read-only colours and all", async () => {
  mounted = await mountApp("query");
  await vi.waitFor(() => expect(document.querySelector(".workspace .view-line")).toBeTruthy(), { timeout: 10_000 });
  await userEvent.click(document.querySelector<HTMLElement>(".workspace .view-line")!);
  await userEvent.keyboard("{Control>}{End}{/Control} -- typed");
  await vi.waitFor(() => expect(fake.tabs[0]?.text).toMatch(/-- typed$/), { timeout: 5000 });
  const label = strip()[0].getAttribute("aria-label");

  close();
  mounted = await mountApp("start");
  await restored(1);
  expect(strip()[0].getAttribute("aria-label")).toBe(label);
  strip()[0].click();
  await vi.waitFor(() => expect(lines().join("\n")).toContain("-- typed"), { timeout: 10_000 });
  // Nothing is run and no result comes back.
  expect(fake.methods.filter((m) => m === "query.execute")).toHaveLength(1);
}, 30_000);

it("a tab whose connection was removed comes back unconnected with its text", async () => {
  fake.tabs = [{ title: "Orders", text: "SELECT 'orphan'", nodeId: "conn:gone/db:Orders", database: null }];
  mounted = await mountApp("start");
  await restored(1);
  strip()[0].click();
  await vi.waitFor(() => expect(lines()[0]).toBe("SELECT 'orphan'"), { timeout: 10_000 });
  expect(document.querySelector(".workspace")!.textContent).toContain("Not connected");
}, 30_000);

it("a selected tree row shows its pane under the strip while no tab is chosen", async () => {
  fake.tabs = saved(2);
  mounted = await mountApp("environment");
  await restored(2);
  const pane = await vi.waitFor(() => document.querySelector(".pane")!.getBoundingClientRect());
  expect(pane.top).toBeGreaterThanOrEqual(strip()[0].getBoundingClientRect().bottom);
  expect(editors()).toBe(0);
});
