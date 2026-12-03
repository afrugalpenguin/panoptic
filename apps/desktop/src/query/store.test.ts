import { describe, expect, it, vi } from "vitest";
import type { QuerySummary, UnknownName } from "./types";
import type { Suggestion } from "./intellisense/suggest";
import type { SuggestRequest } from "./intellisense/worker";
import { RpcClient } from "../rpc";
import { QueryWorkspace } from "./store.svelte";

const target = {
  nodeId: "conn:c1/db:Orders", label: "Orders", connection: "sql-dev", envColor: "#2f9e44", readOnly: false, language: "sql" as const,
  capabilities: { databasePicker: true, unknownNameWarnings: true, ddlRefresh: true },
  scope: { connection: "conn:c1", database: "Orders", label: "Orders", connectionLabel: "sql-dev" },
};
/** A tab on a connection, or one of its databases, with the scope the sidecar resolves for it. */
const on = (connection: string, database?: string) => ({
  ...target,
  nodeId: database ? `${connection}/db:${database}` : connection,
  label: database ?? "sql-dev",
  scope: { connection, database, label: database ?? "sql-dev", connectionLabel: "sql-dev" },
});
/** What App passes after an explorer refresh: the node's query.scope. */
const refreshed = (connection: string, database?: string) => on(connection, database).scope;

function setup(suggest?: (request: SuggestRequest) => Promise<Suggestion | undefined>) {
  let resolve!: (s: QuerySummary) => void;
  const api = {
    executeQuery: vi.fn((_: { queryId: string }) => new Promise<QuerySummary>((r) => (resolve = r))),
    cancelQuery: vi.fn(async () => true),
  };
  const ws = new QueryWorkspace(suggest ? { ...api, suggest } : api);
  return { ws, api, finish: (s: Partial<QuerySummary> = {}) => resolve({ queryId: "", resultSets: [], elapsedMs: 5, rolledBack: false, committed: false, cancelled: false, ...s }) };
}

describe("QueryWorkspace", () => {
  it("opens tabs and makes the new one active", () => {
    const { ws } = setup();
    const a = ws.open(target, "SELECT 1");
    const b = ws.open(target, "");
    expect(ws.tabs).toHaveLength(2);
    expect(ws.active).toBe(b);
    ws.close(b.id);
    expect(ws.active).toBe(a);
  });

  it("routes streamed rows and messages to the running tab", async () => {
    const { ws, api, finish } = setup();
    const tab = ws.open(target, "SELECT 1");
    const done = ws.run(tab);
    const queryId = api.executeQuery.mock.calls[0][0].queryId;
    expect(tab.running).toBe(true);

    ws.handle("query.rows", { queryId, index: 0, columns: [{ name: "a", type: "int" }], rows: [[1], [2]] });
    ws.handle("query.rows", { queryId, index: 0, rows: [[3]] });
    ws.handle("query.message", { queryId, kind: "info", text: "(3 rows affected)", elapsedMs: 4 });
    ws.handle("query.rows", { queryId: "someone-else", index: 0, rows: [[99]] });

    expect(tab.results[0].count).toBe(3);
    expect(tab.results[0].rows).toEqual([[1], [2], [3]]);
    expect(tab.messages.map((m) => m.text)).toEqual(["(3 rows affected)"]);

    finish({ resultSets: [{ rowCount: 3, truncated: false }] });
    await done;
    expect(tab.running).toBe(false);
    expect(tab.summary?.resultSets[0].rowCount).toBe(3);
  });

  it("extends columns when Cosmos finds new properties mid-stream", () => {
    const { ws, api } = setup();
    const tab = ws.open({ ...target, language: "cosmos", capabilities: { databasePicker: false, unknownNameWarnings: false, ddlRefresh: false } }, "SELECT * FROM c");
    ws.run(tab);
    const queryId = api.executeQuery.mock.calls[0][0].queryId;
    ws.handle("query.rows", { queryId, index: 0, columns: [{ name: "id", type: "" }], rows: [["a"]] });
    ws.handle("query.rows", { queryId, index: 0, columns: [{ name: "id", type: "" }, { name: "x", type: "" }], rows: [["b", 1]] });
    expect(tab.results[0].columns.map((c) => c.name)).toEqual(["id", "x"]);
  });

  it("runs only the selection when there is one, and clears the previous results", async () => {
    const { ws, api, finish } = setup();
    const tab = ws.open(target, "SELECT 1\nSELECT 2");
    tab.results = [];
    ws.run(tab, "SELECT 2");
    expect(api.executeQuery.mock.calls[0][0]).toMatchObject({ text: "SELECT 2", nodeId: target.nodeId });
    finish();
  });

  it("cancels the running query", async () => {
    const { ws, api } = setup();
    const tab = ws.open(target, "WAITFOR DELAY '00:01'");
    ws.run(tab);
    await ws.cancel(tab);
    expect(api.cancelQuery).toHaveBeenCalledWith(api.executeQuery.mock.calls[0][0].queryId);
  });

  it("closing a running tab whose cancel fails raises no unhandled rejection (#197)", async () => {
    const { ws, api } = setup();
    api.cancelQuery.mockImplementationOnce(async () => Promise.reject(new Error("database engine stopped")));
    const unhandled = vi.fn();
    // Node's process, typed here: the project has no Node types (it targets the webview).
    const process = (globalThis as unknown as { process: { on(e: string, f: () => void): void; off(e: string, f: () => void): void } }).process;
    process.on("unhandledRejection", unhandled);
    try {
      const tab = ws.open(target, "WAITFOR DELAY '00:01'");
      ws.run(tab);
      ws.close(tab.id);
      await new Promise((r) => setTimeout(r, 10));
      expect(api.cancelQuery).toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("records a failed call as the tab's error instead of throwing", async () => {
    const api = { executeQuery: vi.fn(async () => Promise.reject(new Error("sidecar stopped"))), cancelQuery: vi.fn() };
    const ws = new QueryWorkspace(api);
    const tab = ws.open(target, "SELECT 1");
    await ws.run(tab);
    expect(tab.running).toBe(false);
    expect(tab.error).toBe("sidecar stopped");
  });

  describe("error location", () => {
    const script = ["select 1 as a", "", "select c.Id", "from dbo.Customer c", "  join contracts k on k.CustomerId = c.Id"].join("\n");

    function failing(text: string, suggest?: (request: SuggestRequest) => Promise<Suggestion | undefined>) {
      const { ws, api } = setup(suggest);
      const tab = ws.open(target, text);
      const error = (message: { number?: number; unknown?: UnknownName; line?: number; text: string }) =>
        ws.handle("query.message", { queryId: api.executeQuery.mock.calls[0][0].queryId, kind: "error", elapsedMs: 1, ...message });
      return { ws, tab, error };
    }

    it("points a name error at the token and says where the statement starts", () => {
      const { ws, tab, error } = failing(script);
      ws.run(tab);
      error({ number: 208, unknown: "object", line: 3, text: "Line 3: Invalid object name 'contracts'." });
      const [m] = tab.messages;
      expect(m.text).toBe("Line 5: Invalid object name 'contracts' (statement starts at line 3).");
      expect(script.slice(m.at!.start, m.at!.end)).toBe("contracts");
      expect(m.located).toBe(true);
    });

    it("maps a selection's lines to the editor's", () => {
      const text = "-- header\n\n" + script;
      const { ws, tab, error } = failing(text);
      ws.run(tab, script, text.indexOf("select 1"));
      error({ number: 208, unknown: "object", line: 3, text: "Line 3: Invalid object name 'contracts'." });
      expect(tab.messages[0].text).toBe("Line 7: Invalid object name 'contracts' (statement starts at line 5).");
      expect(text.slice(tab.messages[0].at!.start, tab.messages[0].at!.end)).toBe("contracts");
    });

    it("keeps the reported line when the name is not found once", () => {
      const { ws, tab, error } = failing("select 1\n\nselect * from t a join t b on 1 = 1");
      ws.run(tab);
      error({ number: 208, unknown: "object", line: 3, text: "Line 3: Invalid object name 't'." });
      error({ number: 102, line: 1, text: "Line 1: Incorrect syntax near 'x'." });
      expect(tab.messages.map((m) => [m.text, m.located, m.at])).toEqual([
        ["Line 3: Invalid object name 't'.", false, { start: 10, end: 10 }],
        ["Line 1: Incorrect syntax near 'x'.", false, { start: 0, end: 0 }],
      ]);
    });

    it("places nothing for an error without a script line", () => {
      const { ws, tab, error } = failing("exec p");
      ws.run(tab);
      error({ number: 208, unknown: "object", text: "Procedure dbo.p, line 3: Invalid object name 'x'." });
      expect(tab.messages[0].at).toBeUndefined();
    });

    it("appends a suggestion and keeps it as a fix", async () => {
      const suggest = vi.fn(async (_: SuggestRequest) => ({ label: "dbo.Contracts", insertText: "dbo.Contracts" }));
      const { ws, tab, error } = failing(script, suggest);
      ws.run(tab);
      error({ number: 208, unknown: "object", line: 3, text: "Line 3: Invalid object name 'contracts'." });
      await vi.waitFor(() => expect(tab.messages[0].fix).toBeDefined());
      expect(suggest.mock.calls[0][0]).toEqual({ unknown: "object", parts: ["contracts"], tables: [] });
      expect(tab.messages[0].text).toBe("Line 5: Invalid object name 'contracts' (statement starts at line 3). Did you mean dbo.Contracts?");
      expect(tab.messages[0].fix).toEqual({ label: "dbo.Contracts", insertText: "dbo.Contracts" });
    });

    it("leaves the message alone when there is no suggestion", async () => {
      const suggest = vi.fn(async (_: SuggestRequest) => undefined);
      const { ws, tab, error } = failing("select Nmae\nfrom dbo.Customer", suggest);
      ws.run(tab);
      error({ number: 207, unknown: "column", line: 1, text: "Line 1: Invalid column name 'Nmae'." });
      await vi.waitFor(() => expect(suggest).toHaveBeenCalled());
      await Promise.resolve();
      expect(suggest.mock.calls[0][0]).toMatchObject({ unknown: "column", parts: ["Nmae"], tables: [{ name: "Customer", schema: "dbo" }] });
      expect(tab.messages[0].text).toBe("Line 1: Invalid column name 'Nmae'.");
      expect(tab.messages[0].fix).toBeUndefined();
    });

    it("asks the editor to reveal a message", () => {
      const { ws, tab, error } = failing(script);
      ws.run(tab);
      error({ number: 208, unknown: "object", line: 3, text: "Line 3: Invalid object name 'contracts'." });
      ws.reveal(tab, tab.messages[0]);
      ws.reveal(tab, tab.messages[0]);
      expect(tab.reveal).toEqual({ id: tab.messages[0].id, seq: 2 });
    });

    describe("Postgres", () => {
      const pg = { ...target, language: "pgsql" as const, capabilities: { databasePicker: true, unknownNameWarnings: true, ddlRefresh: true } };
      const pgScript = 'select 1;\n\nselect o.idd, "Order Lines".qty\nfrom sales."order" o';

      function failingPg(text: string, suggest?: (request: SuggestRequest) => Promise<Suggestion | undefined>) {
        const { ws, api } = setup(suggest);
        const tab = ws.open(pg, text);
        const error = (message: { state?: string; unknown?: UnknownName; line?: number; column?: number; text: string }) =>
          ws.handle("query.message", { queryId: api.executeQuery.mock.calls[0][0].queryId, kind: "error", elapsedMs: 1, ...message });
        return { ws, tab, error };
      }

      it("marks the name at the server's line and column, dotted and quoted parts included", () => {
        const { ws, tab, error } = failingPg(pgScript);
        ws.run(tab);
        error({ state: "42703", unknown: "column", line: 3, column: 8, text: "Line 3: column o.idd does not exist" });
        error({ state: "42P01", line: 3, column: 15, text: 'Line 3: missing FROM-clause entry for table "Order Lines"' });
        expect(tab.messages.map((m) => [pgScript.slice(m.at!.start, m.at!.end), m.located])).toEqual([
          ["o.idd", true],
          ['"Order Lines".qty', true],
        ]);
      });

      it("maps a selection's lines to the editor's", () => {
        const text = "-- header\n\n" + pgScript;
        const { ws, tab, error } = failingPg(text);
        ws.run(tab, pgScript, text.indexOf("select 1"));
        error({ state: "42703", unknown: "column", line: 3, column: 8, text: "Line 3: column o.idd does not exist" });
        expect(tab.messages[0].text).toBe("Line 5: column o.idd does not exist");
        expect(text.slice(tab.messages[0].at!.start, tab.messages[0].at!.end)).toBe("o.idd");
      });

      it("asks for a suggestion with the written name, state and statement tables", async () => {
        const suggest = vi.fn(async (_: SuggestRequest) => ({ label: "sales.orders", insertText: "sales.orders" }));
        const { ws, tab, error } = failingPg('select 1;\nselect * from sales."ordr" o', suggest);
        ws.run(tab);
        error({ state: "42P01", unknown: "object", line: 2, column: 15, text: 'Line 2: relation "sales.ordr" does not exist' });
        await vi.waitFor(() => expect(tab.messages[0].fix).toBeDefined());
        expect(suggest.mock.calls[0][0]).toEqual({ unknown: "object", language: "pgsql", parts: ["sales", "ordr"], tables: [] });
        expect(tab.messages[0].text).toBe('Line 2: relation "sales.ordr" does not exist. Did you mean sales.orders?');
      });

      it("sends a column's qualifier and the statement's tables", async () => {
        const suggest = vi.fn(async (_: SuggestRequest) => undefined);
        const { ws, tab, error } = failingPg(pgScript, suggest);
        ws.run(tab);
        error({ state: "42703", unknown: "column", line: 3, column: 8, text: "Line 3: column o.idd does not exist" });
        await vi.waitFor(() => expect(suggest).toHaveBeenCalled());
        expect(suggest.mock.calls[0][0]).toEqual({
          unknown: "column", language: "pgsql", parts: ["idd"], qualifier: "o", tables: [{ name: "order", schema: "sales", alias: "o" }],
        });
      });

      it("does not suggest for a missing FROM-clause entry, which shares 42P01", async () => {
        const suggest = vi.fn(async (_: SuggestRequest) => undefined);
        const { ws, tab, error } = failingPg(pgScript, suggest);
        ws.run(tab);
        error({ state: "42P01", line: 3, column: 15, text: 'Line 3: missing FROM-clause entry for table "Order Lines"' });
        await Promise.resolve();
        expect(suggest).not.toHaveBeenCalled();
      });

      it("marks the line's start when there is no column, and nothing without a line", () => {
        const { ws, tab, error } = failingPg("select 1;\n  select 1/0");
        ws.run(tab);
        error({ state: "22012", line: 2, text: "Line 2: division by zero" });
        error({ state: "P0001", text: "PL/pgSQL function f() line 3 at RAISE: boom" });
        expect(tab.messages.map((m) => [m.at, m.located])).toEqual([
          [{ start: 12, end: 12 }, false],
          [undefined, undefined],
        ]);
      });
    });
  });

  describe("What's new tab", () => {
    const sections = [
      { version: "0.2.13", date: "2026-10-29", body: "- Added: x" },
      { version: "0.2.12", date: "2026-10-28", body: "No user-facing changes." },
    ];

    it("is appended and made active without touching open query tabs", () => {
      const { ws } = setup();
      const query = ws.open(target, "SELECT 1");
      const tab = ws.openWhatsNew(sections, "launch");
      expect(ws.tabs.map((t) => t.kind)).toEqual(["query", "whats-new"]);
      expect(ws.active).toBe(tab);
      expect(tab.title).toBe("What's new");
      expect(query.text).toBe("SELECT 1");
    });

    it("is a singleton: opening again focuses it and updates its sections", () => {
      const { ws } = setup();
      ws.openWhatsNew(sections.slice(0, 1), "launch");
      ws.open(target, "");
      const again = ws.openWhatsNew(sections, "launch");
      expect(ws.tabs.filter((t) => t.kind === "whats-new")).toHaveLength(1);
      expect(ws.active).toBe(again);
      expect(again.sections).toHaveLength(2);
    });

    it("remembers whether it was opened on launch or from Settings", () => {
      const { ws } = setup();
      expect(ws.openWhatsNew(sections.slice(0, 1), "launch").opened).toBe("launch");
      expect(ws.openWhatsNew(sections, "settings").opened).toBe("settings");
    });

    it("closes like any tab", () => {
      const { ws } = setup();
      const tab = ws.openWhatsNew(sections, "launch");
      ws.close(tab.id);
      expect(ws.tabs).toHaveLength(0);
    });

    it("is never touched by query routing", async () => {
      const { ws, api, finish } = setup();
      const query = ws.open(target, "SELECT 1");
      ws.openWhatsNew(sections, "launch");
      const done = ws.run(query);
      const queryId = api.executeQuery.mock.calls[0][0].queryId;
      ws.handle("query.rows", { queryId, index: 0, columns: [{ name: "a", type: "int" }], rows: [[1]] });
      finish();
      await done;
      expect(query.results[0].count).toBe(1);
      expect(ws.tabs.find((t) => t.kind === "whats-new")).not.toHaveProperty("results");
    });
  });
});

describe("QueryWorkspace: Problems tab", () => {
  const problem = (nodeId: string) => ({
    nodeId,
    env: "dev",
    connection: "orders",
    path: ["app"],
    error: { summary: "Login failed.", detail: "full", code: "18456", retryable: false },
    at: 1,
  });
  const ws = () => new QueryWorkspace({ executeQuery: vi.fn(), cancelQuery: vi.fn() });

  it("is a singleton titled with its count, focused on the asked-for entry", () => {
    const w = ws();
    const tab = w.openProblems([problem("a")]);
    expect(tab.title).toBe("Problems (1)");
    const again = w.openProblems([problem("a"), problem("b")], "b");
    expect(again).toBe(tab);
    expect(w.tabs.filter((t) => t.kind === "problems")).toHaveLength(1);
    expect(w.active).toBe(tab);
    expect(tab.title).toBe("Problems (2)");
    expect(tab.focus).toEqual({ nodeId: "b", seq: 1 });
    w.openProblems([problem("b")], "b");
    expect(tab.focus?.seq).toBe(2);
  });

  it("follows the tree's problems only while open", () => {
    const w = ws();
    w.setProblems([problem("a")]);
    expect(w.tabs).toHaveLength(0);
    const tab = w.openProblems([problem("a")]);
    w.setProblems([]);
    expect(tab.entries).toEqual([]);
    expect(tab.title).toBe("Problems (0)");
  });
});

describe("QueryWorkspace: IntelliSense", () => {
  const catalog = { stamp: "s", schemas: ["dbo"], objects: [], types: [] };

  function setupCatalog() {
    const api = {
      executeQuery: vi.fn(async (_: { queryId: string; database?: string }) => ({ queryId: "", resultSets: [], elapsedMs: 1, rolledBack: false, committed: false, cancelled: false })),
      cancelQuery: vi.fn(async () => true),
      catalogGet: vi.fn(async (_nodeId: string, database?: string) => ({ key: `key:${database ?? "node"}`, state: "building" as const })),
      catalogRefresh: vi.fn(async (_nodeId: string, database?: string) => ({ key: `key:${database ?? "node"}`, state: "building" as const })),
      databases: vi.fn(async (_connection: string) => ["Orders", "Sales"]),
    };
    return { ws: new QueryWorkspace(api), api };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("keeps why the database list failed, rather than showing an empty picker with no reason (#197)", async () => {
    const { ws, api } = setupCatalog();
    api.databases.mockImplementationOnce(async () => Promise.reject(new Error("VIEW ANY DATABASE permission denied")));
    const tab = ws.open(target, "");
    await settle();
    expect(tab.databases).toEqual([]);
    expect(tab.databasesError).toBe("VIEW ANY DATABASE permission denied");

    ws.connect(tab, target); // a later successful load clears it
    await settle();
    expect(tab.databases).toEqual(["Orders", "Sales"]);
    expect(tab.databasesError).toBeUndefined();
  });

  it("loads the tab's catalog and database list on open, and follows notifications", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(target, "");
    await settle();
    expect(api.catalogGet).toHaveBeenCalledWith(target.nodeId, undefined);
    expect(api.databases).toHaveBeenCalledWith("conn:c1");
    expect(tab.databases).toEqual(["Orders", "Sales"]);
    expect(tab.catalogKey).toBe("key:node");
    expect(ws.intellisenseStatus(tab).text).toBe("IntelliSense: building");
    ws.handle("catalog.updated", { key: "key:node", state: "current", catalog });
    expect(ws.intellisenseStatus(tab).text).toBe("IntelliSense: current");
  });

  it("Postgres tabs load their catalog and complete and check in the pgsql dialect", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open({ ...target, language: "pgsql" }, "");
    await settle();
    expect(api.catalogGet).toHaveBeenCalledWith(target.nodeId, undefined);
    expect(tab.databases).toEqual(["Orders", "Sales"]);
    expect(ws.intellisense(tab)()).toMatchObject({ options: { language: "pgsql" }, warnUnknownNames: true });
    expect(ws.intellisenseStatus(tab).text).toBe("IntelliSense: building");
  });

  it("refreshes a Postgres catalog after DDL, reading dollar-quoted bodies as text", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open({ ...target, language: "pgsql" }, "");
    await ws.run(tab, "select $$drop table t$$");
    expect(api.catalogRefresh).not.toHaveBeenCalled();
    await ws.run(tab, "create table t (a int)");
    expect(api.catalogRefresh).toHaveBeenCalledTimes(1);
  });

  it("switching database reloads the catalog and the query runs against it", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(target, "select 1");
    await settle();
    ws.setDatabase(tab, "Sales");
    await settle();
    expect(api.catalogGet).toHaveBeenLastCalledWith(target.nodeId, "Sales");
    expect(tab.catalogKey).toBe("key:Sales");
    await ws.run(tab);
    expect(api.executeQuery.mock.calls[0][0].database).toBe("Sales");
    ws.setDatabase(tab, "Orders");
    expect(tab.database).toBeUndefined();
  });

  it("a tab opened on a connection runs in the connection's default until a database is picked, and can go back to it", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(on("conn:c1"), "select 1");
    await settle();
    expect(ws.nodeDatabaseOf(tab)).toBeUndefined();
    expect(ws.databaseOf(tab)).toBeUndefined();

    ws.setDatabase(tab, "Sales");
    await ws.run(tab);
    expect(api.executeQuery.mock.calls[0][0].database).toBe("Sales");

    ws.setDatabase(tab, "");
    expect(tab.database).toBeUndefined();
    await settle();
    expect(api.catalogGet).toHaveBeenLastCalledWith("conn:c1", undefined);
    await ws.run(tab);
    expect(api.executeQuery.mock.calls[1][0].database).toBeUndefined();
  });

  it("refreshes the catalog after DDL, not after a query, and not when turned off", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(target, "");
    await ws.run(tab, "select 'drop'");
    expect(api.catalogRefresh).not.toHaveBeenCalled();
    await ws.run(tab, "create table t (a int)");
    expect(api.catalogRefresh).toHaveBeenCalledTimes(1);
    ws.editor = { ...ws.editor, autoRefreshOnDdl: false };
    await ws.run(tab, "drop table t");
    expect(api.catalogRefresh).toHaveBeenCalledTimes(1);
  });

  it("model info: language, keys, catalogs, and on-demand loading of other databases", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(target, "");
    await settle();
    ws.handle("catalog.updated", { key: "key:node", state: "current", catalog });
    const info = ws.intellisense(tab)()!;
    expect(info.options).toEqual({ language: "tsql" });
    expect(info.keys).toEqual({ current: "key:node", databases: { orders: "key:node" } });
    expect(info.catalogs).toEqual([{ key: "key:node", catalog, version: 1 }]);

    info.onMissing("Sales");
    info.onMissing("Sales");
    await settle();
    expect(api.catalogGet.mock.calls.filter((c) => c[1] === "Sales")).toHaveLength(1);
    expect(ws.intellisense(tab)()!.keys.databases).toEqual({ orders: "key:node", sales: "key:Sales" });
  });

  it("a name that is not a database is asked for once, and again after a refresh or DDL on its connection", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(target, "");
    await settle();
    const typo = () => api.catalogGet.mock.calls.filter((c) => c[1] === "Typo").length;
    const info = ws.intellisense(tab)()!;
    info.onMissing("Typo");
    await settle();
    // The sidecar answers "building" at once; opening the database then fails in the background.
    ws.handle("catalog.state", { key: "key:Typo", state: "error", message: "Cannot open database" });
    for (let i = 0; i < 5; i++) info.onMissing("Typo");
    await settle();
    expect(typo()).toBe(1);

    ws.refreshForScope(refreshed("conn:c1", "Sales"));
    info.onMissing("Typo");
    await settle();
    expect(typo()).toBe(1);
    ws.refreshForScope(refreshed("conn:c1"));
    info.onMissing("Typo");
    await settle();
    expect(typo()).toBe(2);

    ws.handle("catalog.state", { key: "key:Typo", state: "error", message: "Cannot open database" });
    await ws.run(tab, "create database Typo");
    info.onMissing("Typo");
    await settle();
    expect(typo()).toBe(3);
    expect(ws.intellisense(tab)()!.keys.databases).toEqual({ orders: "key:node", typo: "key:Typo" });
  });

  it("a failed request is not remembered, so a timeout does not hide a database", async () => {
    const { ws, api } = setupCatalog();
    const tab = ws.open(target, "");
    await settle();
    api.catalogGet.mockRejectedValueOnce(new Error("Request timed out"));
    const info = ws.intellisense(tab)()!;
    info.onMissing("Sales");
    await settle();
    info.onMissing("Sales");
    await settle();
    expect(api.catalogGet.mock.calls.filter((c) => c[1] === "Sales")).toHaveLength(2);
    expect(ws.intellisense(tab)()!.keys.databases).toEqual({ orders: "key:node", sales: "key:Sales" });
  });

  it("turned off: no model info and no catalog requests", async () => {
    const { ws, api } = setupCatalog();
    ws.editor = { ...ws.editor, intellisense: false };
    const tab = ws.open(target, "");
    await settle();
    expect(api.catalogGet).not.toHaveBeenCalled();
    expect(ws.intellisense(tab)()).toBeUndefined();
    expect(ws.intellisenseStatus(tab).text).toBe("IntelliSense: off");
  });

  describe("QueryWorkspace: unconnected tabs", () => {
    it("opens Query N, not connected: no catalog, no run, IntelliSense off", async () => {
      const { ws, api } = setupCatalog();
      const a = ws.openUnconnected();
      const b = ws.openUnconnected();
      expect([a.title, b.title]).toEqual(["Query 1", "Query 2"]);
      expect(a.target).toBeUndefined();
      await settle();
      expect(api.catalogGet).not.toHaveBeenCalled();
      a.text = "select 1";
      await ws.run(a);
      expect(api.executeQuery).not.toHaveBeenCalled();
      expect(ws.intellisense(a)()).toBeUndefined();
      expect(ws.intellisenseStatus(a).text).toBe("IntelliSense: off until connected");
    });

    it("connect gives the tab its target, keeps its title and text, and loads the catalog", async () => {
      const { ws, api } = setupCatalog();
      const tab = ws.openUnconnected();
      tab.text = "select 1";
      ws.connect(tab, target);
      await settle();
      expect(tab.target).toEqual(target);
      expect([tab.title, tab.text]).toEqual(["Query 1", "select 1"]);
      expect(api.catalogGet).toHaveBeenCalledWith(target.nodeId, undefined);
    });
  });
});

describe("QueryWorkspace: explorer refresh", () => {
  it("rebuilds the catalogs of open tabs on the refreshed connection or database only", async () => {
    const api = {
      executeQuery: vi.fn(),
      cancelQuery: vi.fn(async () => true),
      catalogGet: vi.fn(async (_n: string, d?: string) => ({ key: `k:${d ?? "node"}`, state: "building" as const })),
      catalogRefresh: vi.fn(async (_n: string, d?: string) => ({ key: `k:${d ?? "node"}`, state: "building" as const })),
    };
    const ws = new QueryWorkspace(api);
    ws.open(target, "");
    ws.open(on("conn:c1", "Sales"), "");
    ws.open(on("conn:c2", "Orders"), "");

    ws.refreshForScope(refreshed("conn:c1", "Orders"));
    expect(api.catalogRefresh.mock.calls.map((c) => c[0])).toEqual(["conn:c1/db:Orders"]);

    ws.refreshForScope(refreshed("conn:c1"));
    expect(api.catalogRefresh).toHaveBeenCalledTimes(3);
  });
});

describe("QueryWorkspace.restyle", () => {
  const scoped = (connection: string, over: { envColor?: string; readOnly: boolean }) => ({
    ...target, nodeId: `${connection}/db:Orders`, ...over, scope: { connection, database: "Orders", label: "Orders", connectionLabel: connection },
  });

  it("gives open tabs their connection's current environment look, after a move", () => {
    const { ws } = setup();
    const prod = ws.open(scoped("conn:a", { envColor: "#e03131", readOnly: true }), "");
    const other = ws.open(scoped("conn:b", { envColor: "#2f9e44", readOnly: false }), "");
    const blank = ws.openUnconnected();

    // conn:a moved out of Prod into no environment; conn:b is no longer known (removed).
    ws.restyle((connection) => (connection === "conn:a" ? { envColor: undefined, readOnly: false } : undefined));

    expect(prod.target).toMatchObject({ envColor: undefined, readOnly: false });
    expect(other.target).toMatchObject({ envColor: "#2f9e44", readOnly: false });
    expect(blank.target).toBeUndefined();
  });

  it("can make a tab read-only when its connection moves into a read-only environment", () => {
    const { ws } = setup();
    const tab = ws.open(scoped("conn:a", { readOnly: false }), "");
    ws.restyle(() => ({ envColor: "#e03131", readOnly: true }));
    expect(tab.target).toMatchObject({ envColor: "#e03131", readOnly: true });
  });
});

// docs/plans/querytabs.md: what the tab strip draws follows the tabs, the config and the tree's order.
describe("QueryWorkspace: tab presentation (#393)", () => {
  const at = (connection: string, env: string, core: string) => ({
    ...on(connection, "orders"), envId: `env:${env}`, envName: env, envColor: "#e03131", kind: "postgres", host: { prefix: "fabrikam-", core, suffix: "" },
  });
  const strip = (ws: QueryWorkspace) => ws.segments.map((s) => [s.envName, s.tabIds.map((id) => ws.presentations.get(id)?.title ?? id)]);

  it("titles a tab with its target alone and groups tabs by environment", () => {
    const { ws } = setup();
    ws.envOrder = ["env:uat", "env:prod"];
    ws.open(at("conn:a", "prod", "eu"), "");
    ws.open(at("conn:b", "uat", "eu"), "");
    expect(strip(ws)).toEqual([["uat", ["orders"]], ["prod", ["orders"]]]);
    ws.envOrder = ["env:prod", "env:uat"];
    expect(strip(ws).map((s) => s[0])).toEqual(["prod", "uat"]);
  });

  it("keeps the last environment order while the tree reloads and lists none", () => {
    const { ws } = setup();
    ws.setEnvOrder(["env:uat", "env:prod"]);
    ws.setEnvOrder([]);
    expect(ws.envOrder).toEqual(["env:uat", "env:prod"]);
  });

  it("moves a tab to its connection's new environment, under its current name", () => {
    const { ws } = setup();
    const tab = ws.open(at("conn:a", "prod", "eu"), "");
    ws.restyle(() => ({ envId: "env:uat", envName: "Staging", envColor: "#2f9e44", readOnly: false, kind: "postgres", host: { prefix: "", core: "eu2", suffix: "" } }));
    expect(ws.presentations.get(tab.id)).toMatchObject({ envName: "Staging", envColor: "#2f9e44", host: { core: "eu2" } });
  });

  it("keeps an unconnected tab apart until it connects, then names it by its target", () => {
    const { ws } = setup();
    const tab = ws.openUnconnected();
    expect(ws.segments).toEqual([{ key: "other", tabIds: [tab.id] }]);
    ws.connect(tab, at("conn:a", "prod", "eu"));
    expect(strip(ws)).toEqual([["prod", ["orders"]]]);
  });

  it("tells two tabs on one database apart, however each was opened", () => {
    const { ws } = setup();
    const first = ws.openUnconnected();
    ws.connect(first, at("conn:a", "prod", "eu"));
    const second = ws.open(at("conn:a", "prod", "eu"), "");
    const extra = [first, second].map((t) => ws.presentations.get(t.id)?.disambiguator);
    expect(extra.every(Boolean)).toBe(true);
    expect(extra[0]).not.toBe(extra[1]);
  });

  it("applies a tab style to open tabs, and closing then follows open order", () => {
    const { ws } = setup();
    const a = ws.open(at("conn:a", "prod", "eu"), "");
    const b = ws.open(at("conn:b", "uat", "eu"), "");
    ws.open(at("conn:a", "prod", "eu"), "");
    expect(ws.presentations.get(b.id)!.showBadge).toBe(false);
    ws.tabStyle = "engine";
    expect(ws.presentations.get(b.id)!.showBadge).toBe(true);
    expect(ws.segments).toHaveLength(1);
    ws.activeId = a.id;
    ws.close(a.id);
    expect(ws.activeId).toBe(b.id);
  });

  it("on closing the active tab, shows the one beside it in the strip", () => {
    const { ws } = setup();
    ws.envOrder = ["env:prod", "env:uat"];
    const a = ws.open(at("conn:a", "prod", "eu"), "");
    ws.open(at("conn:b", "uat", "eu"), "");
    const c = ws.open(at("conn:a", "prod", "eu"), "");
    ws.activeId = a.id;
    ws.close(a.id);
    expect(ws.activeId).toBe(c.id);
  });
});

describe("QueryWorkspace: save all rows (#287)", () => {
  function setupSave(result: { rows: number; cancelled: boolean; error?: string | null; note?: string | null }) {
    const api = {
      executeQuery: vi.fn(async () => ({ queryId: "", resultSets: [{ rowCount: 100_000, truncated: true }], elapsedMs: 1, rolledBack: false, committed: false, cancelled: false })),
      cancelQuery: vi.fn(async () => true),
      saveAll: vi.fn(async (_r: { queryId: string; nodeId: string; text: string; database?: string; path: string; format: "csv" | "json" }) => result),
    };
    return { ws: new QueryWorkspace(api), api };
  }

  it("runs the last run's text again into the file and says how many rows were saved", async () => {
    const { ws, api } = setupSave({ rows: 1_234_567, cancelled: false });
    const tab = ws.open(target, "select * from dbo.Orders");
    await ws.run(tab);
    tab.text = "select 1 -- edited since";

    await ws.saveAll(tab, "C:\\out\\orders.csv", "csv");

    expect(api.saveAll).toHaveBeenCalledWith(expect.objectContaining({ nodeId: target.nodeId, text: "select * from dbo.Orders", path: "C:\\out\\orders.csv", format: "csv" }));
    expect(tab.saving).toBe(false);
    expect(tab.messages.at(-1)).toMatchObject({ kind: "info", text: "Saved 1,234,567 rows to orders.csv." });
  });

  it("reports why nothing was saved", async () => {
    const { ws } = setupSave({ rows: 0, cancelled: false, error: "Save all runs the query again, so only a single SELECT can be saved this way." });
    const tab = ws.open(target, "update t set a = 1");
    await ws.run(tab);

    await ws.saveAll(tab, "C:\\out\\t.json", "json");

    expect(tab.messages.at(-1)).toMatchObject({ kind: "error", text: expect.stringContaining("only a single SELECT") });
  });

  it("records when the save started while it runs, for the elapsed timer (#349)", async () => {
    const { ws, api } = setupSave({ rows: 1, cancelled: false });
    let during = { saving: false, startedAt: 0 };
    const tab = ws.open(target, "select 1");
    api.saveAll.mockImplementation(async () => {
      during = { saving: tab.saving, startedAt: tab.saveStartedAt };
      return { rows: 1, cancelled: false };
    });
    await ws.run(tab);

    const before = Date.now();
    await ws.saveAll(tab, "C:\\out\\t.csv", "csv");

    expect(during.saving).toBe(true);
    expect(during.startedAt).toBeGreaterThanOrEqual(before);
    expect(tab.saving).toBe(false);
  });

  it("says when a save was cancelled", async () => {
    const { ws } = setupSave({ rows: 0, cancelled: true });
    const tab = ws.open(target, "select 1");
    await ws.run(tab);

    await ws.saveAll(tab, "C:\\out\\t.csv", "csv");

    expect(tab.messages.at(-1)).toMatchObject({ kind: "info", text: "Save cancelled; no file was written." });
  });
});

describe("QueryWorkspace: restored tabs (#403)", () => {
  const setup = () => {
    const notice = { key: "k", state: "current" as const };
    const api = {
      executeQuery: vi.fn(), cancelQuery: vi.fn(),
      catalogGet: vi.fn(async () => notice), catalogRefresh: vi.fn(async () => notice), databases: vi.fn(async () => ["Orders"]),
    };
    return { ws: new QueryWorkspace(api), api };
  };
  const saved = (n: number) => Array.from({ length: n }, (_, i) => ({ title: "Orders", text: `SELECT ${i}`, target, database: i === 1 ? "Billing" : undefined }));
  const queryTabs = (ws: QueryWorkspace) => ws.tabs.filter((t) => t.kind === "query");

  it("come back in order, asleep, with no tab in front and nothing asked of the engine", () => {
    const { ws, api } = setup();
    ws.restore(saved(20));
    expect(queryTabs(ws).map((t) => t.text)).toEqual(saved(20).map((t) => t.text));
    expect(queryTabs(ws).every((t) => t.asleep)).toBe(true);
    expect(ws.active).toBeUndefined();
    ws.refreshForScope(target.scope);
    expect([api.catalogGet, api.databases, api.catalogRefresh, api.executeQuery].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it("wake when first shown, and only that one, and only once", () => {
    const { ws, api } = setup();
    ws.restore(saved(3));
    const [a, b] = queryTabs(ws);
    ws.activeId = b.id;
    ws.activeId = a.id;
    ws.activeId = b.id;
    expect(queryTabs(ws).map((t) => t.asleep)).toEqual([false, false, true]);
    expect(api.catalogGet.mock.calls).toEqual([[target.nodeId, "Billing"], [target.nodeId, undefined]]);
    expect(api.databases).toHaveBeenCalledTimes(2);
  });

  it("wake when closing another tab brings them to the front", () => {
    const { ws } = setup();
    ws.restore(saved(2));
    const [a, b] = queryTabs(ws);
    ws.activeId = a.id;
    ws.close(a.id);
    expect(ws.active).toBe(b);
    expect(b.asleep).toBe(false);
  });

  it("go before a tab opened meanwhile, which stays in front", () => {
    const { ws } = setup();
    const mine = ws.openUnconnected();
    ws.restore(saved(1));
    expect(ws.tabs.at(-1)).toBe(mine);
    expect(ws.active).toBe(mine);
  });

  it("new unconnected tabs are numbered after restored ones", () => {
    const { ws } = setup();
    ws.restore([{ title: "Query 4", text: "x" }, { title: "Query 2", text: "y" }]);
    expect(ws.openUnconnected().title).toBe("Query 5");
  });

  it("keepKey follows what is kept, and nothing else", () => {
    const { ws } = setup();
    const keys = [ws.keepKey];
    const changes = [
      () => ws.restore(saved(2)),
      () => queryTabs(ws)[0].edited(),
      () => ws.setDatabase(queryTabs(ws)[0], "Billing"),
      () => ws.connect(queryTabs(ws)[0], on("conn:c2", "Stock")),
      () => ws.close(queryTabs(ws)[1].id),
    ];
    for (const change of changes) {
      change();
      keys.push(ws.keepKey);
    }
    expect(new Set(keys).size).toBe(keys.length);
    ws.activeId = queryTabs(ws)[0].id;
    ws.openProblems([]);
    expect(ws.keepKey).toBe(keys.at(-1));
  });
});

describe("QueryTab text while an editor shows it (#201)", () => {
  it("reads the editor's text on demand, writes replacements to it and keeps its last text when it goes", () => {
    const { ws } = setup();
    const tab = ws.open(target, "select 1");
    let value = tab.text;
    const read = vi.fn(() => value);
    tab.attach({ read, write: (text) => (value = text) });
    expect(read).not.toHaveBeenCalled();

    value = "select 2";
    expect(tab.text).toBe("select 2");
    tab.text = "select 3";
    expect(value).toBe("select 3");

    tab.attach(undefined);
    value = "gone";
    expect(tab.text).toBe("select 3");
  });
});

describe("QueryWorkspace over the RPC client (#240)", () => {
  it("keeps a final query.message that arrives just before the response", async () => {
    const lines: string[] = [];
    let ws!: QueryWorkspace;
    const rpc = new RpcClient(async (line) => void lines.push(line), (method, params) => ws.handle(method, params));
    ws = new QueryWorkspace({
      executeQuery: (request) => rpc.request<QuerySummary>("query.execute", request),
      cancelQuery: async () => true,
    });
    const tab = ws.open(target, "UPDATE t SET a = 1");
    const done = ws.run(tab);
    const { id, params } = JSON.parse(lines[0]) as { id: number; params: { queryId: string } };

    // The sidecar writes both lines to one stdout in this order, and the shell forwards its lines in order.
    rpc.receive(JSON.stringify({ jsonrpc: "2.0", method: "query.message", params: { queryId: params.queryId, kind: "info", text: "(1 row affected)", elapsedMs: 3 } }));
    rpc.receive(JSON.stringify({ jsonrpc: "2.0", id, result: { queryId: params.queryId, resultSets: [], elapsedMs: 3, rolledBack: true, committed: false, cancelled: false } }));
    await done;

    expect(tab.messages.map((m) => m.text)).toEqual(["(1 row affected)"]);
  });
});
