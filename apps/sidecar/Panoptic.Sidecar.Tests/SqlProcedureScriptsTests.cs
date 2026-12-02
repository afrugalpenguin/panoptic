using Panoptic.Sidecar.Backends;
using Panoptic.Sidecar.Query;
using static Panoptic.Sidecar.Backends.SqlProcedureScripts;

namespace Panoptic.Sidecar.Tests;

/// <summary>A stored procedure's Script as ... menu (#406).</summary>
public sealed class SqlProcedureScriptsTests
{
    private static readonly Credentials NoEntra = new(_ => throw new InvalidOperationException("Entra not expected in tests"));

    private static Procedure Proc(string definition, string schema = "sales", string name = "GetOrders") => new(schema, name, definition, true, true);

    private static string Body(string script) => script.Split("GO\n")[2].TrimEnd();

    [Fact]
    public void Create_and_alter_carry_the_settings_the_procedure_was_made_with()
    {
        var p = Proc("CREATE PROCEDURE sales.GetOrders AS SELECT 1;") with { AnsiNulls = false };

        Assert.Equal("SET ANSI_NULLS OFF;\nGO\nSET QUOTED_IDENTIFIER ON;\nGO\nCREATE PROCEDURE [sales].[GetOrders] AS SELECT 1;\nGO\n", Create(p));
        Assert.Equal("SET ANSI_NULLS OFF;\nGO\nSET QUOTED_IDENTIFIER ON;\nGO\nALTER PROCEDURE [sales].[GetOrders] AS SELECT 1;\nGO\n", Alter(p));
        Assert.Equal("DROP PROCEDURE [sales].[GetOrders];\nGO\n\n" + Create(p), DropAndCreate(p));
    }

    [Theory]
    [InlineData("create proc GetOrders as select 1", "ALTER proc [sales].[GetOrders] as select 1")]
    [InlineData("CREATE OR ALTER PROCEDURE [sales].[GetOrders]\r\n@Id int AS SELECT 1", "ALTER PROCEDURE [sales].[GetOrders]\r\n@Id int AS SELECT 1")]
    [InlineData("CREATE   PROCEDURE sales . GetOrders AS SELECT 1", "ALTER   PROCEDURE [sales].[GetOrders] AS SELECT 1")]
    [InlineData("CREATE PROC[sales].[GetOrders]AS SELECT 1", "ALTER PROC[sales].[GetOrders]AS SELECT 1")]
    [InlineData("CREATE PROC \"sales\".\"Get\"\"Orders\" AS SELECT 1", "ALTER PROC [sales].[GetOrders] AS SELECT 1")]
    [InlineData("CREATE PROC sales.GetOrders;1 AS SELECT 1", "ALTER PROC [sales].[GetOrders];1 AS SELECT 1")]
    public void Alter_replaces_only_the_verb_and_the_name(string definition, string expected) =>
        Assert.Equal(expected, Body(Alter(Proc(definition))));

    [Fact]
    public void Comments_before_and_in_the_header_are_kept_and_never_mistaken_for_it()
    {
        const string definition = "-- CREATE PROCEDURE old\n/* create /* nested */ proc x */\nCREATE /* why */ PROCEDURE -- the name\n  sales.GetOrders\nAS\n-- CREATE PROCEDURE sales.GetOrders\nSELECT 'CREATE PROCEDURE'";

        Assert.Equal(
            "-- CREATE PROCEDURE old\n/* create /* nested */ proc x */\nALTER /* why */ PROCEDURE -- the name\n  [sales].[GetOrders]\nAS\n-- CREATE PROCEDURE sales.GetOrders\nSELECT 'CREATE PROCEDURE'",
            Body(Alter(Proc(definition))));
    }

    [Fact]
    public void A_renamed_procedure_is_scripted_under_its_current_name()
    {
        var renamed = Proc("CREATE PROCEDURE dbo.OldName AS SELECT 1", "dbo", "New]Name");

        Assert.Equal("ALTER PROCEDURE [dbo].[New]]Name] AS SELECT 1", Body(Alter(renamed)));
        Assert.DoesNotContain("OldName", DropAndCreate(renamed));
    }

    [Theory]
    [InlineData("")]
    [InlineData("/* never closed")]
    [InlineData("CREATE VIEW v AS SELECT 1")]
    [InlineData("CREATE OR REPLACE PROCEDURE p AS SELECT 1")]
    [InlineData("CREATE PROCEDURE")]
    [InlineData("CREATE PROCEDURE dbo.")]
    public void Text_that_is_not_a_procedure_is_refused(string definition) =>
        Assert.Throws<RpcException>(() => Alter(Proc(definition)));

    [Fact]
    public void Execute_declares_passes_and_shows_every_parameter()
    {
        var script = Execute("sales", "Close", [new("@OrderId", "int", false), new("@Total", "decimal(18, 2)", true)], returnValue: true);

        Assert.Equal("""
            DECLARE @RC int;
            DECLARE @OrderId int;
            DECLARE @Total decimal(18, 2);

            -- Set the parameter values here. To use a parameter's default, remove its line from EXECUTE.

            EXECUTE @RC = [sales].[Close]
                @OrderId = @OrderId,
                @Total = @Total OUTPUT;

            SELECT @RC AS [Return value], @Total AS [@Total];

            """.ReplaceLineEndings("\n"), script);
        // A read-only environment still lets it run (and rolls it back).
        Assert.Null(ReadOnlyScript.FindForbidden(script));
    }

    [Fact]
    public void Execute_without_parameters_is_just_the_call()
    {
        Assert.Equal("DECLARE @RC int;\n\nEXECUTE @RC = [dbo].[p];\n\nSELECT @RC AS [Return value];\n", Execute("dbo", "p", [], returnValue: true));
        Assert.Equal("EXECUTE [dbo].[p];\n", Execute("dbo", "p", [], returnValue: false));
    }

    [Fact]
    public void Execute_copes_with_a_parameter_called_rc_and_with_cursors()
    {
        var script = Execute("dbo", "p", [new("@rc", "int", false), new("@c", "cursor", true)], returnValue: true);

        Assert.Contains("DECLARE @RC1 int;\nDECLARE @rc int;\nDECLARE @c cursor;", script);
        Assert.Contains("EXECUTE @RC1 = ", script);
        Assert.EndsWith("\nSELECT @RC1 AS [Return value];\n", script);
    }

    [Theory]
    [InlineData("conn:c/db:Orders/f:tables/o:dbo%1FCustomer")]
    [InlineData("conn:c/db:Orders")]
    [InlineData("conn:c")]
    public async Task Only_a_stored_procedure_can_be_scripted(string node)
    {
        var c = new ConnectionConfig("c", "c", ConnectionKinds.Sql, "never-contacted.invalid", AuthKinds.Sql);

        var ex = await Assert.ThrowsAsync<RpcException>(() => new SqlBackend(NoEntra).OpeningTextAsync(c, null, NodePath.Parse(node), 1, "scriptDrop", default));

        Assert.Equal(RpcException.InvalidParams, ex.Code);
    }

    // --- Against the dev SQL Server, in tempdb: other tests check that Orders does not change while they run ---

    private static ConnectionConfig DevSql => new("sql1", "dev sql", ConnectionKinds.Sql, "127.0.0.1,14333", AuthKinds.Sql, User: "sa", TrustServerCertificate: true);

    private static Task<string?> Script(string schema, string name, string action) =>
        new SqlBackend(NoEntra).OpeningTextAsync(DevSql, SqlFactAttribute.Password, NodePath.Parse("conn:sql1/db:tempdb/f:programmability/f:procs").Child("o", schema, name), 1, action, default);

    private static async Task<object?> Run(string sql)
    {
        await using var conn = await new SqlBackend(NoEntra).OpenAsync(DevSql, SqlFactAttribute.Password, "tempdb", default);
        object? last = null;
        foreach (var batch in BatchSplitter.SplitWithLines(sql))
        {
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = batch.Text;
            last = await cmd.ExecuteScalarAsync();
        }
        return last;
    }

    [SqlFact, Trait("Category", "SqlIntegration")]
    public async Task Every_script_of_a_renamed_procedure_runs_on_the_server()
    {
        var name = $"script_{Guid.NewGuid():N}";
        var type = $"ids_{Guid.NewGuid():N}";
        await Run($"""
            CREATE TYPE dbo.{type} AS TABLE (Id int);
            GO
            SET QUOTED_IDENTIFIER OFF
            GO
            -- header
            CREATE OR ALTER PROC dbo.{name}_old @Name nvarchar(20) = N'x', @Ids dbo.{type} READONLY, @Note text = NULL, @Big decimal(9, 3) OUTPUT AS
            SET @Big = 1.5; RETURN 7;
            GO
            EXEC sp_rename 'dbo.{name}_old', '{name}';
            """);
        try
        {
            var execute = (await Script("dbo", name, "scriptExecute"))!;
            Assert.Contains("DECLARE @Name nvarchar(20);", execute);
            Assert.Contains($"DECLARE @Ids [dbo].[{type}];", execute);
            Assert.Contains("DECLARE @Note varchar(max);", execute);
            Assert.Contains("@Big = @Big OUTPUT", execute);
            Assert.Equal(7, await Run(execute));

            var alter = (await Script("dbo", name, "scriptAlter"))!;
            Assert.Contains("SET QUOTED_IDENTIFIER OFF", alter);
            await Run(alter.Replace("RETURN 7", "RETURN 8"));
            Assert.Equal(8, await Run(execute));
            Assert.Equal(DBNull.Value, await Run($"SELECT OBJECT_ID('dbo.{name}_old')"));

            await Run((await Script("dbo", name, "scriptDropCreate"))!);
            Assert.Equal(8, await Run(execute));
            var create = (await Script("dbo", name, "scriptCreate"))!;
            await Run((await Script("dbo", name, "scriptDrop"))!);
            Assert.Contains("no longer exists", (await Assert.ThrowsAsync<RpcException>(() => Script("dbo", name, "scriptExecute"))).Message);
            await Run(create);
            Assert.Equal(8, await Run(execute));
        }
        finally
        {
            await Run($"DROP PROCEDURE IF EXISTS dbo.{name}, dbo.{name}_old; DROP TYPE dbo.{type};");
        }
    }

    [SqlFact, Trait("Category", "SqlIntegration")]
    public async Task An_encrypted_procedure_says_so_and_can_still_be_run_and_dropped()
    {
        var name = $"script_{Guid.NewGuid():N}";
        await Run($"CREATE PROCEDURE dbo.{name} WITH ENCRYPTION AS RETURN 3;");
        try
        {
            Assert.Contains("encrypted", (await Assert.ThrowsAsync<RpcException>(() => Script("dbo", name, "scriptAlter"))).Message);
            Assert.Equal(3, await Run((await Script("dbo", name, "scriptExecute"))!));
            await Run((await Script("dbo", name, "scriptDrop"))!);
        }
        finally
        {
            await Run($"DROP PROCEDURE IF EXISTS dbo.{name};");
        }
    }
}
