using System.Security.Cryptography;
using System.Text.Json;

namespace Panoptic.Sidecar;

/// <summary>
/// The open query tabs, kept for the next start (#403) in one DPAPI-encrypted file beside the store (current user scope,
/// like it). Apart from the store because it is rewritten as the user types, and so that turning the setting off can
/// delete it.
/// </summary>
public sealed class TabStore(string path)
{
    /// <summary>Characters in one tab, and in all of them: each save sends and rewrites every tab. Mirrored in query/tab-keeper.ts.</summary>
    public const int MaxTextLength = 1_000_000;
    public const int MaxTotalLength = 5_000_000;
    public const int MaxTabs = 500;

    private static readonly byte[] Entropy = "panoptic.tabs.v1"u8.ToArray();
    private readonly Lock _lock = new();

    /// <summary>store.tabs.bin for store.bin, so each store has its own.</summary>
    public static string PathFor(string storePath) => Path.ChangeExtension(storePath, ".tabs.bin");

    /// <summary>
    /// The kept tabs. A file that cannot be decrypted or parsed is moved aside and reported; one that cannot be opened
    /// throws, so the caller does not go on to write over it.
    /// </summary>
    public (SavedTab[] Tabs, string? Problem) Load()
    {
        lock (_lock)
        {
            if (!File.Exists(path)) return ([], null);
            var bytes = File.ReadAllBytes(path);
            try
            {
                var json = ProtectedData.Unprotect(bytes, Entropy, DataProtectionScope.CurrentUser);
                var file = JsonSerializer.Deserialize(json, SidecarJson.Default.SavedTabs);
                if (IsUsable(file)) return (file!.Tabs, null);
            }
            catch (Exception ex) when (ex is CryptographicException or JsonException) { }
            File.Move(path, path + ".corrupt", overwrite: true);
            return ([], $"The query tabs from last time could not be read. The file was moved to {path}.corrupt.");
        }
    }

    /// <summary>
    /// Replaces the kept tabs, unless <paramref name="allowed"/> says no. It is asked under the lock, so a save that was
    /// on its way when the setting was turned off cannot write after <see cref="Delete"/>.
    /// </summary>
    public bool Save(SavedTabs tabs, Func<bool> allowed)
    {
        if (!IsUsable(tabs)) throw new RpcException(RpcException.InvalidParams, "A query tab is missing its title or text");
        if (tabs.Tabs.Length > MaxTabs || tabs.Tabs.Any(t => t.Text.Length > MaxTextLength) || tabs.Tabs.Sum(t => (long)t.Text.Length) > MaxTotalLength)
            throw new RpcException(RpcException.InvalidParams, "Too much query text to keep");
        lock (_lock)
        {
            if (!allowed()) return false;
            var json = JsonSerializer.SerializeToUtf8Bytes(tabs, SidecarJson.Default.SavedTabs);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var temp = path + ".tmp";
            // On disk before the rename, as in ConfigStore (#241).
            using (var stream = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                stream.Write(ProtectedData.Protect(json, Entropy, DataProtectionScope.CurrentUser));
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, path, overwrite: true);
            return true;
        }
    }

    /// <summary>The setting is off: nothing of the tabs stays on disk, a damaged copy included.</summary>
    public void Delete()
    {
        lock (_lock)
        {
            try
            {
                foreach (var file in new[] { path, path + ".tmp", path + ".corrupt" })
                    if (File.Exists(file)) File.Delete(file);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                throw new RpcException(RpcException.OperationFailed, $"Query tabs are no longer kept, but the file holding them could not be deleted: {ex.Message}");
            }
        }
    }

    private static bool IsUsable(SavedTabs? file) => file?.Tabs is not null && file.Tabs.All(t => t is { Title: not null, Text: not null });
}
