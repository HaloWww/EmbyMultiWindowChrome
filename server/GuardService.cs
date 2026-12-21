using System.Text.Json;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Controller.Api;
using MediaBrowser.Controller.Library;
using MediaBrowser.Controller.Net;
using MediaBrowser.Model.Services;

namespace Emby.Plugins.MultiWindow;

[Route("/MultiWindow/Guard/Check", "POST")]
[Authenticated]
public sealed class GuardRequest
{
    public string Action { get; set; } = "status";
    public string? Ticket { get; set; }
    public string[]? Tickets { get; set; }
    public string? Kind { get; set; }
    public GuardPolicy? Settings { get; set; }
}

public sealed class GuardResult
{
    public string? Scope { get; set; }
    public bool Granted { get; set; }
    public int Level { get; set; }
    public int Delay { get; set; }
    public bool Monitored { get; set; }
    public GuardPolicy? Settings { get; set; }
    public long Available { get; set; }
    public long Total { get; set; }
    public long Swap { get; set; }
    public long SwapTotal { get; set; }
    public long WorkingSet { get; set; }
    public double Stall { get; set; }
    public double SwapRate { get; set; }
    public int Downloads { get; set; }
    public int Transcodes { get; set; }
}

public sealed class GuardService : BaseApiService
{
    private static readonly MemoryGuard Scheduler = new();
    private static readonly Dictionary<string, string> Scopes = new();
    private static GuardPolicy? policy;
    private static MemorySample? memory;
    private static long sampled;
    private readonly IAuthorizationContext auth;
    private readonly IUserManager users;
    private readonly string path;

    public GuardService(IAuthorizationContext auth, IUserManager users, IApplicationPaths paths)
    {
        this.auth = auth;
        this.users = users;
        path = Path.Combine(paths.ProgramDataPath, "config", "multiwindow-guard.json");
    }

    private GuardPolicy Load()
    {
        try
        {
            if (File.Exists(path) && JsonSerializer.Deserialize<GuardPolicy>(File.ReadAllText(path)) is { } p && p.Valid()) return p;
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { }
        return new();
    }

    public object? Post(GuardRequest request)
    {
        var uid = auth.GetAuthorizationInfo(Request).UserId;
        var admin = uid > 0 && users.GetUserById(uid)?.Policy.IsAdministrator == true;
        object? Error(int code) { Request.Response.StatusCode = code; return null; }
        if (request.Action is not ("status" or "save" or "acquire" or "release" or "close")) return Error(400);
        if (request.Action == "close" && (request.Tickets is not { Length: >= 1 and <= 32 } ||
            request.Tickets.Any(t => !Guid.TryParseExact(t, "N", out _)))) return Error(400);
        if (request.Action is "acquire" or "release" && !Guid.TryParseExact(request.Ticket, "N", out _)) return Error(400);
        if (request.Action == "acquire" && request.Kind is not ("direct" or "cache" or "stream" or "both")) return Error(400);
        lock (Scheduler)
        {
            policy ??= Load();
            if (request.Action == "save")
            {
                if (!admin) return Error(403);
                if (request.Settings is not { } settings || !settings.Valid()) return Error(400);
                File.WriteAllText(path + ".new", JsonSerializer.Serialize(settings));
                File.Move(path + ".new", path, true);
                policy = settings;
            }
            long now = Environment.TickCount64;
            if (memory == null || now - sampled >= 2000)
            {
                memory = MemorySample.Read(now);
                sampled = now;
            }
            Scheduler.Update(policy, memory, now);
            var key = uid + "/" + request.Ticket;
            if (request.Action == "close")
                foreach (var id in request.Tickets!) Scheduler.Release(uid + "/" + id);
            if (request.Action == "release") Scheduler.Release(key);
            var result = new GuardResult {
                Granted = request.Action != "acquire" || Scheduler.Admit(policy, key, request.Kind!, now),
                Level = Scheduler.Level, Delay = Scheduler.Delay, Monitored = memory.Available >= 0
            };
            // Unpredictable worker namespace per logged-in user, valid for
            // this server lifetime. Never pass an Emby token to the worker.
            if (uid > 0 && request.Action is "status" or "acquire")
            {
                var identity = uid.ToString();
                if (!Scopes.TryGetValue(identity, out var scope))
                    Scopes[identity] = scope = Guid.NewGuid().ToString("N");
                result.Scope = scope;
            }
            if (admin && request.Action is "status" or "save")
            {
                result.Settings = policy;
                result.Available = memory.Available;
                result.Total = memory.Total;
                result.Swap = memory.Swap;
                result.SwapTotal = memory.SwapTotal;
                result.Stall = memory.Stall;
                result.SwapRate = Math.Round(memory.SwapRate, 2);
                result.WorkingSet = Environment.WorkingSet / 1048576;
                result.Downloads = Scheduler.Downloads;
                result.Transcodes = Scheduler.Transcodes;
            }
            return result;
        }
    }
}
