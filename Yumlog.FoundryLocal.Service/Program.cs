using Microsoft.AI.Foundry.Local;
using Microsoft.Extensions.Logging.Abstractions;

const string DefaultUrl = "http://127.0.0.1:52495";
const string DefaultModel = "qwen3-0.6b";

var url = ArgumentValue(args, "--url", DefaultUrl);
var modelAlias = ArgumentValue(args, "--model", DefaultModel);
var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", ".."));
var modelCache = Path.GetFullPath(Path.Combine(root, "sdk_v2", "cpp", "build", "foundry-analysis", "models"));
var appData = Path.Combine(root, "sdk_v2", "cpp", "build", "foundry-analysis", "yumlog-service");
var logs = Path.Combine(root, "sdk_v2", "cpp", "build", "foundry-analysis", "logs");

if (!Uri.TryCreate(url, UriKind.Absolute, out var endpoint)
    || endpoint.Scheme != Uri.UriSchemeHttp
    || endpoint.Host != "127.0.0.1"
    || endpoint.AbsolutePath != "/")
{
    throw new ArgumentException("--url must be an HTTP 127.0.0.1 origin.");
}

Directory.CreateDirectory(appData);
Directory.CreateDirectory(logs);

using var shutdown = new CancellationTokenSource();
Console.CancelKeyPress += (_, eventArgs) =>
{
    eventArgs.Cancel = true;
    shutdown.Cancel();
};

var configuration = new Configuration
{
    AppName = "yumlog-foundry-local",
    AppDataDir = appData,
    ModelCacheDir = modelCache,
    LogsDir = logs,
    LogLevel = LogLevel.Warning,
    Web = new Configuration.WebService { Urls = endpoint.GetLeftPart(UriPartial.Authority) }
};

await FoundryLocalManager.CreateAsync(configuration, NullLogger.Instance, shutdown.Token);
using var manager = FoundryLocalManager.Instance;
var catalog = await manager.GetCatalogAsync(shutdown.Token);
var model = await catalog.GetModelAsync(modelAlias, shutdown.Token)
    ?? throw new InvalidOperationException($"Foundry Local model '{modelAlias}' was not found in the catalog.");

if (!await model.IsCachedAsync(shutdown.Token))
{
    await model.DownloadAsync(
        progress => Console.WriteLine($"Downloading {modelAlias}: {progress:F1}%"),
        shutdown.Token);
}

await model.LoadAsync(shutdown.Token);
await manager.StartWebServiceAsync(shutdown.Token);
Console.WriteLine($"Yumlog Foundry Local ready at {string.Join(',', manager.Urls ?? [])} with model {modelAlias}.");
Console.WriteLine("Public Yumlog endpoint: http://127.0.0.1:5118/foundry_local");

try
{
    await Task.Delay(Timeout.InfiniteTimeSpan, shutdown.Token);
}
catch (OperationCanceledException)
{
}
finally
{
    await manager.StopWebServiceAsync();
    if (await model.IsLoadedAsync()) await model.UnloadAsync();
}

static string ArgumentValue(string[] values, string name, string fallback)
{
    var index = Array.FindIndex(values, value => string.Equals(value, name, StringComparison.OrdinalIgnoreCase));
    if (index < 0) return fallback;
    if (index + 1 >= values.Length || string.IsNullOrWhiteSpace(values[index + 1]))
        throw new ArgumentException($"{name} requires a value.");
    return values[index + 1];
}
