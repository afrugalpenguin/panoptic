using System.Text;

namespace Panoptic.Sidecar.Backends;

/// <summary>
/// A stored procedure's Script as ... texts (#406), as SSMS writes them. Pure: <see cref="SqlBackend"/> reads the procedure.
/// </summary>
public static class SqlProcedureScripts
{
    /// <param name="Definition">The text the server stored, which keeps the old name after sp_rename.</param>
    public sealed record Procedure(string Schema, string Name, string Definition, bool AnsiNulls, bool QuotedIdentifier);

    /// <param name="Name">With its @.</param>
    /// <param name="Type">As a DECLARE writes it.</param>
    public sealed record Parameter(string Name, string Type, bool Output);

    public static string Create(Procedure p) => Module(p, "CREATE");

    public static string Alter(Procedure p) => Module(p, "ALTER");

    public static string Drop(string schema, string name) => $"DROP PROCEDURE {SqlBackend.CopyName(schema, name)};\nGO\n";

    public static string DropAndCreate(Procedure p) => $"{Drop(p.Schema, p.Name)}\n{Create(p)}";

    /// <summary>
    /// A variable for each parameter, the call by name, then what came back.
    /// </summary>
    /// <param name="returnValue">False for Synapse, whose procedures return none.</param>
    public static string Execute(string schema, string name, IReadOnlyList<Parameter> parameters, bool returnValue)
    {
        // A parameter may be called @RC itself.
        var rc = "@RC";
        for (var i = 1; parameters.Any(p => p.Name.Equals(rc, StringComparison.OrdinalIgnoreCase)); i++) rc = $"@RC{i}";

        var sql = new StringBuilder();
        if (returnValue) sql.Append($"DECLARE {rc} int;\n");
        foreach (var p in parameters) sql.Append($"DECLARE {p.Name} {p.Type};\n");
        if (parameters.Count > 0)
            sql.Append("\n-- Set the parameter values here. To use a parameter's default, remove its line from EXECUTE.\n");
        if (sql.Length > 0) sql.Append('\n');

        sql.Append($"EXECUTE {(returnValue ? $"{rc} = " : "")}{SqlBackend.CopyName(schema, name)}");
        sql.Append(string.Concat(parameters.Select((p, i) => $"{(i == 0 ? "" : ",")}\n    {p.Name} = {p.Name}{(p.Output ? " OUTPUT" : "")}")));
        sql.Append(";\n");

        // A cursor variable cannot be selected.
        var results = parameters.Where(p => p.Output && p.Type != "cursor").Select(p => $"{p.Name} AS {SqlBackend.QuoteIdentifier(p.Name)}").ToList();
        if (returnValue) results.Insert(0, $"{rc} AS [Return value]");
        if (results.Count > 0) sql.Append($"\nSELECT {string.Join(", ", results)};\n");
        return sql.ToString();
    }

    /// <summary>The type a variable for the parameter is declared with: text, ntext and image cannot be local variables.</summary>
    public static string VariableType(string type) => type switch
    {
        "text" => "varchar(max)",
        "ntext" => "nvarchar(max)",
        "image" => "varbinary(max)",
        _ => type,
    };

    /// <summary>The two settings are stored with a procedure and change how it runs, so they come before it, as in SSMS.</summary>
    private static string Module(Procedure p, string verb)
    {
        static string OnOff(bool on) => on ? "ON" : "OFF";
        return $"SET ANSI_NULLS {OnOff(p.AnsiNulls)};\nGO\nSET QUOTED_IDENTIFIER {OnOff(p.QuotedIdentifier)};\nGO\n{Rewrite(p, verb)}\nGO\n";
    }

    /// <summary>
    /// The stored text with its CREATE [OR ALTER] PROC[EDURE] name replaced by the verb and the procedure's current name.
    /// Everything else, the comments before and inside the header included, stays as written.
    /// </summary>
    private static string Rewrite(Procedure p, string verb)
    {
        var s = p.Definition;
        var i = SkipTrivia(s, 0);
        var start = i;
        if (Word(s, ref i) != "CREATE") throw Unreadable(p);
        var afterVerb = i;
        var word = NextWord(s, ref i);
        if (word == "OR")
        {
            if (NextWord(s, ref i) != "ALTER") throw Unreadable(p);
            afterVerb = i;
            word = NextWord(s, ref i);
        }
        if (word is not ("PROC" or "PROCEDURE")) throw Unreadable(p);

        var nameStart = SkipTrivia(s, i);
        var nameEnd = SkipName(s, nameStart);
        var dot = SkipTrivia(s, nameEnd);
        if (dot < s.Length && s[dot] == '.')
        {
            var second = SkipTrivia(s, dot + 1);
            nameEnd = SkipName(s, second);
            if (nameEnd == second) throw Unreadable(p);
        }
        if (nameEnd == nameStart) throw Unreadable(p);

        // "PROC[name]" is legal; "ALTER PROC[dbo].[x]" would be too, so nothing needs adding between them.
        return string.Concat(s.AsSpan(0, start), verb, s.AsSpan(afterVerb, nameStart - afterVerb), string.Concat(SqlBackend.CopyName(p.Schema, p.Name), s.AsSpan(nameEnd))).TrimEnd();
    }

    private static RpcException Unreadable(Procedure p) =>
        new(RpcException.OperationFailed, $"The definition of {p.Schema}.{p.Name} does not start with CREATE PROCEDURE, so it cannot be scripted.");

    private static string NextWord(string s, ref int i)
    {
        i = SkipTrivia(s, i);
        return Word(s, ref i);
    }

    private static string Word(string s, ref int i)
    {
        var start = i;
        while (i < s.Length && char.IsLetter(s[i])) i++;
        return s[start..i].ToUpperInvariant();
    }

    /// <summary>Past one name: [a]]b], "a""b" or a regular identifier.</summary>
    private static int SkipName(string s, int i)
    {
        if (i >= s.Length) return i;
        if (s[i] is not ('[' or '"'))
        {
            while (i < s.Length && (char.IsLetterOrDigit(s[i]) || s[i] is '_' or '@' or '#' or '$')) i++;
            return i;
        }
        var close = s[i] == '[' ? ']' : '"';
        for (i++; i < s.Length; i++)
        {
            if (s[i] != close) continue;
            if (i + 1 < s.Length && s[i + 1] == close) i++;
            else return i + 1;
        }
        return i;
    }

    /// <summary>Past white space and comments; block comments nest.</summary>
    private static int SkipTrivia(string s, int i)
    {
        while (i < s.Length)
        {
            if (char.IsWhiteSpace(s[i])) i++;
            else if (string.CompareOrdinal(s, i, "--", 0, 2) == 0)
            {
                while (i < s.Length && s[i] != '\n') i++;
            }
            else if (string.CompareOrdinal(s, i, "/*", 0, 2) == 0)
            {
                var depth = 0;
                do
                {
                    if (string.CompareOrdinal(s, i, "/*", 0, 2) == 0) { depth++; i += 2; }
                    else if (string.CompareOrdinal(s, i, "*/", 0, 2) == 0) { depth--; i += 2; }
                    else i++;
                } while (depth > 0 && i < s.Length);
            }
            else break;
        }
        return Math.Min(i, s.Length);
    }
}
