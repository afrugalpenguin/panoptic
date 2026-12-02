// Dev-only preview of the landing with synthetic data, for screenshots (docs/plans/2026-10-31-landing.md, Task 12).
// Query string: ?q=<text> types into Seek, ?envs=0 shows no environments, ?engine=connecting|disconnected.
// ?app=start|explorer|environment|connection|query|messages mounts the whole App on a fake sidecar instead (README screenshots).
// ?state=flat|mixed|empty-env shows the tree beside the landing with connections in no environment
// (docs/plans/2026-10-31-loose-connections.md, Task 9). ?state=engines has eight engines, for the engine popover;
// ?w=<px> sets the explorer width in any ?state.
import { mount } from "svelte";
import "../app/app.css";
import type { TreeNode } from "../app/api";
import Landing from "../app/Landing.svelte";
import type { SeekEnv, SeekHost, SeekIndex } from "../app/seek";
import { BUILTIN_KINDS } from "../app/builtin-kinds";
import { registerKinds } from "../app/kinds";
import { mountApp, orders, recent } from "./app";
import Preview from "./Preview.svelte";

// The engine from the synthetic name, for Seek's badges; the standalone landing has no sidecar to describe the kinds.
registerKinds(BUILTIN_KINDS);
const kindOf = (name: string) => (name.includes("pg") ? "postgres" : name.includes("cosmos") ? "cosmos" : "sql");
const host = (env: string, name: string) => ({ id: `conn:${name}`, name, envId: `env:${env}`, kind: kindOf(name) });
const env = (id: string, name: string, color: string, hosts: string[], readOnly = false): SeekEnv => ({
  id: `env:${id}`, name, color, readOnly, hosts: hosts.map((h) => host(id, h)),
});

// Synthetic names only (no real servers or tenants).
const envs: SeekEnv[] = [
  env("dev", "Dev", "#2f9e44", ["dev-sql-01", "uk-dev-pg"]),
  env("prod", "Prod", "#e03131", ["uk-prod-sql-01", "uk-prod-sql-02", "us-prod-sql-01"], true),
  env("uat", "UAT", "#f08c00", ["uat-sql-01"]),
  env("test", "Test", "#1971c2", ["test-sql-01"]),
  env("staging", "Staging", "#7048e8", ["stg-sql-01", "stg-cosmos"]),
  env("dr", "DR", "#868e96", ["dr-sql-01"]),
  env("sandbox", "Sandbox", "#0c8599", ["sbx-pg-01"]),
];
const params = new URLSearchParams(location.search);
const app = params.get("app");
const state = params.get("state");
if (app) {
  document.getElementById("host")!.remove();
  await mountApp(app);
}
else if (state) mountState(state);
else mountLanding();

/** The real tree beside the landing, on synthetic nodes, with connections in no environment. */
function mountState(name: string) {
  type Conn = [string, string];
  const states: Record<string, { envs: { id: string; name: string; color: string; hosts: Conn[] }[]; loose: Conn[]; expand: string[] }> = {
    flat: {
      envs: [],
      loose: [["orders-sql", "sql"], ["billing-sql", "sql"], ["catalog-cosmos", "cosmos"], ["reports-pg", "postgres"]],
      expand: [],
    },
    mixed: {
      envs: [
        { id: "dev", name: "Dev", color: "#2f9e44", hosts: [["dev-sql-01", "sql"], ["dev-pg-01", "postgres"]] },
        { id: "prod", name: "Prod", color: "#e03131", hosts: [["uk-prod-sql-01", "sql"], ["uk-prod-sql-02", "sql"]] },
      ],
      loose: [["scratch-sql", "sql"], ["catalog-cosmos", "cosmos"]],
      expand: ["env:dev"],
    },
    "empty-env": {
      envs: [{ id: "staging", name: "Staging", color: "#7048e8", hosts: [] }],
      loose: [["orders-sql", "sql"], ["catalog-cosmos", "cosmos"]],
      expand: [],
    },
    // Four made-up engines beside the real four: unregistered kinds get their initial on grey.
    engines: {
      envs: [
        { id: "prod", name: "Prod", color: "#e03131", hosts: [["uk-prod-sql-01", "sql"], ["uk-prod-cosmos", "cosmos"], ["uk-prod-syn", "synapse"], ["uk-prod-pg", "postgres"]] },
        { id: "uat", name: "UAT", color: "#f08c00", hosts: [["uat-mysql", "mysql"], ["uat-ora", "oracle"], ["uat-mongo", "mongo"], ["uat-redis", "redis"]] },
        { id: "test", name: "Test", color: "#1971c2", hosts: [["test-sql-01", "sql"], ["test-redis", "redis"]] },
      ],
      loose: [],
      expand: ["env:prod", "env:uat", "env:test"],
    },
  };
  const state = states[name];
  if (!state) return mountLanding();
  const endpoint = (h: string, kind: string) => (kind === "cosmos" ? `https://${h}.documents.azure.com:443/` : `${h}.example.net`);
  const conn = ([h, kind]: Conn): TreeNode => ({
    id: `conn:${h}`, kind: "connection", label: h, icon: kind, hasChildren: true, actions: [],
    meta: { endpoint: endpoint(h, kind), connectionKind: kind, connectionId: h },
  });
  const nodes: Record<string, TreeNode[]> = {
    "": [
      ...state.envs.map((e): TreeNode => ({
        id: `env:${e.id}`, kind: "environment", label: e.name, icon: "environment", hasChildren: e.hosts.length > 0, actions: [],
        meta: { environmentId: e.id, color: e.color, readOnly: "false", connectionCount: String(e.hosts.length) },
      })),
      ...state.loose.map(conn),
    ],
    ...Object.fromEntries(state.envs.map((e) => [`env:${e.id}`, e.hosts.map(conn)])),
  };
  const looseHosts: SeekHost[] = state.loose.map(([h]) => ({ id: `conn:${h}`, name: h }));
  const index: SeekIndex = {
    envs: state.envs.map((e) => env(e.id, e.name, e.color, e.hosts.map(([h]) => h))),
    hosts: looseHosts,
    usage: { envs: {}, recent: [] },
  };
  const connectionCount = state.loose.length + state.envs.reduce((n, e) => n + e.hosts.length, 0);
  const target = document.getElementById("host")!;
  target.style.height = "100vh";
  const width = Number(params.get("w")) || undefined;
  mount(Preview, { target, props: { nodes, expand: state.expand, index, envCount: state.envs.length, connectionCount, width } });
}

function mountLanding() {
  const none = params.get("envs") === "0";
  const engine = (["connecting", "disconnected"] as const).find((e) => e === params.get("engine")) ?? "connected";
  const index: SeekIndex = none
    ? { envs: [], usage: { envs: {}, recent: [] } }
    : {
        envs,
        usage: { envs: { "env:prod": { last: 50, uses: 40 }, "env:dev": { last: 40, uses: 12 }, "env:uat": { last: 30, uses: 3 } }, last: orders, recent },
      };

  const target = document.getElementById("host")!;
  target.style.height = "100vh";
  const noop = () => {};
  mount(Landing, {
    target,
    props: {
      index,
      envCount: index.envs.length,
      connectionCount: index.envs.reduce((n, e) => n + e.hosts.length, 0),
      version: "0.2.0",
      engine,
      // As in the app: only known once the engine is ready.
      openedMs: engine === "connected" ? 412 : undefined,
      query: params.get("q") ?? "",
      onSeekOpen: noop,
      onSeekQuery: noop,
      onSeekLeave: noop,
      onNewQuery: noop,
      onNewConnection: noop,
      onImport: noop,
      onRestart: noop,
    },
  });
}
