using Panoptic.Sidecar.Catalog;
using Panoptic.Sidecar.Query;

namespace Panoptic.Sidecar.Backends;

/// <summary>
/// One data source kind (SQL Server, Cosmos). Everything backend-specific lives behind this and
/// <see cref="IQueryBackend"/>: the services and RPC methods only ever reach a backend through
/// <see cref="BackendRegistry"/>, never by type or connection kind.
/// </summary>
public interface IBackend
{
    // --- Tree ----------------------------------------------------------------------------------------

    /// <param name="path">Full node path; segments from <paramref name="start"/> belong to this backend.</param>
    Task<TreeNode[]> ChildrenAsync(ConnectionConfig connection, string? secret, NodePath path, int start, CancellationToken cancellationToken);

    /// <summary>Connects and runs the cheapest possible call. Throws on failure.</summary>
    Task TestAsync(ConnectionConfig connection, string? secret, CancellationToken cancellationToken);

    /// <summary>Drops any cached client for a connection whose settings changed or was removed.</summary>
    void Forget(string connectionId);

    /// <summary>
    /// What the UI shows for connections of <paramref name="kind"/> (one of the kinds this backend is registered
    /// for): labels, badge, auths and optional fields. The auths are also the only ones a connection may be saved or
    /// tested with, whatever the UI sent.
    /// </summary>
    KindDescription Describe(string kind);

    /// <summary>
    /// Pays the driver's one-time start-up (type loading, JIT) so the first expand does not (#185). Run once in the
    /// background after start-up and never awaited by a request; failures are ignored. It must not contact any
    /// server: nothing tells it which servers the user means to use.
    /// </summary>
    Task WarmUpAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    /// <summary>
    /// Where a reachability probe for the connection goes (docs/environment-pane.md): a TCP connect, or an HTTPS HEAD
    /// for an endpoint that is a URL. No sign-in, no query, nothing sent beyond the connect or the HEAD. Null when the
    /// backend cannot tell without signing in (a SQL Server named instance's port), or for an endpoint it cannot read:
    /// the connection then reports unknown. <see cref="ProbeService"/> runs the probe, times it and caches the result.
    /// </summary>
    ProbeTarget? ProbeTarget(ConnectionConfig connection) => null;

    /// <summary>
    /// The connection pane's About card and the server's databases (docs/connection-pane.md, describeServer): a flat
    /// list of labelled facts in display order, and every database with its state, the ones the tree leaves out
    /// included. One round trip where the backend can; the UI renders whatever comes back. Only called once a session
    /// to the connection has opened (<see cref="ServerInfoService"/>), and on Refresh. Null when the backend has nothing
    /// to say: the pane then shows no About card.
    /// </summary>
    Task<ServerDescription?> DescribeServerAsync(ConnectionConfig connection, string? secret, CancellationToken cancellationToken) =>
        Task.FromResult<ServerDescription?>(null);

    // --- Node actions (optional) ---------------------------------------------------------------------
    // A node's action ids come with it from ChildrenAsync. Labels for the shared ones are in Nodes.ActionLabels.
    // Node meta may carry ready-made text for the UI: "dragText", what dragging the node into an editor inserts, and
    // "copyText", what Copy name copies. The UI offers each only on nodes that have it.

    /// <summary>Labels for any action ids this backend adds beyond <see cref="Nodes.ActionLabels"/>.</summary>
    IReadOnlyDictionary<string, string> ActionLabels => Nodes.NoLabels;

    /// <summary>
    /// Performs an action the UI does not perform itself (any the backend adds; none of the built-in backends add one).
    /// Returns the text it produced, which the UI copies; null means nothing to copy.
    /// </summary>
    Task<string?> InvokeAsync(ConnectionConfig connection, string? secret, NodePath path, int start, string actionId, CancellationToken cancellationToken) =>
        Task.FromResult(Nodes.InvokeDefault(actionId));
}

/// <summary>Where a reachability probe goes: a TCP connect to <paramref name="Host"/> and <paramref name="Port"/>.</summary>
/// <param name="Url">Set when the endpoint is a URL: an HTTPS HEAD to it instead, where any answer is reachable.</param>
public sealed record ProbeTarget(string Host, int Port, Uri? Url = null);

/// <summary>
/// A backend that can run queries: the query editor, its templates and its IntelliSense catalog. All or nothing, so a
/// backend that opts in implements every member. For a backend without it, TreeService strips newQuery and selectTop
/// from its nodes and the query and catalog methods refuse.
/// </summary>
public interface IQueryBackend : IBackend
{
    /// <summary>The editor language the UI opens this backend's query tabs in: "sql" (T-SQL), "cosmos" or "pgsql".</summary>
    string EditorLanguage { get; }

    /// <summary>What this backend's query tabs offer (database picker, unknown-name warnings, refresh after DDL).</summary>
    QueryCapabilities Capabilities { get; }

    /// <summary>Text for a query tab opened by a node action: selectTop on a table, view or container (null on any
    /// other node), or empty for newQuery and anything else.</summary>
    string? TemplateFor(NodePath path, string action);

    /// <summary>
    /// The text a node action's query tab opens with (query.template). Only a script action (<see cref="Nodes.ScriptActions"/>)
    /// may contact the server; a backend that puts those on its nodes overrides this.
    /// </summary>
    Task<string?> OpeningTextAsync(ConnectionConfig connection, string? secret, NodePath path, int start, string action, CancellationToken cancellationToken) =>
        Nodes.ScriptActions.Contains(action) ? Task.FromResult(Nodes.InvokeDefault(action)) : Task.FromResult(TemplateFor(path, action));

    /// <summary>
    /// Runs query text, streaming results into <paramref name="sink"/>. The target carries the environment, so the
    /// backend applies the read-only policy its own way (or refuses). Errors the backend reports itself go through
    /// <see cref="IQuerySink.Fail"/>; anything thrown becomes the run's error. Cancellation throws.
    /// </summary>
    Task ExecuteAsync(QueryTarget target, string? secret, string text, IQuerySink sink, CancellationToken cancellationToken);

    /// <summary>A cheap value that changes when the database's objects change. Null when there is no cheap check:
    /// the catalog is then rebuilt once per session.</summary>
    Task<string?> CatalogStampAsync(QueryTarget target, string? secret, CancellationToken cancellationToken);

    Task<DatabaseCatalog> CatalogAsync(QueryTarget target, string? secret, EditorSettings editor, CancellationToken cancellationToken);
}

/// <summary>
/// Where a backend streams a query's results (<see cref="IQueryBackend.ExecuteAsync"/>). The query service behind it owns
/// the run: notifications, row counts, timing, cancellation and the summary.
/// </summary>
public interface IQuerySink
{
    /// <summary>Rows per query.rows notification, and the page size to ask a driver for.</summary>
    int BatchSize { get; }

    /// <summary>
    /// Rows kept per result set (the user's row limit). Past it, a backend stops reading the set, calls
    /// <see cref="Truncated"/>, and moves on to the next set: the rest of the script still runs. Rows sent past it are
    /// dropped anyway.
    /// </summary>
    int MaxRows { get; }

    /// <summary>The set had more rows than <see cref="MaxRows"/>; the rest were not read. Reported once per set.</summary>
    void Truncated(int set);

    /// <summary>Result sets begun so far.</summary>
    int SetCount { get; }

    /// <summary>Starts the next result set and returns its index.</summary>
    int BeginSet();

    /// <summary>Rows already sent for a set.</summary>
    int RowCount(int set);

    /// <summary>Sends a batch of rows (columns on a set's first batch, and again whenever they change) and counts them.</summary>
    void Rows(int set, ResultColumn[]? columns, IReadOnlyList<object?[]> rows);

    /// <summary>A query.message: "info" (PRINT output, rows affected) or "error".</summary>
    void Message(string kind, string text);

    /// <summary>
    /// Records the run's error and reports it as an error message, or as one message per server error when
    /// <paramref name="errors"/> is given.
    /// </summary>
    void Fail(string error, IReadOnlyList<QueryError>? errors = null);

    /// <summary>Read-only guard: the changes were rolled back.</summary>
    void RolledBack();

    /// <summary>Read-only guard: the script ended the guard early, so changes may be committed.</summary>
    void Committed();

    /// <summary>Adds request units to the run's charge (Cosmos). Adding 0 reports a charge of 0.</summary>
    void AddCharge(double charge);
}

public static class Nodes
{
    public static readonly string[] Browse = ["refresh"];
    /// <summary>Connections, databases: can open a query against them.</summary>
    public static readonly string[] Queryable = ["newQuery", "refresh"];
    /// <summary>Tables, views, containers: can also select their first rows.</summary>
    public static readonly string[] Selectable = ["selectTop", "newQuery", "refresh"];
    public static readonly string[] LeafActions = [];
    /// <summary>The object's own SQL, in a new query tab that is not run (#406). The UI knows them by the "script" prefix.</summary>
    public static readonly string[] ScriptActions = ["scriptCreate", "scriptAlter", "scriptDrop", "scriptDropCreate", "scriptExecute"];
    /// <summary>Stored procedures.</summary>
    public static readonly string[] Scriptable = ["newQuery", .. ScriptActions, "refresh"];
    /// <summary>The actions that open a query tab: only offered by an <see cref="IQueryBackend"/>.</summary>
    public static readonly string[] QueryActions = ["selectTop", "newQuery", .. ScriptActions];

    /// <summary>Menu labels for the actions every backend shares (node.actionLabels).</summary>
    public static readonly IReadOnlyDictionary<string, string> ActionLabels = new Dictionary<string, string>
    {
        ["selectTop"] = "Select top 1000",
        ["newQuery"] = "New query",
        ["scriptCreate"] = "Script as CREATE",
        ["scriptAlter"] = "Script as ALTER",
        ["scriptDrop"] = "Script as DROP",
        ["scriptDropCreate"] = "Script as DROP and CREATE",
        ["scriptExecute"] = "Script as EXECUTE",
        ["refresh"] = "Refresh",
    };

    public static readonly IReadOnlyDictionary<string, string> NoLabels = new Dictionary<string, string>();

    /// <summary>An action id this backend does not know.</summary>
    public static string? InvokeDefault(string actionId) =>
        throw new RpcException(RpcException.InvalidParams, $"Unknown action: {actionId}");

    public static TreeNode Folder(NodePath parent, string folder, string label) =>
        new(parent.Child("f", folder).Id, "folder", label, "folder", true, Browse);

    public static TreeNode Branch(NodePath id, string kind, string label, string icon, Dictionary<string, string>? meta = null, string[]? actions = null) =>
        new(id.Id, kind, label, icon, true, actions ?? Browse, meta);

    public static TreeNode Leaf(NodePath id, string kind, string label, string icon, Dictionary<string, string>? meta = null) =>
        new(id.Id, kind, label, icon, false, LeafActions, meta);

    /// <summary>Joins the backend-relative segment types into a key, e.g. "db/f:tables/o".</summary>
    public static string Shape(IReadOnlyList<NodePath.Segment> segments) =>
        string.Join('/', segments.Select(s => s.Type == "f" ? $"f:{s.Value}" : s.Type));
}
