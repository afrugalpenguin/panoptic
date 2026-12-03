import type { Narrow } from "../narrow";
import type { QueryLanguage, QueryScope } from "../query/types";
import type { RpcClient } from "../rpc";
import type * as Sidecar from "../sidecar-types.generated";
import type { UpdateCheckMode } from "../update-schedule";
import type { TabAction } from "./node-menu";

// The sidecar's JSON types are generated from its C# records (sidecar-types.generated.ts, ADR 0005). These are those
// types as the UI uses them, narrowed where it knows a field's closed set of values.

export type TreeNode = Sidecar.TreeNode;

/** Why a node's children failed to load (docs/explorer-errors.md). */
export type NodeError = Sidecar.NodeError;

/** A registered connection kind ("sql", "cosmos"...): open-ended, described by the sidecar (KindDescription). */
export type ConnectionKind = string;
/** entraKeys: Cosmos, signing in with Entra to fetch the account's read-only key through Azure Resource Manager (#65). */
export type AuthKind = "entra" | "entraKeys" | "sql" | "key" | "windows" | "password" | "certificate" | "awsIam";

/** What the UI shows for a connection kind (backends.describe). */
export type KindDescription = Narrow<Sidecar.KindDescription, { auths: { id: AuthKind; label: string }[] }>;
export type KindBadge = Sidecar.KindBadge;

export type ConnectionConfig = Narrow<Sidecar.ConnectionConfig, { auth: AuthKind }>;
export type EnvironmentConfig = Narrow<Sidecar.EnvironmentConfig, { connections: ConnectionConfig[] }>;
/** connections: those in no environment. */
export type AppConfig = Narrow<Sidecar.AppConfig, { environments: EnvironmentConfig[]; connections: ConnectionConfig[] }>;

/** docs/explorer-ux.md, "Settings". envOrder: environment ids in manual order; empty means order added. */
export type ExplorerSettings = Narrow<Sidecar.ExplorerSettings, { rowFont: "mono" | "ui" }>;
/** docs/query-editor.md, "Settings". keywordCase absent: the language default (lower for T-SQL, upper for Cosmos). */
export type EditorSettings = Narrow<Sidecar.EditorSettings, { keywordCase?: "lower" | "upper" | "preserve" | null }>;
/** tabs.style is a preset's name, possibly a newer version's: query/tab-presentation.ts says what it shows as.
 * lastSeenVersion: the version whose changes the user has been shown (ADR 0013); absent means never recorded. */
export type AppSettings = Narrow<Sidecar.AppSettings, { updateCheck: UpdateCheckMode; explorer: ExplorerSettings; editor: EditorSettings }>;

export type TestConnectionResult = Sidecar.TestConnectionResult;
/** connection.probe (docs/environment-pane.md): reachable with the round trip, unreachable with why, or unknown. */
export type ProbeResult = Narrow<Sidecar.ProbeResult, { status: "reachable" | "unreachable" | "unknown" }>;
export type DeviceCodePrompt = Sidecar.DeviceCodePrompt;
/** connection.server (docs/connection-pane.md): the session, About facts, databases and Needs attention, from the sidecar's cache. */
export type ServerState = Narrow<Sidecar.ServerState, { exceptions: (Sidecar.ServerException & { severity: "warn" | "error" })[] }>;

/** A connection found in SSMS, Azure Data Studio or VS Code. Never includes a password. */
export type ImportCandidate = Narrow<Sidecar.ImportCandidate, { auth: AuthKind }>;
export type ImportSource = Narrow<
  Sidecar.ImportSource,
  { source: "ssms-recent" | "ssms-registered" | "ads" | "vscode"; groups: { name: string; connections: ImportCandidate[] }[] }
>;

/** What a query tab on a node runs against, and the text it opens with. */
export type QueryTemplate = Narrow<Sidecar.QueryTemplateResult, { language: QueryLanguage }>;

export function createApi(rpc: RpcClient) {
  return {
    config: () => rpc.request<AppConfig>("config.get"),
    settings: () => rpc.request<AppSettings>("settings.get"),
    saveSettings: (settings: AppSettings) => rpc.request<AppSettings>("settings.save", settings),
    /** Last time's query tabs (#403), each with what it runs against now; no target when its connection is gone. */
    savedTabs: () => rpc.request<{ tabs: { tab: Sidecar.SavedTab; target?: QueryTemplate | null }[]; problem?: string | null }>("tabs.get"),
    /** False when the setting is off: nothing was written. */
    saveTabs: (tabs: Sidecar.SavedTab[]) => rpc.request<boolean>("tabs.save", { tabs } satisfies Sidecar.SavedTabs),
    saveEnvironment: (env: EnvironmentConfig) => rpc.request<AppConfig>("config.saveEnvironment", env),
    deleteEnvironment: (id: string) => rpc.request<AppConfig>("config.deleteEnvironment", { id }),
    /** environmentId: null puts it in no environment; another one moves it. secret: undefined keeps the stored one, "" clears it. */
    saveConnection: (environmentId: string | null, connection: ConnectionConfig, secret?: string) =>
      rpc.request<AppConfig>("config.saveConnection", { environmentId, connection, secret: secret ?? null }),
    /** Moves a connection, unchanged, into an environment or none (null), before beforeId there; null appends (#63). */
    moveConnection: (connectionId: string, environmentId: string | null, beforeId: string | null) =>
      rpc.request<AppConfig>("config.moveConnection", { connectionId, environmentId, beforeId } satisfies Sidecar.MoveConnectionParams),
    deleteConnection: (id: string) => rpc.request<AppConfig>("config.deleteConnection", { id }),
    /** Undo of a delete: writes back the config from before it; the sidecar kept the deleted connections' secrets. */
    restoreConfig: (config: AppConfig) => rpc.request<AppConfig>("config.restore", config),
    /** A delete stands: drops these deleted connections' secrets. Never touches a connection still in the config. */
    purgeSecrets: (connectionIds: string[]) => rpc.request<boolean>("config.purgeSecrets", { connectionIds }),
    testConnection: (connection: ConnectionConfig, secret?: string, signal?: AbortSignal) =>
      // Sign-in can include an interactive Entra prompt, so allow longer than a normal call.
      rpc.request<TestConnectionResult>("connection.test", { connection, secret: secret ?? null }, 180_000, signal),
    /** Reachability of saved connections, all probed at once; fresh skips the sidecar's 60 s cache (Refresh). */
    probeConnections: (connectionIds: string[], fresh = false, signal?: AbortSignal) =>
      rpc.request<ProbeResult[]>("connection.probe", { connectionIds, fresh }, 10_000, signal),
    /** The connection pane's server state, from the sidecar's cache; refresh describes the server again when a session
     * to it has opened (one query, so a longer timeout). */
    serverState: (connectionId: string, refresh = false) =>
      rpc.request<ServerState>("connection.server", { connectionId, refresh } satisfies Sidecar.ServerParams, refresh ? 40_000 : 10_000),
    scanImports: () => rpc.request<ImportSource[]>("import.scan", undefined, 30_000),
    /** Connections backups (#28): the sidecar reads and writes the file; secrets are never in it. */
    exportBackup: (path: string) => rpc.request<Sidecar.BackupExportResult>("backup.export", { path }),
    readBackup: (path: string) => rpc.request<Sidecar.BackupPreview>("backup.read", { path }),
    importBackup: (path: string, connections: number[]) => rpc.request<Sidecar.BackupImportResult>("backup.import", { path, connections }),
    /** A file the user picked (#25): an exported .regsrvr, a RegSrvr or UserSettings .xml, or a settings.json. */
    scanImportFile: (path: string) => rpc.request<ImportSource>("import.scanFile", { path }, 30_000),
    /** Every place the import looks and its structure, with no values in it (#25). */
    importDiagnostics: () => rpc.request<string>("import.diagnostics", undefined, 30_000),
    // A query can legitimately run for a long time; the user cancels it, so no RPC timeout applies.
    executeQuery: (request: { queryId: string; nodeId: string; text: string; database?: string }) =>
      rpc.request<import("../query/types").QuerySummary>("query.execute", request, 2_147_483_647),
    cancelQuery: (queryId: string) => rpc.request<boolean>("query.cancel", { queryId }),
    /** Save all rows past the row limit (#287): no timeout, as for a run; a large result takes as long as it takes. */
    saveAll: (request: { queryId: string; nodeId: string; text: string; database?: string; path: string; format: "csv" | "json" }) =>
      rpc.request<Sidecar.QuerySaveResult>("query.saveAll", request, 2_147_483_647),
    /** A script action reads the object from the server, which can include a sign-in. */
    queryTemplate: (nodeId: string, action: TabAction) =>
      rpc.request<QueryTemplate>("query.template", { nodeId, action }, 180_000),
    /** The connection, database and container a node's query tabs belong to, and their names. */
    queryScope: (nodeId: string) => rpc.request<QueryScope>("query.scope", { nodeId }),
    /** Context menu labels for every action id a node can carry. */
    actionLabels: () => rpc.request<Record<string, string>>("node.actionLabels"),
    describeBackends: () => rpc.request<KindDescription[]>("backends.describe"),
    /** Runs a node action a backend adds in the sidecar; null text means nothing to copy. */
    invokeNode: (nodeId: string, actionId: string) => rpc.request<{ text?: string | null }>("node.invoke", { nodeId, actionId }),
    /** Aborting `signal` cancels the expand in the sidecar ($/cancelRequest) and rejects with an AbortError. */
    children: (nodeId: string, signal?: AbortSignal) => rpc.request<TreeNode[]>("tree.children", { nodeId }, 180_000, signal),
    /** Answers at once from memory or disk; a fresher catalog arrives as a catalog.updated notification. */
    catalogGet: (nodeId: string, database?: string) =>
      rpc.request<import("../query/catalog.svelte").CatalogNotice>("catalog.get", { nodeId, database: database ?? null }),
    catalogRefresh: (nodeId: string, database?: string) =>
      rpc.request<import("../query/catalog.svelte").CatalogNotice>("catalog.refresh", { nodeId, database: database ?? null }),
  };
}

export type Api = ReturnType<typeof createApi>;
