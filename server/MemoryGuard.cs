using System.Globalization;

namespace Emby.Plugins.MultiWindow;

public sealed class GuardPolicy
{
    public bool Enabled { get; set; } = true;
    public int Reserve { get; set; } = 4096;
    public int Critical { get; set; } = 1024;
    public int Downloads { get; set; } = 2;
    public int Transcodes { get; set; } = 2;
    public int Recovery { get; set; } = 30;
    internal bool Valid() => Reserve is >= 512 and <= 262144 && Critical >= 128 &&
        2 * (long)Critical < Reserve && Downloads is >= 1 and <= 16 &&
        Transcodes is >= 1 and <= 16 && Recovery is >= 5 and <= 300;
}

internal record MemorySample(long Available, long Total, long Swap, long SwapTotal, double Stall, double SwapRate)
{
    private static long lastPages, lastTime;
    public static MemorySample Read(long now)
    {
        long available = -1, total = 0, swap = 0, free = 0;
        double stall = 0, rate = 0;
        // Only kernel counters. Never enumerate storage or open media files.
        if (OperatingSystem.IsLinux())
        {
            try
            {
                var values = File.ReadLines("/proc/meminfo").Select(line => line.Split(' ', StringSplitOptions.RemoveEmptyEntries))
                    .ToDictionary(p => p[0], p => long.Parse(p[1]) / 1024);
                total = values["MemTotal:"];
                swap = values["SwapTotal:"];
                free = values["SwapFree:"];
                available = values.GetValueOrDefault("MemAvailable:", -1);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or KeyNotFoundException or FormatException) { }
            try
            {
                var pages = File.ReadLines("/proc/vmstat").Where(s => s.StartsWith("pswpin ") || s.StartsWith("pswpout "))
                    .Sum(s => long.Parse(s.Split(' ')[1]));
                if (lastTime > 0 && now > lastTime)
                    rate = Math.Max(0, pages - lastPages) * (double)Environment.SystemPageSize / 1048576 * 1000 / (now - lastTime);
                lastPages = pages;
                lastTime = now;
                var psi = File.ReadLines("/proc/pressure/memory").FirstOrDefault(s => s.StartsWith("some "));
                if (psi != null) double.TryParse(psi.Split(' ')[1].Split('=')[1], CultureInfo.InvariantCulture, out stall);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or FormatException or IndexOutOfRangeException) { }
        }
        return new(available, total, swap - free, swap, stall, rate);
    }
}

internal sealed class MemoryGuard
{
    private record Lease(string Kind, long Expiry);
    private readonly Dictionary<string, Lease> leases = new();
    // A release may overtake an in-flight acquire or renewal on another
    // connection. Ticket IDs are random, single-use and scoped to the user.
    private readonly Dictionary<string, long> retired = new();
    private long? healthySince;
    private long lastCheck, nextStart, rampUntil;
    private int recoveringTo;
    public int Level { get; private set; }
    public int Downloads => leases.Values.Count(l => l.Kind is "cache" or "both");
    public int Transcodes => leases.Values.Count(l => l.Kind is "stream" or "both");
    public int Delay { get; private set; }
    public void Update(GuardPolicy p, MemorySample m, long now)
    {
        foreach (var key in retired.Where(k => k.Value <= now).Select(k => k.Key).ToArray()) retired.Remove(key);
        foreach (var key in leases.Where(k => k.Value.Expiry <= now).Select(k => k.Key).ToArray()) leases.Remove(key);
        int raw = m.Available < 0 ? 0 : m.Available < p.Critical ? 3 :
            m.Available < p.Reserve / 2 ? 2 : m.Available < p.Reserve ? 1 : 0;
        if (m.Stall >= 10 || m.SwapRate >= 32) raw = Math.Max(raw, 2);
        else if (m.Stall >= 2 || m.SwapRate >= 4) raw = Math.Max(raw, 1);
        if (now - lastCheck > 15000) healthySince = null;
        lastCheck = now;
        Delay = 0;
        if (!p.Enabled) { Level = 0; healthySince = null; return; }
        if (raw >= Level) { Level = raw; healthySince = null; return; }
        // A lower target needs its own stable interval, even if another
        // pressure band was about to finish recovering.
        if (recoveringTo != raw) { recoveringTo = raw; healthySince = null; }
        healthySince ??= now;
        Delay = Math.Max(0, p.Recovery - (int)((now - healthySince.Value) / 1000));
        if (Delay == 0) { Level = raw; healthySince = null; nextStart = now; rampUntil = now + 10000; }
    }
    public void Release(string key)
    {
        leases.Remove(key);
        if (retired.Count >= 8192) retired.Remove(retired.First().Key);
        retired[key] = lastCheck + 120000;
    }
    public bool Admit(GuardPolicy p, string key, string kind, long now)
    {
        if (retired.ContainsKey(key)) return false;
        if (kind == "direct") return Level < 3;
        if (leases.TryGetValue(key, out var old))
        {
            if (old.Kind != kind) return false;
            if (Level == 3 && kind != "stream") { Release(key); return false; }
        }
        else
        {
            if (Level >= 2 || (p.Enabled && now < nextStart && kind != "stream")) return false;
            if (kind is "cache" or "both" && Downloads >= (Level == 1 ? 1 : p.Downloads)) return false;
            if (kind is "stream" or "both" && Transcodes >= (Level == 1 ? 1 : p.Transcodes)) return false;
            if (p.Enabled && now < rampUntil && kind != "stream") nextStart = now + 1000;
        }
        leases[key] = new(kind, now + 90000);
        return true;
    }
}
