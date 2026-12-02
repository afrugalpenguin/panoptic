// The tab's database picker shows the database the tab really runs in (issue #188). A tab opened on a connection has
// none of its own: it runs in the connection's default, and the picker must say so rather than show its first option.
import { mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../app/app.css";
import type { SeekIndex } from "../app/seek";
import QueryView from "./QueryView.svelte";
import { QueryWorkspace } from "./store.svelte";
import type { QuerySummary } from "./types";

// Synthetic names only.
const onConnection = {
  nodeId: "conn:c1", label: "pg-dev", connection: "pg-dev", envColor: "#2f9e44", readOnly: false, language: "pgsql" as const,
  capabilities: { databasePicker: true, unknownNameWarnings: true, ddlRefresh: true },
  scope: { connection: "conn:c1", label: "pg-dev", connectionLabel: "pg-dev" },
};
const onDatabase = {
  ...onConnection, nodeId: "conn:c1/db:orders", label: "orders",
  scope: { connection: "conn:c1", database: "orders", label: "orders", connectionLabel: "pg-dev" },
};
const seekIndex: SeekIndex = { environments: [], loose: [], usage: { recent: [] } } as unknown as SeekIndex;

let mounted: Record<string, unknown> | undefined;
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
});

async function show(target: typeof onConnection) {
  const summary: QuerySummary = { queryId: "", resultSets: [], elapsedMs: 1, rolledBack: false, committed: false, cancelled: false };
  const api = {
    executeQuery: vi.fn(async (_: { database?: string }) => summary),
    cancelQuery: vi.fn(async () => true),
    databases: vi.fn(async () => ["inventory", "orders", "postgres"]),
  };
  const workspace = new QueryWorkspace(api);
  const tab = workspace.open(target, "select current_database()");
  const host = document.createElement("div");
  host.style.cssText = "width: 800px; height: 600px; display: flex; flex-direction: column;";
  document.body.append(host);
  mounted = mount(QueryView, { target: host, props: { tab, workspace, seekIndex, onConnect: () => {} } });
  const picker = await vi.waitFor(() => {
    const el = host.querySelector<HTMLSelectElement>("select.database");
    if (!el || el.options.length < 3) throw new Error("picker not filled yet");
    return el;
  });
  return { api, picker, workspace, tab };
}

const shown = (picker: HTMLSelectElement) => picker.options[picker.selectedIndex].textContent?.trim();

describe("database picker", () => {
  it("shows the connection default on a tab opened on a connection, not the first database", async () => {
    const { picker } = await show(onConnection);
    expect(shown(picker)).toBe("(connection default)");
    expect([...picker.options].map((o) => o.textContent?.trim())).toEqual(["(connection default)", "inventory", "orders", "postgres"]);
  });

  it("goes back to the connection default after a database was picked", async () => {
    const { picker, workspace, tab, api } = await show(onConnection);
    picker.value = "inventory";
    picker.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(shown(picker)).toBe("inventory"));
    picker.value = "";
    picker.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(shown(picker)).toBe("(connection default)"));
    await workspace.run(tab);
    expect(api.executeQuery.mock.calls[0][0].database).toBeUndefined();
  });

  it("shows the node's own database on a tab opened on a database, with no default entry", async () => {
    const { picker } = await show(onDatabase);
    expect(shown(picker)).toBe("orders");
    expect([...picker.options].map((o) => o.textContent?.trim())).toEqual(["inventory", "orders", "postgres"]);
  });

  it("says when the database list could not be loaded, with the reason on hover (#197)", async () => {
    const workspace = new QueryWorkspace({
      executeQuery: vi.fn(),
      cancelQuery: vi.fn(async () => true),
      databases: vi.fn(async () => Promise.reject(new Error("permission denied to list databases"))),
    });
    const tab = workspace.open(onConnection, "");
    const host = document.createElement("div");
    host.style.cssText = "width: 800px; height: 600px; display: flex; flex-direction: column;";
    document.body.append(host);
    mounted = mount(QueryView, { target: host, props: { tab, workspace, seekIndex, onConnect: () => {} } });

    const note = await vi.waitFor(() => {
      const el = host.querySelector<HTMLElement>(".databases-error");
      if (!el) throw new Error("not shown yet");
      return el;
    });
    expect(note.textContent?.trim()).toBe("Databases unavailable");
    expect(note.title).toBe("Could not list databases: permission denied to list databases");
  });
});

// The toolbar names the tab's target once on a connection, not "pg-dev / pg-dev" (#229).
describe("toolbar target", () => {
  const target = () => document.querySelector(".toolbar .target")!.textContent!.replace(/\s+/g, " ").trim();

  it("names a tab opened on a connection once", async () => {
    await show(onConnection);
    expect(target()).toBe("pg-dev");
  });

  it("names the connection and the database on a tab opened on a database", async () => {
    await show(onDatabase);
    expect(target()).toBe("pg-dev / orders");
  });

  // docs/plans/querytabs.md, "Query toolbar".
  it("leads with the environment chip and shows the endpoint, with the connection's name on hover", async () => {
    const look = { envId: "env:prod", envName: "Prod", kind: "postgres", host: { prefix: "fabrikam-", core: "eu", suffix: ".example.com" } };
    await show({ ...onDatabase, ...look });
    expect(target()).toBe("Prod fabrikam-eu.example.com / orders");
    const el = document.querySelector<HTMLElement>(".toolbar .target")!;
    expect(getComputedStyle(el.querySelector(".env-chip")!).backgroundColor).toBe("rgb(47, 158, 68)");
    expect(el.querySelector<HTMLElement>(".endpoint")!.title).toBe("pg-dev");
  });

  it("follows the database picker", async () => {
    const { workspace, tab } = await show(onDatabase);
    workspace.setDatabase(tab, "inventory");
    await vi.waitFor(() => expect(target()).toBe("pg-dev / inventory"));
  });
});
