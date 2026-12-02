// The query records come generated from the sidecar (sidecar-types.generated.ts, ADR 0005). The notifications below
// are written field by field in Query/QueryService.cs, not from records, so they are described here by hand.
import type { LabelSegments } from "../app/labels";
import type * as Sidecar from "../sidecar-types.generated";

export interface ResultColumn {
  name: string;
  /** SQL type name; empty for Cosmos. */
  type: string;
}

export type CellValue = string | number | boolean | null | undefined;

/**
 * rolledBack: a read-only environment's guard transaction was still open at the end and was rolled back. committed: a
 * COMMIT or ROLLBACK in the script (or an error) ended it early, so changes may be committed. A result set's truncated:
 * it reached the row limit (Settings) and its remaining rows were not loaded.
 */
export type QuerySummary = Sidecar.QuerySummary;

export interface RowsNotification {
  queryId: string;
  index: number;
  columns?: ResultColumn[];
  rows: CellValue[][];
}

export interface MessageNotification {
  queryId: string;
  kind: "info" | "error";
  text: string;
  elapsedMs: number;
  /** A server error's number (SQL Server: 208 invalid object name, ...). */
  number?: number;
  /** A server error's SQLSTATE (Postgres: 42P01 undefined table, ...). */
  state?: string;
  /** 1-based line of a server error in the text that was sent; absent when it is in another module or unknown. */
  line?: number;
  /** 1-based column on that line (UTF-16 code units), when the server gives an exact position (Postgres). */
  column?: number;
  /** For an error about a name the server could not resolve, what kind of name: classified by the backend (#203). */
  unknown?: UnknownName;
}

/** Mirrors UnknownNames in the sidecar's Model.cs. */
export type UnknownName = "object" | "column" | "procedure" | "function" | "qualifier";

/**
 * What a query tab on its backend offers: databasePicker (a Cosmos tab is bound to its container instead),
 * unknownNameWarnings (underline names the catalog lacks), ddlRefresh (rebuild the catalog after a run that changes objects).
 */
export type QueryCapabilities = Sidecar.QueryCapabilities;

export type QueryLanguage = "sql" | "cosmos" | "pgsql";

/**
 * What a node's query tabs belong to, resolved by the sidecar so the UI never parses node ids. `connection` is the
 * connection's node id; database and container are the node's own; label is the nearest container, database or
 * connection name.
 */
export type QueryScope = Sidecar.QueryScope;

/**
 * How a query tab's connection looks in the tree: its environment (none for a connection in no environment), engine and
 * endpoint. Replaced after every config change (QueryWorkspace.restyle), so open tabs follow a rename or a move.
 */
export interface TabLook {
  /** The environment's node id. */
  envId?: string;
  envName?: string;
  envColor?: string;
  readOnly: boolean;
  /** The connection's engine, for its badge. */
  kind?: string;
  /** The endpoint as the tree draws it. */
  host?: LabelSegments;
}

/** What a query tab runs against, captured when the tab is opened. */
export interface QueryTarget extends TabLook {
  nodeId: string;
  /** Database, container or connection name shown on the tab. */
  label: string;
  connection: string;
  language: QueryLanguage;
  /** From query.template. */
  capabilities: QueryCapabilities;
  /** From query.template. */
  scope: QueryScope;
}
