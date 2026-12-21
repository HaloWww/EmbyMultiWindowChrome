using Emby.Plugins.MultiWindow;

var p = new GuardPolicy();
var g = new MemoryGuard();
long now = 0;
void Check(bool ok) { if (!ok) throw new Exception($"Failed at {now}"); }
void Sample(int mb, int seconds = 5, double psi = 0, double rate = 0)
{
    now += seconds * 1000;
    g.Update(p, new MemorySample(mb, 16384, 3000, 3072, psi, rate), now);
}
bool Get(string user, string kind) => g.Admit(p, user, kind, now);
Sample(8000);
Check(Get("a", "cache") && Get("b", "both") && !Get("c", "cache"));
Check(Get("d", "stream") && !Get("e", "stream"));
Check(Get("a", "cache") && g.Downloads == 2 && g.Transcodes == 2);
Sample(3000);
Check(g.Level == 1 && Get("b", "both"));
g.Release("b");
Check(!Get("b", "both"));
g.Release("pending");
Check(!Get("pending", "cache"));
Check(!Get("c", "cache") && !Get("e", "stream"));
Sample(1800);
Check(g.Level == 2 && Get("a", "cache") && Get("z", "direct"));
Sample(700);
Check(g.Level == 3 && !Get("z", "direct") && Get("d", "stream"));
Check(!Get("a", "cache") && g.Downloads == 0);
for (int i = 0; i < 6; i++) Sample(6000);
Check(g.Level == 3 && g.Delay == 5);
Sample(6000);
Check(!Get("pending", "cache") && !Get("b", "both"));
Check(g.Level == 0 && Get("new-a", "cache") && !Get("new-b", "cache"));
Sample(6000, 1);
Check(Get("new-b", "cache"));
Sample(8000, psi: 12);
Check(g.Level == 2);
Sample(700);
Sample(8000, 95);
Check(g.Transcodes == 0 && g.Level == 3);
p.Enabled = false;
Sample(250);
Check(g.Level == 0);
p.Enabled = true;
Sample(8000, rate: 5);
Check(g.Level == 1);
Check(!new GuardPolicy { Reserve = 1024, Critical = 1024 }.Valid());
Console.WriteLine("Cross-user quotas, pressure, recovery, expiry and cancellation OK");
