// The preview's whole App on the fake sidecar, also used by the text size layout test.
import { mount } from "svelte";
import App from "../app/App.svelte";
import type { Place } from "../app/usage";

// Synthetic names only (no real servers or tenants).
const place = (envId: string, hostName: string, nodeId: string, label: string, kind = "table", database = "Sales"): Place => ({
  envId: `env:${envId}`, hostId: `conn:${hostName}`, hostName, nodeId, label, kind, database,
});
export const orders = place("prod", "uk-prod-sql-01", "n1", "dbo.Orders");
export const recent = [orders, place("prod", "uk-prod-sql-02", "n2", "dbo.OrderLines"), place("dev", "uk-dev-pg", "n3", "public.customers"), place("uat", "uat-sql-01", "n4", "dbo.usp_Settle", "proc")];

/** The whole App on the fake sidecar, driven through the DOM to the state asked for. */
export async function mountApp(state: string): Promise<Record<string, unknown>> {
  const { installFakeSidecar } = await import("./fake-sidecar");
  installFakeSidecar();
  // Fresh profile each capture: the same recent objects as the landing states.
  // The environment pane's Recent card: Prod's objects, used minutes and hours ago.
  const ago = (minutes: number) => Date.now() - minutes * 60_000;
  const envRecent = {
    "env:prod": [
      { ...orders, at: ago(4) },
      { ...recent[1], at: ago(22) },
      { ...place("prod", "uk-prod-sql-01", "n5", "dbo.Customers"), at: ago(65) },
    ],
  };
  const usage = { envs: { "env:prod": { last: 50, uses: 40 }, "env:dev": { last: 40, uses: 12 }, "env:uat": { last: 30, uses: 3 } }, last: orders, recent, envRecent };
  try {
    localStorage.setItem("panoptic.usage", JSON.stringify(usage));
    localStorage.setItem("panoptic.treeWidth", "340");
  } catch {}
  const mounted = mount(App, { target: document.body, props: { info: { mainStartEpochMs: performance.timeOrigin, benchMode: null } } });
  if (state === "start") return mounted;

  const until = async <T>(find: () => T | null | undefined): Promise<T> => {
    for (let i = 0; i < 200; i++) {
      const found = find();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("preview: element never appeared");
  };
  const row = (label: string) =>
    until(() => [...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.textContent?.replace(/\s+/g, " ").includes(label)));
  const open = async (label: string) => (await row(label)).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

  const expandAll = await until(() => document.querySelector<HTMLButtonElement>('button[aria-label="Expand all"]:not([disabled])'));
  expandAll.click();
  if (state === "environment") {
    // The environment detail pane (docs/environment-pane.md) on a read-only environment with mixed engines.
    (await row("Prod")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    return mounted;
  }
  if (state === "connection") {
    // The connection detail pane (docs/connection-pane.md) on a SQL connection in a read-only environment, listed.
    await open("uk-prod-sql-02");
    await row("Inventory");
    (await row("uk-prod-sql-02")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    return mounted;
  }
  await open("dev-sql-01");
  await open("Sales");
  if (state === "procedure") {
    await open("Programmability");
    await open("Stored procedures");
    const proc = await row("dbo.usp_Settle");
    proc.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    proc.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 300 }));
    return mounted;
  }
  await open("Tables");
  const target = await row("dbo.Orders");
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  if (state === "explorer") return mounted;

  target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 200, clientY: 300 }));
  const item = await until(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem], .menu button")].find((b) => b.textContent?.trim() === "Select top 1000"));
  item.click();
  if (state === "messages") {
    const tab = await until(() => [...document.querySelectorAll<HTMLButtonElement>(".result-tabs button")].find((b) => b.textContent?.startsWith("Messages (")));
    tab.click();
  }
  return mounted;
}
