import type { EditorSettings } from "../app/api";
import type { Problem } from "../app/problems";
import type { ChangelogSection, WhatsNewSource } from "../whats-new";
import { CatalogStore, type CatalogNotice } from "./catalog.svelte";
import type { Options } from "./intellisense/engine";
import { findName, lineAt, quotedName, type Found } from "./intellisense/locate";
import type { ModelInfo } from "./intellisense/providers";
import { contextAt, isDdl, lineOffset, nameChains, statementsAtLine, tablesIn, tokenize, type Language } from "./intellisense/scanner";
import type { Suggestion } from "./intellisense/suggest";
import type { SuggestRequest } from "./intellisense/worker";
import { presentTabs, resolveTabStyle, segmentTabs } from "./tab-presentation";
import type { CellValue, MessageNotification, QueryLanguage, QueryScope, QuerySummary, QueryTarget, ResultColumn, RowsNotification, TabLook, UnknownName } from "./types";
import type { QuerySaveResult } from "../sidecar-types.generated";

export interface QueryApi {
  executeQuery: (request: { queryId: string; nodeId: string; text: string; database?: string }) => Promise<QuerySummary>;
  cancelQuery: (queryId: string) => Promise<boolean>;
  catalogGet?: (nodeId: string, database?: string) => Promise<CatalogNotice>;
  catalogRefresh?: (nodeId: string, database?: string) => Promise<CatalogNotice>;
  /** Database names on the connection whose node id is given, for a tab's database picker. */
  databases?: (connectionNodeId: string) => Promise<string[]>;
  /** A "did you mean" for a name error, from the IntelliSense worker's catalogs (docs/query-editor.md, "Error location"). */
  suggest?: (request: SuggestRequest, info: ModelInfo) => Promise<Suggestion | undefined>;
  /** Save all rows (#287): runs the text again in the sidecar, every row of its first result going to the file. */
  saveAll?: (request: { queryId: string; nodeId: string; text: string; database?: string; path: string; format: "csv" | "json" }) => Promise<QuerySaveResult>;
}

/** A row in a query tab's Messages. */
export interface QueryMessage {
  /** Unique across tabs, so the editor can track the row's mark. */
  id: number;
  kind: "info" | "error";
  text: string;
  elapsedMs: number;
  /**
   * Where the editor marks the error and puts the cursor when the row is clicked: the offending name when located,
   * else the start of the reported line. Offsets into the tab's text as it was when the error arrived.
   */
  at?: { start: number; end: number };
  /** at is the offending name, not just its line. */
  located?: boolean;
  /** The suggested name, offered as a quick fix on the mark. */
  fix?: Suggestion;
}

const ENGINE_LANGUAGE: Record<QueryLanguage, Language> = { sql: "tsql", cosmos: "cosmos-sql", pgsql: "pgsql" };
/** A Postgres name, dotted and "quoted" parts included, or any other run of word characters: what an error marks. */
const PG_TOKEN = /^(?:"(?:[^"]|"")*"|[\p{L}_][\p{L}\p{N}_$]*)(?:\.(?:"(?:[^"]|"")*"|[\p{L}_][\p{L}\p{N}_$]*))*|^\w+/u;
let nextMessageId = 0;

const lookKey = (l: TabLook) => JSON.stringify([l.envId, l.envName, l.envColor, l.readOnly, l.kind, l.host]);

/**
 * The connection part of a node id (env:x/conn:y) and its database and Cosmos container segments, decoded. Only for
 * targets without a sidecar-resolved scope (QueryTarget.scope); the app passes the sidecar's.
 */

/**
 * One result set. Rows live in a plain array (100k rows must not be made reactive); `count`
 * changes as batches arrive and is what the grid redraws on.
 */
export class ResultSet {
  columns = $state.raw<ResultColumn[]>([]);
  rows: CellValue[][] = [];
  count = $state(0);
}

export class QueryTab {
  readonly id = crypto.randomUUID();
  readonly kind = "query" as const;
  /** Undefined for an unconnected "Query N" tab until its picker connects it (docs/query-editor.md). */
  target = $state<QueryTarget>();
  title = $state("");
  /** Set on connecting, unique among tabs: tells two tabs on one database apart. */
  counter = $state(0);
  #text = $state("");
  /** The editor showing the tab, if any: its text is read from Monaco when needed, never copied per keystroke (#201). */
  #editor: EditorText | undefined;
  /** Bumped on every edit, so anything derived from text still follows typing. */
  #edits = $state(0);
  /** Restored at start and not shown since (#403): a title and text only, with no editor, catalog or database list. */
  asleep = $state(false);
  running = $state(false);
  /** Save all rows is running again for this tab (#287); saveId cancels it. */
  saving = $state(false);
  saveId = "";
  /** When the running Save all rows began, for its elapsed timer (#349). */
  saveStartedAt = $state(0);
  startedAt = $state(0);
  queryId = "";
  results = $state.raw<ResultSet[]>([]);
  messages = $state<QueryMessage[]>([]);
  /** The text the last run sent and where it starts in text (a selection's offset, else 0), to place its errors. */
  runText = "";
  runOffset = 0;
  /** Set to move the editor's cursor to a message's mark; seq makes a repeated click count. */
  reveal = $state<{ id: number; seq: number }>();
  summary = $state.raw<QuerySummary>();
  error = $state<string>();
  /** Selected result tab: an index into results, or -1 for Messages. */
  view = $state(0);
  /** The database picker's choice when it differs from the node's own database. */
  database = $state<string>();
  /** Databases on the tab's connection, for the picker (SQL tabs only). */
  databases = $state.raw<string[]>([]);
  /** Why the database list could not be loaded, when it could not (#197). */
  databasesError = $state<string>();
  /** Which catalog completions read (docs/query-editor.md). */
  catalogKey = $state<string>();
  catalogError = $state<string>();

  constructor(target: QueryTarget | undefined, text: string, title: string) {
    this.target = target;
    this.text = text;
    this.title = title;
  }

  /** The tab's script: the editor's current text while one shows the tab. */
  get text(): string {
    void this.#edits;
    return this.#editor?.read() ?? this.#text;
  }

  set text(value: string) {
    if (this.#editor) this.#editor.write(value);
    else this.#text = value;
  }

  /** An editor shows the tab, or (undefined) no longer does: the tab keeps its last text. */
  attach(editor: EditorText | undefined): void {
    if (!editor && this.#editor) this.#text = this.#editor.read();
    this.#editor = editor;
  }

  /** The editor's text changed. */
  edited(): void {
    this.#edits++;
  }

  /** Changes with anything that is kept for the next start, without reading the text. */
  get keepKey(): string {
    return JSON.stringify([this.id, this.#edits, this.title, this.target?.nodeId, this.database]);
  }
}

/** How a tab reaches the text of the editor showing it. */
export interface EditorText {
  read(): string;
  write(text: string): void;
}

/** The release notes tab (ADR 0013). A singleton: there is only ever one, with this id. */
export class WhatsNewTab {
  readonly kind = "whats-new" as const;
  readonly id = "whats-new";
  readonly title = "What's new";
  sections = $state.raw<ChangelogSection[]>([]);
  opened = $state<WhatsNewSource>("launch");

  constructor(sections: ChangelogSection[], opened: WhatsNewSource) {
    this.show(sections, opened);
  }

  show(sections: ChangelogSection[], opened: WhatsNewSource): void {
    this.sections = sections;
    this.opened = opened;
  }
}

/** Explorer errors in full (docs/explorer-errors.md). A singleton like What's new. */
export class ProblemsTab {
  readonly kind = "problems" as const;
  readonly id = "problems";
  entries = $state.raw<Problem[]>([]);
  /** The entry to scroll to, and a counter so asking for the same one again scrolls again. */
  focus = $state<{ nodeId: string; seq: number }>();
  readonly title = $derived(`Problems (${this.entries.length})`);
}

export type WorkspaceTab = QueryTab | WhatsNewTab | ProblemsTab;

/**
 * Open workspace tabs, the one in front, and routing of streamed results to whichever query tab asked
 * for them. Query logic only ever touches query tabs.
 */
export class QueryWorkspace {
  tabs = $state<WorkspaceTab[]>([]);
  #activeId = $state<string>();
  /** Environment node ids in the tree's order, which the tab strip's segments follow. */
  envOrder = $state.raw<string[]>([]);
  /** tabs.style as stored (docs/plans/querytabs.md, "Settings"). */
  tabStyle = $state<string>();
  readonly tabSpec = $derived(resolveTabStyle(this.tabStyle));
  /** How each connected query tab reads, by tab id (docs/plans/querytabs.md). */
  readonly presentations = $derived(
    presentTabs(
      this.tabs.flatMap((t) => {
        if (t.kind !== "query" || !t.target) return [];
        const { label, connection, envId, envName, envColor, kind = "", host = { prefix: "", core: connection, suffix: "" } } = t.target;
        return [{ id: t.id, title: label, counter: t.counter, envId, envName, envColor, kind, host }];
      }),
      this.tabSpec,
    ),
  );
  /** The tab strip, left to right. */
  readonly segments = $derived(segmentTabs(this.tabs.map((t) => t.id), this.presentations, this.envOrder, this.tabSpec.grouped));
  private readonly byQuery = new Map<string, QueryTab>();
  private connected = 0;
  private unconnected = 0;

  constructor(private readonly api: QueryApi) {}

  readonly catalogs = new CatalogStore();
  editor = $state<EditorSettings>({ intellisense: true, catalogSampleDocs: 50, autoRefreshOnDdl: true, warnUnknownNames: true, maxRows: 100_000 });
  /** Catalog keys of the databases known on each connection: connection node id, then lower-cased database name. */
  private readonly databaseKeys = new Map<string, Record<string, string>>();
  private readonly fetching = new Set<string>();

  /** The tab in front; undefined with no tabs, or only restored ones nobody has chosen yet. */
  get activeId(): string | undefined {
    return this.#activeId;
  }

  set activeId(id: string | undefined) {
    this.#activeId = id;
    const tab = this.active;
    if (tab?.kind !== "query" || !tab.asleep) return;
    tab.asleep = false;
    void this.loadCatalog(tab);
    void this.loadDatabases(tab);
  }

  /** Changes when the query tabs kept for the next start do (#403). */
  get keepKey(): string {
    return this.tabs.map((t) => (t.kind === "query" ? t.keepKey : "")).join("");
  }

  /**
   * Last time's tabs (#403), before any opened meanwhile. None is brought to the front, and each stays asleep until it
   * is, so twenty of them cost a strip and their text, not twenty editors and forty requests.
   */
  restore(saved: { title: string; text: string; target?: QueryTarget; database?: string }[]): void {
    const tabs = saved.map((s) => {
      const tab = new QueryTab(s.target, s.text, s.title);
      tab.asleep = true;
      if (s.target) {
        tab.database = s.database;
        tab.counter = ++this.connected;
      } else this.unconnected = Math.max(this.unconnected, Number(/^Query (\d+)$/.exec(s.title)?.[1] ?? 0));
      return tab;
    });
    this.tabs.unshift(...tabs);
  }

  get active(): WorkspaceTab | undefined {
    return this.tabs.find((t) => t.id === this.activeId);
  }

  open(target: QueryTarget, text: string): QueryTab {
    this.tabs.push(new QueryTab(target, text, target.label));
    const tab = this.tabs[this.tabs.length - 1] as QueryTab;
    tab.counter = ++this.connected;
    this.activeId = tab.id;
    void this.loadCatalog(tab);
    void this.loadDatabases(tab);
    return tab;
  }

  /** New query with nothing chosen: a "Query N" tab with no connection. No catalog or database load until connect. */
  openUnconnected(): QueryTab {
    this.tabs.push(new QueryTab(undefined, "", `Query ${++this.unconnected}`));
    const tab = this.tabs[this.tabs.length - 1] as QueryTab;
    this.activeId = tab.id;
    return tab;
  }

  /** The picker's choice: the tab keeps its text, is named by its target from now on, and loads what a connected tab loads on open. */
  connect(tab: QueryTab, target: QueryTarget): void {
    tab.target = target;
    tab.counter = ++this.connected;
    void this.loadCatalog(tab);
    void this.loadDatabases(tab);
  }

  /**
   * After a config change: each open tab takes its connection's current look and read-only flag, since a connection
   * can move while tabs are open and the engine decides read-only from where it is now. look returns
   * undefined for a connection it does not know (removed), whose tabs keep what they had.
   */
  restyle(look: (connection: string) => TabLook | undefined): void {
    for (const t of this.tabs) {
      if (t.kind !== "query" || !t.target) continue;
      const now = look(this.scopeOf(t.target).connection);
      if (now && lookKey(now) !== lookKey(t.target)) t.target = { ...t.target, ...now };
    }
  }

  /** The tree's environment order; called on every tree change, so an unchanged order must not redraw the strip. */
  setEnvOrder(order: string[]): void {
    // Empty while the tree reloads its root.
    if (order.length > 0 && order.join("\n") !== this.envOrder.join("\n")) this.envOrder = order;
  }

  /** The tab's connection, database and container, as the sidecar resolved them. */
  private scopeOf(target: QueryTarget): QueryScope {
    return target.scope;
  }

  /** The database the tab runs against: the picker's choice, else the node's own (undefined: the connection default). */
  databaseOf(tab: QueryTab): string | undefined {
    return tab.database ?? this.nodeDatabaseOf(tab);
  }

  /** The database of the node the tab was opened on; undefined for a connection, which runs in its default. */
  nodeDatabaseOf(tab: QueryTab): string | undefined {
    return (tab.target && this.scopeOf(tab.target).database) ?? undefined;
  }

  /** The picker's choice; "" is "(connection default)", which drops the choice. */
  setDatabase(tab: QueryTab, database: string): void {
    if (!tab.target) return;
    tab.database = database === "" || database === this.scopeOf(tab.target).database ? undefined : database;
    tab.catalogKey = undefined;
    void this.loadCatalog(tab);
  }

  private remember(tab: QueryTab, database: string | undefined, key: string): void {
    if (!database || !tab.target) return;
    const connection = this.scopeOf(tab.target).connection;
    this.databaseKeys.set(connection, { ...this.databaseKeys.get(connection), [database.toLowerCase()]: key });
  }

  private async loadCatalog(tab: QueryTab): Promise<void> {
    if (!this.api.catalogGet || !this.editor.intellisense || !tab.target) return;
    tab.catalogError = undefined;
    try {
      const result = await this.api.catalogGet(tab.target.nodeId, tab.database);
      this.catalogs.apply(result);
      tab.catalogKey = result.key;
      this.remember(tab, this.databaseOf(tab), result.key);
    } catch (e) {
      tab.catalogError = e instanceof Error ? e.message : String(e);
    }
  }

  private async loadDatabases(tab: QueryTab): Promise<void> {
    if (!this.api.databases || !tab.target?.capabilities.databasePicker) return;
    try {
      tab.databases = await this.api.databases(this.scopeOf(tab.target).connection);
      tab.databasesError = undefined;
    } catch (e) {
      tab.databases = [];
      tab.databasesError = e instanceof Error ? e.message : String(e);
    }
  }

  /** A database named in the text (USE x, x.schema.) has no catalog yet: fetch it once, in the background. */
  private async fetchDatabase(tab: QueryTab, database: string): Promise<void> {
    if (!tab.target) return;
    const connection = this.scopeOf(tab.target).connection;
    const marker = `${connection}|${database.toLowerCase()}`;
    if (!this.api.catalogGet || this.databaseKeys.get(connection)?.[database.toLowerCase()] || this.fetching.has(marker)) return;
    this.fetching.add(marker);
    try {
      const result = await this.api.catalogGet(tab.target.nodeId, database);
      this.catalogs.apply(result);
      this.remember(tab, database, result.key);
    } catch {
      // The request failed (a timeout, the sidecar stopping): not remembered, so the next mention asks again. A name
      // that is not a database does not land here: it gets a key now and an error state later (see forgetFailed).
    } finally {
      this.fetching.delete(marker);
    }
  }

  /** What the tab's editor completes against; undefined when IntelliSense is off. Read on every request. */
  intellisense(tab: QueryTab): () => ModelInfo | undefined {
    return () => {
      if (!this.editor.intellisense || !tab.target) return undefined;
      const parts = this.scopeOf(tab.target);
      const databases = this.databaseKeys.get(parts.connection) ?? {};
      const keys = [...new Set([tab.catalogKey, ...Object.values(databases)])].filter((k): k is string => !!k);
      const options: Options = { language: ENGINE_LANGUAGE[tab.target.language] };
      if (this.editor.keywordCase) options.keywordCase = this.editor.keywordCase;
      if (parts.container) options.container = parts.container;
      return {
        enabled: true,
        options,
        keys: { current: tab.catalogKey, databases },
        catalogs: keys.map((key) => {
          const entry = this.catalogs.get(key);
          return { key, catalog: entry?.catalog, version: entry?.version ?? 0 };
        }),
        warnUnknownNames: this.editor.warnUnknownNames && tab.target.capabilities.unknownNameWarnings,
        onMissing: (database) => void this.fetchDatabase(tab, database),
      };
    };
  }

  intellisenseStatus(tab: QueryTab): { text: string; title?: string } {
    if (!this.editor.intellisense) return { text: "IntelliSense: off" };
    if (!tab.target) return { text: "IntelliSense: off until connected" };
    if (tab.catalogError) return { text: "IntelliSense: error", title: tab.catalogError };
    const entry = tab.catalogKey ? this.catalogs.get(tab.catalogKey) : undefined;
    if (!entry) return { text: "IntelliSense: building" };
    return entry.state === "error" ? { text: "IntelliSense: error", title: entry.message } : { text: `IntelliSense: ${entry.state}` };
  }

  /**
   * A database named in the text whose catalog failed to load (most often a name that is not a database: an alias,
   * a CTE or a typo) stays remembered so it is not asked for on every keystroke. This forgets those on a connection,
   * or just the one database, so the next mention asks again: the database may exist now.
   */
  private forgetFailed(connection: string, database?: string): void {
    const keys = this.databaseKeys.get(connection);
    if (!keys) return;
    const failed = ([name, key]: [string, string]) =>
      this.catalogs.get(key)?.state === "error" && (database === undefined || name === database.toLowerCase());
    this.databaseKeys.set(connection, Object.fromEntries(Object.entries(keys).filter((e) => !failed(e))));
  }

  /** Explorer refresh on a connection or database (its query.scope): rebuild the catalogs of query tabs open against it. */
  refreshForScope(node: QueryScope): void {
    this.forgetFailed(node.connection, node.database ?? undefined);
    for (const t of this.tabs) {
      if (t.kind !== "query" || t.asleep || !t.target || this.scopeOf(t.target).connection !== node.connection) continue;
      if (node.database == null || node.database.toLowerCase() === this.databaseOf(t)?.toLowerCase()) this.refreshCatalog(t);
    }
  }

  /** Refresh IntelliSense: rebuilds the tab's catalog whatever its stamp says. */
  refreshCatalog(tab: QueryTab): void {
    if (!this.api.catalogRefresh || !this.editor.intellisense || !tab.target) return;
    this.api.catalogRefresh(tab.target.nodeId, tab.database).then(
      (r) => this.catalogs.apply(r),
      () => {},
    );
  }

  /** Opens the What's new tab, or focuses and refreshes it if it is already open. */
  openWhatsNew(sections: ChangelogSection[], opened: WhatsNewSource): WhatsNewTab {
    let tab = this.tabs.find((t): t is WhatsNewTab => t.kind === "whats-new");
    if (tab) tab.show(sections, opened);
    else {
      this.tabs.push(new WhatsNewTab(sections, opened));
      tab = this.tabs[this.tabs.length - 1] as WhatsNewTab;
    }
    this.activeId = tab.id;
    return tab;
  }

  /** Updates the Problems tab's entries if it is open; closing it loses nothing, the tree holds the errors. */
  setProblems(entries: Problem[]): void {
    const tab = this.tabs.find((t): t is ProblemsTab => t.kind === "problems");
    if (tab) tab.entries = entries;
  }

  /** Opens or focuses the Problems tab, scrolled to one node's entry when given. */
  openProblems(entries: Problem[], nodeId?: string): ProblemsTab {
    let tab = this.tabs.find((t): t is ProblemsTab => t.kind === "problems");
    if (!tab) {
      this.tabs.push(new ProblemsTab());
      tab = this.tabs[this.tabs.length - 1] as ProblemsTab;
    }
    tab.entries = entries;
    if (nodeId !== undefined) tab.focus = { nodeId, seq: (tab.focus?.seq ?? 0) + 1 };
    this.activeId = tab.id;
    return tab;
  }

  close(id: string): void {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    // The tab shown next is the one beside it in the strip, which is not in open order.
    const strip = this.segments.flatMap((s) => s.tabIds);
    const at = strip.indexOf(id);
    const [tab] = this.tabs.splice(index, 1);
    // The tab is gone, so there is nowhere to show a failed cancel (usually the engine stopping, which the status
    // bar already says); it must not surface as an unhandled rejection (#197).
    if (tab.kind === "query" && tab.running) this.cancel(tab).catch((e) => console.warn("Cancelling a closed tab's query failed:", e));
    if (this.activeId === id) this.activeId = strip[at + 1] ?? strip[at - 1];
  }

  /** Runs the tab's text, or only `selection` (which starts at `offset` in it) when the user has selected some. Never throws. */
  async run(tab: QueryTab, selection?: string, offset = 0): Promise<void> {
    if (tab.running || !tab.target) return;
    const text = selection?.trim() ? selection : tab.text;
    if (!text.trim()) return;
    tab.runText = text;
    tab.runOffset = text === selection ? offset : 0;

    tab.queryId = crypto.randomUUID();
    this.byQuery.set(tab.queryId, tab);
    tab.results = [];
    tab.messages = [];
    tab.summary = undefined;
    tab.error = undefined;
    tab.view = 0;
    tab.startedAt = Date.now();
    tab.running = true;
    try {
      tab.summary = await this.api.executeQuery({ queryId: tab.queryId, nodeId: tab.target.nodeId, text, database: tab.database });
      if (this.editor.autoRefreshOnDdl && tab.target.capabilities.ddlRefresh && isDdl(text, ENGINE_LANGUAGE[tab.target.language])) {
        this.forgetFailed(this.scopeOf(tab.target).connection);
        this.refreshCatalog(tab);
      }
      tab.error = tab.summary.error ?? undefined;
      if (tab.error && tab.results.length === 0) tab.view = -1;
    } catch (e) {
      tab.error = e instanceof Error ? e.message : String(e);
      tab.view = -1;
    } finally {
      tab.running = false;
      this.byQuery.delete(tab.queryId);
    }
  }

  async cancel(tab: QueryTab): Promise<void> {
    if (tab.running && tab.queryId) await this.api.cancelQuery(tab.queryId);
    else if (tab.saving && tab.saveId) await this.api.cancelQuery(tab.saveId);
  }

  /**
   * Save all rows past the row limit (#287): the sidecar runs the last run's text again (a lone SELECT only) and writes
   * every row of its first result to the file. The outcome goes to the tab's Messages.
   */
  async saveAll(tab: QueryTab, path: string, format: "csv" | "json"): Promise<void> {
    if (!this.api.saveAll || !tab.target || tab.running || tab.saving || !tab.runText.trim()) return;
    tab.saving = true;
    tab.saveId = crypto.randomUUID();
    const started = (tab.saveStartedAt = Date.now());
    const say = (kind: "info" | "error", text: string) =>
      (tab.messages = [...tab.messages, { id: ++nextMessageId, kind, text, elapsedMs: Date.now() - started }]);
    try {
      const r = await this.api.saveAll({ queryId: tab.saveId, nodeId: tab.target.nodeId, text: tab.runText, database: tab.database, path, format });
      const file = path.split(/[\\/]/).pop();
      if (r.cancelled) say("info", "Save cancelled; no file was written.");
      else if (r.error) say("error", r.error);
      else say("info", `Saved ${r.rows.toLocaleString("en-GB")} row${r.rows === 1 ? "" : "s"} to ${file}.${r.note ? ` ${r.note}` : ""}`);
    } catch (e) {
      say("error", `Save failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      tab.saving = false;
      tab.saveId = "";
    }
  }

  /** Feed for query.rows, query.message and catalog.* notifications from the sidecar. */
  handle(method: string, params: unknown): void {
    if (method.startsWith("catalog.")) this.catalogs.handle(method, params);
    else if (method === "query.rows") {
      const p = params as RowsNotification;
      const tab = this.byQuery.get(p.queryId);
      if (!tab) return;
      let set = tab.results[p.index];
      if (!set) {
        set = new ResultSet();
        tab.results = [...tab.results, set];
      }
      if (p.columns) set.columns = p.columns;
      for (const row of p.rows) set.rows.push(row);
      set.count = set.rows.length;
    } else if (method === "query.message") {
      const p = params as MessageNotification;
      const tab = this.byQuery.get(p.queryId);
      if (tab) this.addMessage(tab, p);
    }
  }

  /** Moves the tab's editor cursor to the message's mark. */
  reveal(tab: QueryTab, message: QueryMessage): void {
    tab.reveal = { id: message.id, seq: (tab.reveal?.seq ?? 0) + 1 };
  }

  private addMessage(tab: QueryTab, p: MessageNotification): void {
    const message: QueryMessage = { id: ++nextMessageId, kind: p.kind, text: p.text, elapsedMs: p.elapsedMs };
    if (p.kind === "error" && p.line !== undefined && tab.target?.language === "pgsql") this.placeAt(tab, message, p.line, p.column);
    const found = p.kind === "error" && p.line !== undefined && tab.target?.language === "sql" ? this.place(tab, message, p.line, p.unknown) : undefined;
    // The pushed row is a reactive proxy; a suggestion arriving later must update that, not the plain object.
    const row = tab.messages[tab.messages.push(message) - 1];
    if (found && p.unknown && p.line !== undefined) void this.suggestFor(tab, row, p.unknown, p.line, found);
    if (message.located && p.unknown && p.line !== undefined && tab.target?.language === "pgsql")
      void this.suggestForPostgres(tab, row, p.unknown, p.line, message.at!.start - tab.runOffset);
  }

  /**
   * Points an error that has a script line at its name (docs/query-editor.md, "Error location"), or at the start of
   * the line when the name is not found exactly once, and rewrites the line in its text to the editor's. Returns the
   * name when found.
   */
  private place(tab: QueryTab, message: QueryMessage, line: number, unknown?: UnknownName): Found | undefined {
    const run = tab.runText;
    // Typed over while it ran: the offsets would point at the wrong text, so leave the message as the server sent it.
    if (tab.text.slice(tab.runOffset, tab.runOffset + run.length) !== run) return undefined;
    const before = lineAt(tab.text, tab.runOffset) - 1;
    const prefix = `Line ${line}: `;
    const body = message.text.startsWith(prefix) ? message.text.slice(prefix.length) : message.text;
    const name = unknown ? quotedName(body) : undefined;
    const found = name ? findName(run, line, name, unknown!) : undefined;

    if (!found) {
      const start = lineOffset(run, line);
      if (start === undefined) return undefined;
      const first = tab.runOffset + start + (/^[ \t]*/.exec(run.slice(start))?.[0].length ?? 0);
      message.at = { start: first, end: first };
      message.located = false;
      if (body !== message.text) message.text = `Line ${before + line}: ${body}`;
      return undefined;
    }
    message.at = { start: tab.runOffset + found.start, end: tab.runOffset + found.end };
    message.located = true;
    const where = found.line === line ? "" : ` (statement starts at line ${before + line})`;
    message.text = `Line ${before + found.line}: ${body.replace(/\.$/, "")}${where}.`;
    return found;
  }

  /**
   * Points an error the server positioned exactly (Postgres) at the name or token there, with no token finder; one
   * with a line only at the start of that line. Rewrites the line in its text to the editor's, like place().
   */
  private placeAt(tab: QueryTab, message: QueryMessage, line: number, column?: number): void {
    const run = tab.runText;
    if (tab.text.slice(tab.runOffset, tab.runOffset + run.length) !== run) return;
    const start = lineOffset(run, line);
    if (start === undefined) return;
    const prefix = `Line ${line}: `;
    if (message.text.startsWith(prefix)) message.text = `Line ${lineAt(tab.text, tab.runOffset) - 1 + line}: ${message.text.slice(prefix.length)}`;
    if (column === undefined) {
      const first = tab.runOffset + start + (/^[ \t]*/.exec(run.slice(start))?.[0].length ?? 0);
      message.at = { start: first, end: first };
      message.located = false;
      return;
    }
    const at = Math.min(start + column - 1, run.length);
    const token = PG_TOKEN.exec(run.slice(at))?.[0] ?? run.slice(at, at + 1).replace(/\s/, "");
    message.at = { start: tab.runOffset + at, end: tab.runOffset + at + token.length };
    message.located = true;
  }

  /** Asks the worker for the closest catalog name and, if there is one, appends it to the row and offers it as a fix. */
  private async suggestFor(tab: QueryTab, row: QueryMessage, unknown: UnknownName, line: number, found: Found): Promise<void> {
    const info = this.intellisense(tab)();
    // A qualifier is found in the script but has nothing to suggest.
    if (!this.api.suggest || !info || unknown === "qualifier") return;
    const run = tab.runText;
    const parts = found.chain.parts;
    let request: SuggestRequest;
    if (unknown === "column") {
      const statement = statementsAtLine(run, line)!;
      request = { unknown, parts: parts.slice(-1), tables: tablesIn(run, statement.start, statement.end) };
      if (parts.length >= 2) request.qualifier = parts[parts.length - 2];
    } else request = { unknown, parts, tables: [] };
    const useDatabase = contextAt(run, found.start, "tsql").useDatabase;
    if (useDatabase) request.useDatabase = useDatabase;
    await this.applySuggestion(tab, row, request, info);
  }

  /**
   * The same for a Postgres error, from the dotted name written at the server's position (at, in the run text): the
   * table, the column with its qualifier and the statement's tables, or the function.
   */
  private async suggestForPostgres(tab: QueryTab, row: QueryMessage, unknown: UnknownName, line: number, at: number): Promise<void> {
    const info = this.intellisense(tab)();
    if (!this.api.suggest || !info) return;
    const run = tab.runText;
    const statement = statementsAtLine(run, line, "pgsql");
    if (!statement) return;
    const tokens = tokenize(run, "pgsql", statement.start, statement.end).filter((t) => t.type !== "comment");
    const parts = nameChains(tokens).find((c) => c.tokens[0].start === at)?.parts;
    if (!parts) return;
    const request: SuggestRequest = { unknown, language: "pgsql", parts, tables: [] };
    if (unknown === "column") {
      request.parts = parts.slice(-1);
      if (parts.length >= 2) request.qualifier = parts[parts.length - 2];
      request.tables = tablesIn(run, statement.start, statement.end, "pgsql");
    }
    await this.applySuggestion(tab, row, request, info);
  }

  private async applySuggestion(tab: QueryTab, row: QueryMessage, request: SuggestRequest, info: ModelInfo): Promise<void> {
    const queryId = tab.queryId;
    const suggestion = await this.api.suggest!(request, info);
    if (!suggestion || tab.queryId !== queryId) return;
    // Postgres messages carry no full stop of their own.
    row.text = `${row.text.endsWith(".") ? row.text : row.text + "."} Did you mean ${suggestion.label}?`;
    row.fix = suggestion;
  }
}
