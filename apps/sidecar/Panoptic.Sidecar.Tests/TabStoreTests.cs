using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Panoptic.Sidecar.Backends;

namespace Panoptic.Sidecar.Tests;

/// <summary>Open query tabs kept for the next start (#403), through tabs.get, tabs.save and the setting that turns them off.</summary>
public sealed class TabStoreTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"panoptic-test-{Guid.NewGuid():N}");
    private string StorePath => Path.Combine(_dir, "store.bin");
    private string TabsPath => TabStore.PathFor(StorePath);

    private static readonly ConnectionConfig Orders = new("c1", "Fabrikam orders", "sql", "orders.fabrikam.test", AuthKinds.Sql, User: "reader");
    private static readonly SavedTab OnSales = new("dbo.Orders", "SELECT 'sentinel-text'", "conn:c1/db:Sales/f:tables/o:dbo%1FOrders", "Reporting");
    private static readonly SavedTab Unconnected = new("Query 2", "SELECT 2");

    public void Dispose()
    {
        if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true);
    }

    /// <summary>A sidecar as it starts: everything read from disk again.</summary>
    private (Func<string, object?, Task<JsonElement>> Call, ConfigStore Store) Start()
    {
        var store = new ConfigStore(StorePath);
        if (store.Config.Environments.Count == 0)
        {
            store.SaveEnvironment(new EnvironmentConfig("prod", "Prod", "#000", true, []));
            store.SaveConnection("prod", Orders, null);
        }
        var tree = new TreeService(store, BackendRegistry.Create(new Credentials(_ => { })));
        var sidecar = new JsonRpcDispatcher(Methods.Create(new SidecarInfo(1, "0.1.0", "test"), store, tree, tabs: new TabStore(TabsPath)));
        return (async (method, p) =>
        {
            var request = JsonSerializer.Serialize(new { jsonrpc = "2.0", id = 1, method, @params = p }, new JsonSerializerOptions(JsonSerializerDefaults.Web));
            return JsonDocument.Parse((await sidecar.HandleAsync(request))!).RootElement;
        }, store);
    }

    private static object Tabs(params SavedTab[] tabs) => new { tabs };

    private static JsonElement[] Restored(JsonElement response) => [.. response.GetProperty("result").GetProperty("tabs").EnumerateArray()];

    private static bool Failed(JsonElement response) => response.TryGetProperty("error", out _);

    [Fact]
    public async Task Tabs_come_back_in_order_with_what_they_run_against()
    {
        var (call, _) = Start();
        Assert.True((await call("tabs.save", Tabs(OnSales, Unconnected))).GetProperty("result").GetBoolean());

        var tabs = Restored(await Start().Call("tabs.get", null));

        Assert.Equal(["dbo.Orders", "Query 2"], tabs.Select(t => t.GetProperty("tab").GetProperty("title").GetString()));
        Assert.Equal("SELECT 'sentinel-text'", tabs[0].GetProperty("tab").GetProperty("text").GetString());
        Assert.Equal("Reporting", tabs[0].GetProperty("tab").GetProperty("database").GetString());
        var target = tabs[0].GetProperty("target");
        Assert.Equal("sql", target.GetProperty("language").GetString());
        Assert.Equal("conn:c1", target.GetProperty("scope").GetProperty("connection").GetString());
        Assert.Equal("Sales", target.GetProperty("scope").GetProperty("database").GetString());
        Assert.True(target.GetProperty("capabilities").GetProperty("databasePicker").GetBoolean());
        Assert.False(tabs[1].TryGetProperty("target", out _));
    }

    [Fact]
    public async Task Nothing_saved_is_no_tabs_and_no_problem()
    {
        var result = (await Start().Call("tabs.get", null)).GetProperty("result");

        Assert.Equal(0, result.GetProperty("tabs").GetArrayLength());
        Assert.False(result.TryGetProperty("problem", out _));
    }

    [Theory]
    [InlineData("conn:gone/db:Sales")]
    [InlineData("env:prod")]
    [InlineData("not a node id")]
    public async Task A_tab_whose_connection_is_gone_keeps_its_text(string nodeId)
    {
        await Start().Call("tabs.save", Tabs(OnSales with { NodeId = nodeId }, OnSales));

        var tabs = Restored(await Start().Call("tabs.get", null));

        Assert.Equal("SELECT 'sentinel-text'", tabs[0].GetProperty("tab").GetProperty("text").GetString());
        Assert.False(tabs[0].TryGetProperty("target", out _));
        Assert.True(tabs[1].TryGetProperty("target", out _));
    }

    [Fact]
    public async Task The_file_holds_no_readable_text()
    {
        await Start().Call("tabs.save", Tabs(OnSales));

        var bytes = File.ReadAllBytes(TabsPath);
        Assert.Equal(-1, bytes.AsSpan().IndexOf("sentinel-text"u8));
        Assert.Equal(-1, bytes.AsSpan().IndexOf(Encoding.Unicode.GetBytes("sentinel-text")));
    }

    [Fact]
    public async Task A_damaged_file_is_moved_aside_and_reported_and_saving_works_again()
    {
        Directory.CreateDirectory(_dir);
        File.WriteAllText(TabsPath, "garbage");
        var (call, _) = Start();

        var result = (await call("tabs.get", null)).GetProperty("result");

        Assert.Equal(0, result.GetProperty("tabs").GetArrayLength());
        Assert.Contains(TabsPath + ".corrupt", result.GetProperty("problem").GetString());
        Assert.Equal("garbage", File.ReadAllText(TabsPath + ".corrupt"));
        await call("tabs.save", Tabs(OnSales));
        Assert.Single(Restored(await Start().Call("tabs.get", null)));
    }

    [Fact]
    public async Task A_file_in_use_is_an_error_and_is_left_alone()
    {
        await Start().Call("tabs.save", Tabs(OnSales));
        using (new FileStream(TabsPath, FileMode.Open, FileAccess.Read, FileShare.None))
            Assert.True(Failed(await Start().Call("tabs.get", null)));

        Assert.Single(Restored(await Start().Call("tabs.get", null)));
    }

    [Fact]
    public async Task Turning_it_off_deletes_what_was_kept_and_keeps_nothing_more()
    {
        var (call, store) = Start();
        File.WriteAllText(TabsPath + ".corrupt", "garbage");
        Assert.True(store.Settings.Tabs.Restore);
        await call("tabs.save", Tabs(OnSales));

        Assert.False(Failed(await call("settings.save", store.Settings with { Tabs = store.Settings.Tabs with { Restore = false } })));

        Assert.Empty(Directory.GetFiles(_dir, Path.GetFileName(TabsPath) + "*"));
        Assert.False((await call("tabs.save", Tabs(OnSales))).GetProperty("result").GetBoolean());
        Assert.False(File.Exists(TabsPath));
        Assert.Empty(Restored(await Start().Call("tabs.get", null)));
    }

    [Fact]
    public async Task A_file_left_behind_while_off_is_deleted_unread()
    {
        var (call, store) = Start();
        await call("tabs.save", Tabs(OnSales));
        store.SaveSettings(store.Settings with { Tabs = new TabSettings(Restore: false) });

        Assert.Empty(Restored(await Start().Call("tabs.get", null)));
        Assert.False(File.Exists(TabsPath));
    }

    [Fact]
    public async Task Bad_or_oversized_tabs_are_refused_and_the_last_save_stands()
    {
        var (call, _) = Start();
        await call("tabs.save", Tabs(OnSales));
        var big = new string('x', TabStore.MaxTextLength);

        object[] refused =
        [
            new { tabs = (object?)null },
            new { tabs = new object?[] { null } },
            new { tabs = new[] { new { title = "no text" } } },
            Tabs(OnSales with { Text = big + "x" }),
            Tabs([.. Enumerable.Repeat(OnSales with { Text = big }, TabStore.MaxTotalLength / TabStore.MaxTextLength + 1)]),
            Tabs([.. Enumerable.Repeat(Unconnected, TabStore.MaxTabs + 1)]),
        ];
        foreach (var p in refused) Assert.True(Failed(await call("tabs.save", p)));

        Assert.Equal("dbo.Orders", Assert.Single(Restored(await Start().Call("tabs.get", null))).GetProperty("tab").GetProperty("title").GetString());
        Assert.False(Failed(await call("tabs.save", Tabs(OnSales with { Text = big }))));
    }

    [Fact]
    public void A_bad_stored_style_does_not_turn_keeping_tabs_back_on()
    {
        Directory.CreateDirectory(_dir);
        var json = """{"config":{"environments":[]},"secrets":{},"settings":{"updateCheck":"never","tabs":{"style":"two line","restore":false}}}""";
        File.WriteAllBytes(StorePath, ProtectedData.Protect(Encoding.UTF8.GetBytes(json), "panoptic.store.v1"u8.ToArray(), DataProtectionScope.CurrentUser));

        var tabs = new ConfigStore(StorePath).Settings.Tabs;

        Assert.Equal("grouped", tabs.Style);
        Assert.False(tabs.Restore);
    }

    [Fact]
    public void Settings_saved_before_this_existed_keep_tabs()
    {
        Directory.CreateDirectory(_dir);
        var json = """{"config":{"environments":[]},"secrets":{},"settings":{"updateCheck":"never","tabs":{"style":"chip"}}}""";
        File.WriteAllBytes(StorePath, ProtectedData.Protect(Encoding.UTF8.GetBytes(json), "panoptic.store.v1"u8.ToArray(), DataProtectionScope.CurrentUser));

        Assert.Equal(new TabSettings("chip"), new ConfigStore(StorePath).Settings.Tabs);
        Assert.True(new ConfigStore(StorePath).Settings.Tabs.Restore);
    }
}
