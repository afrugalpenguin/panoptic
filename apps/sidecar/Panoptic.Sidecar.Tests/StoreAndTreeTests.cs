using Panoptic.Sidecar.Backends;

namespace Panoptic.Sidecar.Tests;

public class NodePathTests
{
    [Fact]
    public void Round_trips_values_with_reserved_characters()
    {
        var path = NodePath.Root.Child("env", "e/1").Child("o", "dbo", "Weird:Name.v2");

        var parsed = NodePath.Parse(path.Id);

        Assert.Equal("e/1", parsed[0].Value);
        Assert.Equal(["dbo", "Weird:Name.v2"], NodePath.SplitParts(parsed[1].Value));
        Assert.Equal(path.Id, parsed.Id);
    }

    [Fact]
    public void Empty_id_is_root()
    {
        Assert.Equal(0, NodePath.Parse("").Count);
    }

    [Fact]
    public void Rejects_segments_without_a_type()
    {
        Assert.Throws<RpcException>(() => NodePath.Parse("nocolon"));
    }

    [Fact]
    public void Shape_names_folders_and_types()
    {
        var path = NodePath.Parse("db:x/f:tables/o:a%1Fb/f:columns");

        Assert.Equal("db/f:tables/o/f:columns", Nodes.Shape(path.Segments));
    }
}

public sealed class ConfigStoreTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"panoptic-test-{Guid.NewGuid():N}", "store.bin");

    public void Dispose()
    {
        var dir = Path.GetDirectoryName(_path)!;
        if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
    }

    private static ConnectionConfig Sql(string id) => new(id, $"conn {id}", ConnectionKinds.Sql, "localhost,1433", AuthKinds.Sql, User: $"user_{id}");

    /// <summary>One server, user and database, for the duplicate tests.</summary>
    private static ConnectionConfig Orders(string id) => new(id, $"conn {id}", ConnectionKinds.Sql, "localhost,1433", AuthKinds.Sql, User: "sa");

    [Fact]
    public void Persists_encrypted_and_reloads()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#2f9e44", false, []));
        store.SaveConnection("dev", Sql("c1"), "s3cret-password");

        Assert.DoesNotContain("s3cret-password", File.ReadAllText(_path));
        Assert.DoesNotContain("localhost", File.ReadAllText(_path));

        var reloaded = new ConfigStore(_path);
        Assert.Equal("conn c1", reloaded.Config.Environments.Single().Connections.Single().Name);
        Assert.Equal("s3cret-password", reloaded.GetSecret("c1"));
    }

    [Theory]
    [InlineData("localhost,1433", "sa", null)]
    [InlineData("LOCALHOST,1433", "SA", null)]
    [InlineData("tcp:localhost,1433", "sa", null)]
    [InlineData(" localhost,1433 ", "sa", null)]
    public void Refuses_a_new_connection_to_a_server_already_added(string endpoint, string user, string? database)
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Orders("c1"), "pw");

        var ex = Assert.Throws<RpcException>(() =>
            store.SaveConnection(null, Orders("c2") with { Endpoint = endpoint, User = user, Database = database }, "pw"));

        Assert.Contains("conn c1", ex.Message);
        Assert.Equal(["c1"], store.Config.Environments.Single().Connections.Select(c => c.Id));
        Assert.Empty(store.Config.Connections);
    }

    [Theory]
    [InlineData(ConnectionKinds.Sql, "otherhost,1433", AuthKinds.Sql, "sa", null)]
    [InlineData(ConnectionKinds.Sql, "localhost,1433", AuthKinds.Sql, "reader", null)]
    [InlineData(ConnectionKinds.Sql, "localhost,1433", AuthKinds.Sql, "sa", "Orders")]
    [InlineData(ConnectionKinds.Synapse, "localhost,1433", AuthKinds.Sql, "sa", null)]
    [InlineData(ConnectionKinds.Sql, "localhost,1433", AuthKinds.Windows, null, null)]
    public void Allows_the_same_server_with_another_type_sign_in_user_or_database(string kind, string endpoint, string auth, string? user, string? database)
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Orders("c1"), "pw");

        store.SaveConnection(null, Orders("c2") with { Kind = kind, Endpoint = endpoint, Auth = auth, User = user, Database = database }, "pw");

        Assert.Equal(["c1", "c2"], store.Config.Connections.Select(c => c.Id));
    }

    [Fact]
    public void Editing_or_moving_a_connection_is_not_a_duplicate_of_itself()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection(null, Orders("c1"), "pw");

        store.SaveConnection(null, Orders("c1") with { Name = "renamed" }, null);
        store.SaveConnection("dev", Orders("c1") with { Name = "renamed" }, null);

        Assert.Equal("renamed", store.Config.Environments.Single().Connections.Single().Name);
    }

    [Fact]
    public void Refuses_an_edit_that_points_a_connection_at_another_ones_server()
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Orders("c1"), "pw");
        store.SaveConnection(null, Orders("c2") with { User = "reader" }, "pw");

        Assert.Throws<RpcException>(() => store.SaveConnection(null, Orders("c2"), "pw"));

        Assert.Equal("reader", store.Config.Connections.Single(c => c.Id == "c2").User);
    }

    [Fact]
    public void Duplicates_saved_by_earlier_versions_can_still_be_renamed_and_moved()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        // Earlier versions allowed this; restoring a config is how one gets back in.
        store.Restore(store.Config with { Connections = [Orders("c1"), Orders("c2")] });

        store.SaveConnection("dev", Orders("c2") with { Name = "second" }, null);

        Assert.Equal("second", store.Config.Environments.Single().Connections.Single().Name);
    }

    [Fact]
    public void Null_secret_keeps_existing_and_empty_secret_clears_it()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Sql("c1"), "pw");

        store.SaveConnection("dev", Sql("c1") with { Name = "renamed" }, null);
        Assert.Equal("pw", store.GetSecret("c1"));

        store.SaveConnection("dev", Sql("c1"), "");
        Assert.Null(store.GetSecret("c1"));
    }

    [Fact]
    public void Editing_keeps_position_and_moving_changes_environment()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveEnvironment(new EnvironmentConfig("uat", "UAT", "#000", false, []));
        store.SaveConnection("dev", Sql("a"), null);
        store.SaveConnection("dev", Sql("b"), null);

        store.SaveConnection("dev", Sql("a") with { Name = "a2" }, null);
        Assert.Equal(["a", "b"], store.Config.Environments[0].Connections.Select(c => c.Id));

        store.SaveConnection("uat", Sql("a"), null);
        Assert.Equal(["b"], store.Config.Environments[0].Connections.Select(c => c.Id));
        Assert.Equal(["a"], store.Config.Environments[1].Connections.Select(c => c.Id));
    }

    /// <summary>Dev holds a, b, c; UAT holds d; e and f are in no environment. Each has a secret.</summary>
    private ConfigStore Ordered()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveEnvironment(new EnvironmentConfig("uat", "UAT", "#000", false, []));
        foreach (var id in new[] { "a", "b", "c" }) store.SaveConnection("dev", Sql(id), $"pw-{id}");
        store.SaveConnection("uat", Sql("d"), "pw-d");
        foreach (var id in new[] { "e", "f" }) store.SaveConnection(null, Sql(id), $"pw-{id}");
        return store;
    }

    private static string[] Ids(List<ConnectionConfig> connections) => connections.Select(c => c.Id).ToArray();

    [Fact]
    public void Moving_a_connection_before_a_sibling_reorders_its_environment()
    {
        var store = Ordered();

        store.MoveConnection("c", "dev", "a");
        Assert.Equal(["c", "a", "b"], Ids(store.Config.Environments[0].Connections));

        store.MoveConnection("c", "dev", "b");
        Assert.Equal(["a", "c", "b"], Ids(store.Config.Environments[0].Connections));

        var reloaded = new ConfigStore(_path);
        Assert.Equal(["a", "c", "b"], Ids(reloaded.Config.Environments[0].Connections));
    }

    [Fact]
    public void Moving_with_no_sibling_or_one_not_in_the_list_appends()
    {
        var store = Ordered();

        store.MoveConnection("a", "dev", null);
        Assert.Equal(["b", "c", "a"], Ids(store.Config.Environments[0].Connections));

        store.MoveConnection("b", "dev", "d");
        Assert.Equal(["c", "a", "b"], Ids(store.Config.Environments[0].Connections));
    }

    [Fact]
    public void Moving_across_environments_and_to_and_from_none_keeps_one_copy()
    {
        var store = Ordered();

        store.MoveConnection("a", "uat", "d");
        Assert.Equal(["b", "c"], Ids(store.Config.Environments[0].Connections));
        Assert.Equal(["a", "d"], Ids(store.Config.Environments[1].Connections));

        store.MoveConnection("d", null, "f");
        Assert.Equal(["a"], Ids(store.Config.Environments[1].Connections));
        Assert.Equal(["e", "d", "f"], Ids(store.Config.Connections));

        store.MoveConnection("e", "dev", "c");
        Assert.Equal(["b", "e", "c"], Ids(store.Config.Environments[0].Connections));
        Assert.Equal(["d", "f"], Ids(store.Config.Connections));
    }

    [Fact]
    public void Moving_a_connection_before_itself_changes_nothing()
    {
        var store = Ordered();

        store.MoveConnection("b", "dev", "b");

        Assert.Equal(["a", "b", "c"], Ids(store.Config.Environments[0].Connections));
    }

    [Fact]
    public void Moving_an_unknown_connection_or_to_an_unknown_environment_is_rejected()
    {
        var store = Ordered();

        Assert.Equal(RpcException.InvalidParams, Assert.Throws<RpcException>(() => store.MoveConnection("nope", "dev", null)).Code);
        Assert.Equal(RpcException.InvalidParams, Assert.Throws<RpcException>(() => store.MoveConnection("a", "nope", null)).Code);
        Assert.Equal(["a", "b", "c"], Ids(store.Config.Environments[0].Connections));
    }

    [Fact]
    public void Moving_a_connection_keeps_its_secret_and_its_settings()
    {
        var store = Ordered();
        var before = store.FindConnection("a")!.Value.Connection;

        store.MoveConnection("a", null, "e");
        store.MoveConnection("a", "uat", null);

        Assert.Equal("pw-a", store.GetSecret("a"));
        Assert.Equal(before, store.FindConnection("a")!.Value.Connection);
        Assert.Equal("pw-e", store.GetSecret("e"));
    }

    [Fact]
    public void Connections_can_be_saved_without_an_environment_and_reload()
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Sql("c1"), "pw");

        var reloaded = new ConfigStore(_path);
        Assert.Empty(reloaded.Config.Environments);
        Assert.Equal(["c1"], reloaded.Config.Connections.Select(c => c.Id));
        Assert.Equal("pw", reloaded.GetSecret("c1"));
        var found = reloaded.FindConnection("c1");
        Assert.NotNull(found);
        Assert.Null(found.Value.Environment);
        Assert.Equal("c1", found.Value.Connection.Id);
    }

    [Fact]
    public void Moving_between_an_environment_and_none_keeps_one_copy()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection(null, Sql("a"), null);
        store.SaveConnection(null, Sql("b"), null);

        store.SaveConnection("dev", Sql("a"), null);
        Assert.Equal(["a"], store.Config.Environments[0].Connections.Select(c => c.Id));
        Assert.Equal(["b"], store.Config.Connections.Select(c => c.Id));

        store.SaveConnection(null, Sql("a"), null);
        Assert.Empty(store.Config.Environments[0].Connections);
        Assert.Equal(["b", "a"], store.Config.Connections.Select(c => c.Id));

        store.SaveConnection(null, Sql("b") with { Name = "b2" }, null);
        Assert.Equal(["b", "a"], store.Config.Connections.Select(c => c.Id));
    }

    [Fact]
    public void Saving_to_an_unknown_environment_is_rejected()
    {
        var store = new ConfigStore(_path);
        var ex = Assert.Throws<RpcException>(() => store.SaveConnection("nope", Sql("a"), null));
        Assert.Equal(RpcException.InvalidParams, ex.Code);
    }

    [Fact]
    public void An_environment_with_no_connections_is_kept()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));

        var reloaded = new ConfigStore(_path);
        Assert.Empty(Assert.Single(reloaded.Config.Environments).Connections);
    }

    [Fact]
    public void Deleting_an_ungrouped_connection_removes_it_and_purging_removes_its_secret()
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Sql("a"), "pw");
        store.DeleteConnection("a");

        Assert.Empty(store.Config.Connections);
        Assert.Equal("pw", store.GetSecret("a"));

        store.PurgeSecrets(["a"]);
        Assert.Null(store.GetSecret("a"));
        Assert.Null(new ConfigStore(_path).GetSecret("a"));
    }

    [Fact]
    public void Restoring_the_config_before_a_delete_brings_back_the_connection_and_its_secret()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Sql("c1"), "pw");
        var prior = store.Config;

        store.DeleteEnvironment("dev");
        store.Restore(prior);

        Assert.Equal(["c1"], store.Config.Environments.Single().Connections.Select(c => c.Id));
        Assert.Equal("pw", new ConfigStore(_path).GetSecret("c1"));
    }

    [Fact]
    public void Purging_never_removes_the_secret_of_a_connection_still_in_the_config()
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Sql("a"), "pw");

        store.PurgeSecrets(["a"]);

        Assert.Equal("pw", store.GetSecret("a"));
    }

    [Fact]
    public void Secrets_left_by_a_delete_that_was_never_purged_go_at_the_next_start()
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Sql("a"), "pw");
        store.SaveConnection(null, Sql("b"), "pw2");
        store.DeleteConnection("a");

        var reloaded = new ConfigStore(_path);

        Assert.Null(reloaded.GetSecret("a"));
        Assert.Equal("pw2", reloaded.GetSecret("b"));
    }

    [Fact]
    public void Environment_changes_keep_ungrouped_connections()
    {
        var store = new ConfigStore(_path);
        store.SaveConnection(null, Sql("a"), null);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.DeleteEnvironment("dev");

        Assert.Equal(["a"], store.Config.Connections.Select(c => c.Id));
    }

    [Fact]
    public void A_store_written_before_ungrouped_connections_loads_with_none()
    {
        WriteEncrypted("{\"config\":{\"environments\":[]},\"secrets\":{}}");

        var store = new ConfigStore(_path);

        Assert.NotNull(store.Config.Connections);
        Assert.Empty(store.Config.Connections);
        Assert.Null(store.RecoveredFrom);
    }

    [Fact]
    public void Settings_default_to_checking_for_updates_on_startup_and_persist()
    {
        var store = new ConfigStore(_path);
        Assert.Equal(UpdateCheckModes.Startup, store.Settings.UpdateCheck);

        store.SaveSettings(new AppSettings(UpdateCheckModes.Never));

        Assert.Equal(UpdateCheckModes.Never, new ConfigStore(_path).Settings.UpdateCheck);
    }

    [Fact]
    public void Explorer_settings_default_and_persist()
    {
        var store = new ConfigStore(_path);
        Assert.True(store.Settings.Explorer.ShowKindBadge);
        Assert.Equal(RowFonts.Mono, store.Settings.Explorer.RowFont);
        Assert.Empty(store.Settings.Explorer.EnvOrder);
        Assert.True(store.Settings.Explorer.GroupByEngine);

        store.SaveSettings(store.Settings with { Explorer = new ExplorerSettings(false, RowFonts.Ui, ["prod", "dev"], GroupByEngine: false) });

        var reloaded = new ConfigStore(_path).Settings.Explorer;
        Assert.False(reloaded.ShowKindBadge);
        Assert.Equal(RowFonts.Ui, reloaded.RowFont);
        Assert.Equal(["prod", "dev"], reloaded.EnvOrder);
        Assert.False(reloaded.GroupByEngine);
    }

    [Fact]
    public void Last_seen_version_is_null_until_recorded_and_round_trips()
    {
        var store = new ConfigStore(_path);
        Assert.Null(store.Settings.LastSeenVersion);

        store.SaveSettings(store.Settings with { LastSeenVersion = "0.2.13" });

        var reloaded = new ConfigStore(_path).Settings;
        Assert.Equal("0.2.13", reloaded.LastSeenVersion);
        Assert.Equal(UpdateCheckModes.Startup, reloaded.UpdateCheck);
    }

    [Fact]
    public void Editor_settings_default_and_round_trip()
    {
        var store = new ConfigStore(_path);
        Assert.Equal(new EditorSettings(), store.Settings.Editor);
        Assert.True(store.Settings.Editor.Intellisense);
        Assert.Null(store.Settings.Editor.KeywordCase);
        Assert.Equal(50, store.Settings.Editor.CatalogSampleDocs);
        Assert.True(store.Settings.Editor.AutoRefreshOnDdl);
        Assert.True(store.Settings.Editor.WarnUnknownNames);
        Assert.Equal(100_000, store.Settings.Editor.MaxRows);

        store.SaveSettings(store.Settings with { Editor = new EditorSettings(false, KeywordCases.Upper, 200, false, false, 5_000) });

        Assert.Equal(new EditorSettings(false, KeywordCases.Upper, 200, false, false, 5_000), new ConfigStore(_path).Settings.Editor);
    }

    [Fact]
    public void Editor_settings_saved_before_a_setting_existed_get_its_default()
    {
        var settings = System.Text.Json.JsonSerializer.Deserialize("""{"editor":{"intellisense":false}}""", SidecarJson.Default.AppSettings)!;
        Assert.False(settings.Editor.Intellisense);
        Assert.True(settings.Editor.WarnUnknownNames);
        Assert.Equal(100_000, settings.Editor.MaxRows);
    }

    [Theory]
    [InlineData("title", 50, 100_000)]
    [InlineData(null, 9, 100_000)]
    [InlineData(null, 501, 100_000)]
    [InlineData(null, 50, 999)]
    [InlineData(null, 50, 1_000_001)]
    public void Invalid_editor_settings_are_rejected(string? keywordCase, int sampleDocs, int maxRows)
    {
        var store = new ConfigStore(_path);
        var ex = Assert.Throws<RpcException>(() => store.SaveSettings(store.Settings with { Editor = new EditorSettings(KeywordCase: keywordCase, CatalogSampleDocs: sampleDocs, MaxRows: maxRows) }));
        Assert.Equal(RpcException.InvalidParams, ex.Code);
    }

    [Theory]
    [InlineData("0.2")]
    [InlineData("v0.2.13")]
    [InlineData("0.2.13-beta")]
    [InlineData("")]
    public void Malformed_last_seen_version_is_rejected(string version)
    {
        var store = new ConfigStore(_path);
        Assert.Throws<RpcException>(() => store.SaveSettings(store.Settings with { LastSeenVersion = version }));
        Assert.Null(store.Settings.LastSeenVersion);
    }

    [Theory]
    [InlineData("twoLine")]
    [InlineData("fromANewerVersion")]
    public void Tab_style_defaults_to_grouped_and_any_preset_name_round_trips(string style)
    {
        var store = new ConfigStore(_path);
        Assert.Equal("grouped", store.Settings.Tabs.Style);

        store.SaveSettings(store.Settings with { Tabs = new TabSettings(style) });

        Assert.Equal(style, new ConfigStore(_path).Settings.Tabs.Style);
    }

    [Theory]
    [InlineData("")]
    [InlineData(null)]
    [InlineData("two line")]
    [InlineData("grouped\n")]
    [InlineData("abcdefghijklmnopqrstuvwxyzabcdefg")]
    public void A_tab_style_that_is_not_a_name_is_rejected(string? style)
    {
        var store = new ConfigStore(_path);
        Assert.Throws<RpcException>(() => store.SaveSettings(store.Settings with { Tabs = new TabSettings(style!) }));
        Assert.Equal("grouped", store.Settings.Tabs.Style);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("""{"style":null}""")]
    [InlineData("""{"style":"two line"}""")]
    public void A_bad_stored_tab_style_loads_as_grouped(string tabs)
    {
        WriteEncrypted("""{"config":{"environments":[]},"secrets":{},"settings":{"updateCheck":"never","tabs":TABS}}""".Replace("TABS", tabs));

        var store = new ConfigStore(_path);

        Assert.Equal("grouped", store.Settings.Tabs.Style);
        Assert.Equal(UpdateCheckModes.Never, store.Settings.UpdateCheck);
        store.SaveSettings(store.Settings);
    }

    [Theory]
    [InlineData(12)]
    [InlineData(18)]
    public void Text_size_defaults_to_14_and_round_trips(int size)
    {
        var store = new ConfigStore(_path);
        Assert.Equal(14, store.Settings.Appearance.TextSize);

        store.SaveSettings(store.Settings with { Appearance = new AppearanceSettings(size) });

        Assert.Equal(size, new ConfigStore(_path).Settings.Appearance.TextSize);
    }

    [Theory]
    [InlineData(11)]
    [InlineData(19)]
    public void A_text_size_out_of_range_is_rejected_and_a_stored_one_loads_as_the_default(int size)
    {
        var store = new ConfigStore(_path);
        Assert.Throws<RpcException>(() => store.SaveSettings(store.Settings with { Appearance = new AppearanceSettings(size) }));
        Assert.Equal(14, store.Settings.Appearance.TextSize);

        WriteEncrypted("""{"config":{"environments":[]},"secrets":{},"settings":{"updateCheck":"never","appearance":{"textSize":SIZE}}}""".Replace("SIZE", size.ToString()));
        var loaded = new ConfigStore(_path);
        Assert.Equal(14, loaded.Settings.Appearance.TextSize);
        Assert.Equal(UpdateCheckModes.Never, loaded.Settings.UpdateCheck);
        loaded.SaveSettings(loaded.Settings);
    }

    [Fact]
    public void Unknown_row_font_is_rejected()
    {
        var store = new ConfigStore(_path);
        Assert.Throws<RpcException>(() => store.SaveSettings(store.Settings with { Explorer = new ExplorerSettings(RowFont: "comic-sans") }));
    }

    [Fact]
    public void Unknown_update_check_mode_is_rejected()
    {
        var store = new ConfigStore(_path);

        Assert.Throws<RpcException>(() => store.SaveSettings(new AppSettings("every-five-seconds")));
        Assert.Equal(UpdateCheckModes.Startup, store.Settings.UpdateCheck);
    }

    [Fact]
    public void Invalid_stored_settings_load_as_defaults_and_valid_ones_are_kept()
    {
        // #196: one bad stored value (an older version, a hand edit) used to make every later settings save fail.
        WriteEncrypted("""
            {"config":{"environments":[]},"secrets":{},"settings":{
              "updateCheck":"every-five-seconds","lastSeenVersion":"v0.2",
              "explorer":{"showKindBadge":false,"rowFont":"comic-sans","envOrder":["dev"]},
              "editor":{"intellisense":false,"keywordCase":"shouty","catalogSampleDocs":5,"autoRefreshOnDdl":false,"warnUnknownNames":false,"maxRows":10}}}
            """);

        var store = new ConfigStore(_path);
        var settings = store.Settings;

        Assert.Null(store.RecoveredFrom);
        Assert.Equal(UpdateCheckModes.Startup, settings.UpdateCheck);
        Assert.Null(settings.LastSeenVersion);
        Assert.Equal(RowFonts.Mono, settings.Explorer.RowFont);
        Assert.False(settings.Explorer.ShowKindBadge);
        Assert.Equal(["dev"], settings.Explorer.EnvOrder);
        // Settings saved before #385 have no groupByEngine: it comes up on.
        Assert.True(settings.Explorer.GroupByEngine);
        Assert.Null(settings.Editor.KeywordCase);
        Assert.Equal(new EditorSettings().CatalogSampleDocs, settings.Editor.CatalogSampleDocs);
        Assert.Equal(EditorSettings.DefaultMaxRows, settings.Editor.MaxRows);
        Assert.False(settings.Editor.Intellisense);
        Assert.False(settings.Editor.AutoRefreshOnDdl);
        Assert.False(settings.Editor.WarnUnknownNames);

        store.SaveSettings(settings with { UpdateCheck = UpdateCheckModes.Never });
        Assert.Equal(UpdateCheckModes.Never, new ConfigStore(_path).Settings.UpdateCheck);
    }

    [Fact]
    public void Null_stored_settings_members_load_as_defaults()
    {
        WriteEncrypted("""{"config":{"environments":[]},"secrets":{},"settings":{"updateCheck":null,"explorer":null,"editor":null}}""");

        var store = new ConfigStore(_path);

        Assert.Equal(AppSettings.Default.UpdateCheck, store.Settings.UpdateCheck);
        Assert.Equal(RowFonts.Mono, store.Settings.Explorer.RowFont);
        store.SaveSettings(store.Settings);
    }

    [Fact]
    public void Editing_connections_and_environments_keeps_settings()
    {
        var store = new ConfigStore(_path);
        store.SaveSettings(new AppSettings(UpdateCheckModes.Never));
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Sql("c1"), "pw");
        store.DeleteConnection("c1");
        store.DeleteEnvironment("dev");

        Assert.Equal(UpdateCheckModes.Never, new ConfigStore(_path).Settings.UpdateCheck);
    }

    [Fact]
    public void Saving_settings_keeps_connections_and_secrets()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Sql("c1"), "pw");

        store.SaveSettings(new AppSettings(UpdateCheckModes.Hourly));

        var reloaded = new ConfigStore(_path);
        Assert.Single(reloaded.Config.Environments.Single().Connections);
        Assert.Equal("pw", reloaded.GetSecret("c1"));
    }

    [Fact]
    public void Saving_an_environment_keeps_its_connections_and_purging_after_a_delete_removes_secrets()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Sql("c1"), "pw");

        store.SaveEnvironment(new EnvironmentConfig("dev", "Development", "#fff", true, []));
        Assert.Single(store.Config.Environments.Single().Connections);
        Assert.True(store.Config.Environments.Single().ReadOnly);

        store.DeleteEnvironment("dev");
        Assert.Empty(store.Config.Environments);
        store.PurgeSecrets(["c1"]);
        Assert.Null(store.GetSecret("c1"));
    }

    private void WriteEncrypted(string json)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.WriteAllBytes(_path, System.Security.Cryptography.ProtectedData.Protect(
            System.Text.Encoding.UTF8.GetBytes(json), "panoptic.store.v1"u8.ToArray(), System.Security.Cryptography.DataProtectionScope.CurrentUser));
    }

    private string[] CorruptCopies() => Directory.GetFiles(Path.GetDirectoryName(_path)!, "store.bin.corrupt-*");

    [Fact]
    public void Missing_file_is_an_empty_store_and_not_a_recovery()
    {
        var store = new ConfigStore(_path);

        Assert.Empty(store.Config.Environments);
        Assert.Null(store.RecoveredFrom);
    }

    [Fact]
    public void A_locked_store_is_a_plain_error_and_is_left_where_it_is()
    {
        // #191: another program holding store.bin used to crash the engine with an unhandled IOException.
        new ConfigStore(_path).SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        var before = File.ReadAllBytes(_path);

        StoreUnavailableException ex;
        using (new FileStream(_path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            ex = Assert.Throws<StoreUnavailableException>(() => new ConfigStore(_path));

        Assert.StartsWith("Panoptic could not open its saved connections file", ex.Message);
        Assert.Contains(_path, ex.Message);
        Assert.IsAssignableFrom<IOException>(ex.InnerException);
        Assert.Equal(before, File.ReadAllBytes(_path));
        Assert.Empty(CorruptCopies());
    }

    [Fact]
    public void Garbage_file_is_moved_aside_and_the_store_starts_empty()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.WriteAllText(_path, "not a dpapi blob");

        var store = new ConfigStore(_path);

        Assert.Empty(store.Config.Environments);
        var copy = Assert.Single(CorruptCopies());
        Assert.Equal(copy, store.RecoveredFrom);
        Assert.Equal("not a dpapi blob", File.ReadAllText(copy));
        Assert.False(File.Exists(_path));
    }

    [Fact]
    public void Truncated_blob_is_moved_aside()
    {
        new ConfigStore(_path).SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        var bytes = File.ReadAllBytes(_path);
        File.WriteAllBytes(_path, bytes[..(bytes.Length / 2)]);

        var store = new ConfigStore(_path);

        Assert.Empty(store.Config.Environments);
        Assert.Equal(Assert.Single(CorruptCopies()), store.RecoveredFrom);
    }

    [Theory]
    [InlineData("{\"config\":")] // truncated JSON
    [InlineData("{\"config\":{\"environments\":\"oops\"},\"secrets\":{}}")] // wrong shape
    [InlineData("null")]
    [InlineData("{}")] // deserialises, but with no config or secrets
    [InlineData("{\"config\":{},\"secrets\":{}}")]
    // Deserialises, but a required member is null (#183): these used to crash the sidecar on every start.
    [InlineData("{\"config\":{\"environments\":[{\"id\":\"dev\",\"name\":\"Dev\",\"color\":\"#000\",\"readOnly\":false,\"connections\":null}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[null]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[{\"id\":null,\"name\":\"Dev\",\"color\":\"#000\",\"readOnly\":false,\"connections\":[]}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[{\"id\":\"dev\",\"name\":null,\"color\":\"#000\",\"readOnly\":false,\"connections\":[]}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[{\"id\":\"dev\",\"name\":\"Dev\",\"color\":\"#000\",\"readOnly\":false,\"connections\":[null]}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[{\"id\":\"dev\",\"name\":\"Dev\",\"color\":\"#000\",\"readOnly\":false,\"connections\":[{\"id\":\"c1\",\"name\":\"a\",\"kind\":null,\"endpoint\":\"h\",\"auth\":\"sql\"}]}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[],\"connections\":[{\"id\":\"c1\",\"name\":null,\"kind\":\"sql\",\"endpoint\":\"h\",\"auth\":\"sql\"}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[],\"connections\":[{\"id\":null,\"name\":\"a\",\"kind\":\"sql\",\"endpoint\":\"h\",\"auth\":\"sql\"}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[],\"connections\":[{\"id\":\"c1\",\"name\":\"a\",\"kind\":\"sql\",\"endpoint\":null,\"auth\":\"sql\"}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[],\"connections\":[{\"id\":\"c1\",\"name\":\"a\",\"kind\":\"sql\",\"endpoint\":\"h\",\"auth\":null}]},\"secrets\":{}}")]
    [InlineData("{\"config\":{\"environments\":[],\"connections\":[null]},\"secrets\":{}}")]
    public void Decryptable_but_undeserialisable_payload_is_moved_aside(string json)
    {
        WriteEncrypted(json);

        var store = new ConfigStore(_path);

        Assert.Empty(store.Config.Environments);
        Assert.Null(store.GetSecret("c1"));
        Assert.Equal(Assert.Single(CorruptCopies()), store.RecoveredFrom);
    }

    [Fact]
    public void A_write_that_would_not_load_again_is_refused_and_changes_nothing()
    {
        // Each of these used to be stored, and would crash (or, now, empty) the store on the next start.
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", new ConnectionConfig("c1", "a", "sql", "h", "sql"), "s");
        var before = File.ReadAllBytes(_path);

        Assert.Throws<RpcException>(() => store.Restore(new AppConfig([new EnvironmentConfig("dev", "Dev", "#000", false, null!)])));
        Assert.Throws<RpcException>(() => store.SaveConnection("dev", new ConnectionConfig("c2", null!, "sql", "h2", "sql"), null));
        Assert.Throws<RpcException>(() => store.SaveConnection(null, new ConnectionConfig("c3", "b", "sql", null!, "sql"), null));
        Assert.Throws<RpcException>(() => store.SaveEnvironment(new EnvironmentConfig("uat", null!, "#000", false, [])));

        Assert.Equal(before, File.ReadAllBytes(_path));
        Assert.Equal("a", store.Config.Environments.Single().Connections.Single().Name);
        var reloaded = new ConfigStore(_path);
        Assert.Null(reloaded.RecoveredFrom);
        Assert.Equal("s", reloaded.GetSecret("c1"));
    }

    [Fact]
    public void Store_from_before_loose_connections_still_loads()
    {
        // Older stores have no top-level connections (or null); that is not corruption.
        WriteEncrypted("{\"config\":{\"environments\":[{\"id\":\"dev\",\"name\":\"Dev\",\"color\":\"#000\",\"readOnly\":false,\"connections\":[{\"id\":\"c1\",\"name\":\"a\",\"kind\":\"sql\",\"endpoint\":\"h\",\"auth\":\"sql\"}]}],\"connections\":null},\"secrets\":{\"c1\":\"s\"}}");

        var store = new ConfigStore(_path);

        Assert.Null(store.RecoveredFrom);
        Assert.Equal("a", store.Config.Environments.Single().Connections.Single().Name);
        Assert.Empty(store.Config.Connections);
        Assert.Equal("s", store.GetSecret("c1"));
        Assert.Empty(CorruptCopies());
    }

    [Fact]
    public void Each_save_keeps_the_previous_store_as_a_backup()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        Assert.False(File.Exists(_path + ".bak"));

        store.SaveEnvironment(new EnvironmentConfig("uat", "UAT", "#fff", false, []));

        Assert.Equal(["Dev"], new ConfigStore(_path + ".bak").Config.Environments.Select(e => e.Name));
        Assert.Equal(["Dev", "UAT"], new ConfigStore(_path).Config.Environments.Select(e => e.Name));
        Assert.False(File.Exists(_path + ".tmp"));
    }

    [Fact]
    public async Task An_unreadable_store_is_restored_from_its_backup()
    {
        // #241: the previous save is the better fallback than an empty store.
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", Sql("c1"), "pw");
        store.SaveEnvironment(new EnvironmentConfig("uat", "UAT", "#fff", false, []));
        File.WriteAllText(_path, "garbage");

        var restored = new ConfigStore(_path);

        // The store as it was before the last save.
        Assert.Equal("Dev", restored.Config.Environments.Single().Name);
        Assert.Equal("pw", restored.GetSecret("c1"));
        Assert.True(restored.RestoredFromBackup);
        Assert.Equal(Assert.Single(CorruptCopies()), restored.RecoveredFrom);
        Assert.Equal("garbage", File.ReadAllText(restored.RecoveredFrom!));
        // Written back at once, so the next start is clean even with no change in between.
        var next = new ConfigStore(_path);
        Assert.Null(next.RecoveredFrom);
        Assert.Equal("Dev", next.Config.Environments.Single().Name);

        var dispatcher = new JsonRpcDispatcher(Methods.Create(new SidecarInfo(1, "0.1.0", "test"), restored));
        var response = await dispatcher.HandleAsync("""{"jsonrpc":"2.0","id":1,"method":"ping"}""");
        Assert.True(System.Text.Json.JsonDocument.Parse(response!).RootElement.GetProperty("result").GetProperty("storeRestoredFromBackup").GetBoolean());
    }

    [Fact]
    public void An_unreadable_store_and_backup_start_empty()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.WriteAllText(_path, "garbage");
        File.WriteAllText(_path + ".bak", "also garbage");

        var store = new ConfigStore(_path);

        Assert.Empty(store.Config.Environments);
        Assert.False(store.RestoredFromBackup);
        Assert.Equal(Assert.Single(CorruptCopies()), store.RecoveredFrom);
        Assert.Equal("also garbage", File.ReadAllText(_path + ".bak"));
    }

    [Fact]
    public void Saving_after_a_recovery_keeps_the_corrupt_copy_and_reloads_cleanly()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.WriteAllText(_path, "garbage");
        var store = new ConfigStore(_path);

        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));

        Assert.Equal("garbage", File.ReadAllText(Assert.Single(CorruptCopies())));
        var reloaded = new ConfigStore(_path);
        Assert.Equal("Dev", reloaded.Config.Environments.Single().Name);
        Assert.Null(reloaded.RecoveredFrom);
    }

    [Fact]
    public async Task Ping_reports_a_recovered_store()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        File.WriteAllText(_path, "garbage");
        var store = new ConfigStore(_path);
        var dispatcher = new JsonRpcDispatcher(Methods.Create(new SidecarInfo(1, "0.1.0", "test"), store));

        var response = await dispatcher.HandleAsync("""{"jsonrpc":"2.0","id":1,"method":"ping"}""");
        var result = System.Text.Json.JsonDocument.Parse(response!).RootElement.GetProperty("result");

        Assert.Equal(store.RecoveredFrom, result.GetProperty("storeRecoveredFrom").GetString());
    }

    [Fact]
    public async Task Ping_omits_recovery_for_a_healthy_store()
    {
        var dispatcher = new JsonRpcDispatcher(Methods.Create(new SidecarInfo(1, "0.1.0", "test"), new ConfigStore(_path)));

        var response = await dispatcher.HandleAsync("""{"jsonrpc":"2.0","id":1,"method":"ping"}""");

        Assert.False(System.Text.Json.JsonDocument.Parse(response!).RootElement.GetProperty("result").TryGetProperty("storeRecoveredFrom", out _));
    }
}

public sealed class TreeServiceTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"panoptic-test-{Guid.NewGuid():N}", "store.bin");

    public void Dispose()
    {
        var dir = Path.GetDirectoryName(_path)!;
        if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
    }

    private sealed class FakeBackend : IBackend
    {
        public (string ConnectionId, string? Secret, string Path, int Start)? LastCall;
        /// <summary>When set, listing children throws this, as a driver failure the backend did not map would.</summary>
        public Exception? Fails;

        public Task<TreeNode[]> ChildrenAsync(ConnectionConfig connection, string? secret, NodePath path, int start, CancellationToken ct)
        {
            LastCall = (connection.Id, secret, path.Id, start);
            if (Fails is not null) throw Fails;
            return Task.FromResult<TreeNode[]>([Nodes.Leaf(path.Child("x", "1"), "thing", "Thing", "thing")]);
        }

        public Task TestAsync(ConnectionConfig connection, string? secret, CancellationToken ct) => Task.CompletedTask;

        public void Forget(string connectionId) { }

        public KindDescription Describe(string kind) => TestKinds.Describe(kind, AuthKinds.Sql);
    }

    [Fact]
    public async Task An_unmapped_failure_names_its_cause_in_the_summary_and_keeps_the_inner_chain_in_the_detail()
    {
        // #192, the shape of #167: the outer message alone ("The type initializer ... threw an exception") hid the cause.
        var store = new ConfigStore(_path);
        store.SaveConnection(null, new ConnectionConfig("c1", "Orders", ConnectionKinds.Sql, "srv", AuthKinds.Sql, User: "app"), "pw");
        var backend = new FakeBackend
        {
            Fails = new TypeInitializationException("Microsoft.Data.SqlClient.TdsParser",
                new DllNotFoundException("Unable to load DLL 'Microsoft.Data.SqlClient.SNI.dll' or one of its dependencies.")),
        };
        var tree = new TreeService(store, new Dictionary<string, IBackend> { [ConnectionKinds.Sql] = backend });

        var ex = await Assert.ThrowsAsync<RpcException>(() => tree.ChildrenAsync("conn:c1", default));

        var error = ex.NodeError!;
        Assert.Equal("Part of the database engine failed to load. Reinstalling Panoptic usually fixes this.", error.Summary);
        Assert.Equal("load", error.Code);
        Assert.False(error.Retryable);
        Assert.StartsWith("The type initializer for 'Microsoft.Data.SqlClient.TdsParser' threw an exception.", error.Detail);
        Assert.Contains("Caused by:\nDllNotFoundException: Unable to load DLL 'Microsoft.Data.SqlClient.SNI.dll' or one of its dependencies.", error.Detail);
        Assert.Contains("Endpoint: srv", error.Detail);
        Assert.Contains("Identity: SQL login app", error.Detail);
        Assert.DoesNotContain("pw", error.Detail);
    }

    [Fact]
    public async Task Root_lists_environments_then_connections_then_delegates_to_backend()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#2f9e44", true, []));
        store.SaveConnection("dev", new ConnectionConfig("c1", "Orders", ConnectionKinds.Sql, "srv", AuthKinds.Sql), "pw");
        var backend = new FakeBackend();
        var tree = new TreeService(store, new Dictionary<string, IBackend> { [ConnectionKinds.Sql] = backend });

        var envs = await tree.ChildrenAsync("", default);
        var env = Assert.Single(envs);
        Assert.Equal("environment", env.Kind);
        Assert.Equal("true", env.Meta!["readOnly"]);
        Assert.Equal("1", env.Meta!["connectionCount"]);

        var conn = Assert.Single(await tree.ChildrenAsync(env.Id, default));
        Assert.Equal("connection", conn.Kind);
        Assert.Equal("sql", conn.Icon);

        var below = await tree.ChildrenAsync(conn.Id, default);
        Assert.Equal("thing", Assert.Single(below).Kind);
        Assert.Equal(("c1", "pw", conn.Id, 1), backend.LastCall);
    }

    [Fact]
    public async Task Connection_ids_leave_out_the_environment_and_ungrouped_ones_follow_the_environments()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveEnvironment(new EnvironmentConfig("empty", "Empty", "#000", false, []));
        store.SaveConnection("dev", new ConnectionConfig("c1", "Orders", ConnectionKinds.Sql, "srv", AuthKinds.Sql), "pw");
        store.SaveConnection(null, new ConnectionConfig("c2", "Loose", ConnectionKinds.Sql, "srv2", AuthKinds.Sql), "pw2");
        var backend = new FakeBackend();
        var tree = new TreeService(store, new Dictionary<string, IBackend> { [ConnectionKinds.Sql] = backend });

        var root = await tree.ChildrenAsync("", default);
        Assert.Equal(["env:dev", "env:empty", "conn:c2"], root.Select(n => n.Id));
        Assert.Equal("connection", root[2].Kind);
        Assert.False(root[1].HasChildren);
        Assert.Equal("0", root[1].Meta!["connectionCount"]);
        Assert.Equal("conn:c1", Assert.Single(await tree.ChildrenAsync("env:dev", default)).Id);

        await tree.ChildrenAsync("conn:c2", default);
        Assert.Equal(("c2", "pw2", "conn:c2", 1), backend.LastCall);
    }

    [Fact]
    public void Targets_resolve_with_or_without_an_environment()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", true, []));
        store.SaveConnection("dev", new ConnectionConfig("c1", "Orders", ConnectionKinds.Sql, "srv", AuthKinds.Sql), "pw");
        store.SaveConnection(null, new ConnectionConfig("c2", "Loose", ConnectionKinds.Sql, "srv2", AuthKinds.Sql), "pw2");
        var tree = new TreeService(store, new Dictionary<string, IBackend>());

        Assert.Equal("dev", tree.ResolveTarget("conn:c1/db:Sales").Environment!.Id);
        var loose = tree.ResolveTarget("conn:c2/db:Sales");
        Assert.Null(loose.Environment);
        Assert.Equal("Sales", loose.Database);
        Assert.Equal("conn:c2", tree.ScopeOf("conn:c2/db:Sales").Connection);
        Assert.Equal("conn:c1", tree.ScopeOf("conn:c1").Connection);
    }

    [Fact]
    public async Task The_old_environment_prefixed_connection_id_is_invalid()
    {
        var tree = TreeWithOneConnection();
        Assert.Equal(RpcException.InvalidParams, (await Assert.ThrowsAsync<RpcException>(() => tree.ChildrenAsync("env:dev/conn:c1", default))).Code);
        Assert.Equal(RpcException.InvalidParams, Assert.Throws<RpcException>(() => tree.ResolveTarget("env:dev/conn:c1")).Code);
    }

    [Fact]
    public async Task Unknown_connection_is_an_operation_error()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        var tree = new TreeService(store, new Dictionary<string, IBackend>());

        var ex = await Assert.ThrowsAsync<RpcException>(() => tree.ChildrenAsync("conn:gone", default));
        Assert.Equal(RpcException.OperationFailed, ex.Code);
    }

    private TreeService TreeWithOneConnection()
    {
        var store = new ConfigStore(_path);
        store.SaveEnvironment(new EnvironmentConfig("dev", "Dev", "#000", false, []));
        store.SaveConnection("dev", new ConnectionConfig("c1", "Orders", ConnectionKinds.Sql, "srv", AuthKinds.Sql, Database: "Home"), "pw");
        return new TreeService(store, new Dictionary<string, IBackend>());
    }

    [Fact]
    public void ResolveTarget_uses_the_node_then_the_connection_default_then_an_override()
    {
        var tree = TreeWithOneConnection();
        Assert.Equal("Home", tree.ResolveTarget("conn:c1").Database);
        Assert.Equal("Sales", tree.ResolveTarget("conn:c1/db:Sales").Database);
        Assert.Equal("Other", tree.ResolveTarget("conn:c1/db:Sales", "Other").Database);
    }

    [Theory]
    [InlineData("")]
    [InlineData("bad\nname")]
    [InlineData("x129")]
    public void ResolveTarget_rejects_a_bad_database_override(string database)
    {
        var tree = TreeWithOneConnection();
        var value = database == "x129" ? new string('x', 129) : database;
        var ex = Assert.Throws<RpcException>(() => tree.ResolveTarget("conn:c1", value));
        Assert.Equal(RpcException.InvalidParams, ex.Code);
    }
}

public class SqlFormattingTests
{
    [Theory]
    [InlineData("nvarchar", -1, 0, 0, "nvarchar(max)")]
    [InlineData("nvarchar", 100, 0, 0, "nvarchar(50)")]
    [InlineData("varchar", 20, 0, 0, "varchar(20)")]
    [InlineData("decimal", 9, 18, 2, "decimal(18, 2)")]
    [InlineData("datetime2", 8, 27, 7, "datetime2(7)")]
    [InlineData("int", 4, 10, 0, "int")]
    public void Formats_types_like_ssms(string type, short maxLength, byte precision, byte scale, string expected)
    {
        Assert.Equal(expected, SqlBackend.FormatType(type, maxLength, precision, scale));
    }
}
