// Lightweight SMTC (System Media Transport Controls) bridge + per-app volume (Windows Core Audio).
// stdout: one JSON line per tick.
// stdin : toggle | next | prev | seek:<ms> | shuffle | repeat | vol:<0-100>
// Build : csc /nologo /optimize /target:winexe /out:media.exe /r:System.Runtime.WindowsRuntime.dll ... (see build-media.ps1)
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Reflection;
using System.Linq;

// ---------------- Core Audio COM interop (only the vtable slots we need are typed) ----------------
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator
{
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice
{
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2
{
    int GetAudioSessionControl(IntPtr guid, int flags, out IntPtr ctl);
    int GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr vol);
    int GetSessionEnumerator(out IAudioSessionEnumerator e);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator
{
    int GetCount(out int count);
    int GetSession(int index, out IAudioSessionControl2 session);
}

[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2
{
    int GetState(out int state);
    int GetDisplayName(out IntPtr name);
    int SetDisplayName(IntPtr name, IntPtr ctx);
    int GetIconPath(out IntPtr path);
    int SetIconPath(IntPtr path, IntPtr ctx);
    int GetGroupingParam(out Guid g);
    int SetGroupingParam(ref Guid g, IntPtr ctx);
    int RegisterAudioSessionNotification(IntPtr n);
    int UnregisterAudioSessionNotification(IntPtr n);
    int GetSessionIdentifier(out IntPtr id);
    int GetSessionInstanceIdentifier(out IntPtr id);
    int GetProcessId(out uint pid);
}

[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume
{
    int SetMasterVolume(float level, ref Guid ctx);
    int GetMasterVolume(out float level);
    int SetMute(bool mute, ref Guid ctx);
    int GetMute(out bool mute);
}

static class Vol
{
    static Guid ctx = Guid.Empty;
    static readonly Dictionary<uint, string> names = new Dictionary<uint, string>();

    static string ProcName(uint pid)
    {
        string n;
        if (names.TryGetValue(pid, out n)) return n;
        try { n = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch { n = ""; }
        if (names.Count > 200) names.Clear();
        names[pid] = n;
        return n;
    }

    // "Spotify.exe" / "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App" / "Chrome" ... -> does process name belong to it?
    static bool Matches(string aumid, string proc)
    {
        if (string.IsNullOrEmpty(proc) || string.IsNullOrEmpty(aumid)) return false;
        string a = aumid.ToLowerInvariant();
        int i = a.IndexOf('!'); if (i > 0) a = a.Substring(0, i);
        i = a.IndexOf('_'); if (i > 0) a = a.Substring(0, i);
        if (a.EndsWith(".exe")) a = a.Substring(0, a.Length - 4);
        a = a.Substring(a.LastIndexOf('\\') + 1);
        if (a == proc) return true;
        if (proc.Length >= 4 && a.Contains(proc)) return true;
        if (a.Length >= 4 && proc.Contains(a)) return true;
        string tail = a.Substring(a.LastIndexOf('.') + 1);           // "appleinc.applemusicwin" -> "applemusicwin"
        return tail.Length >= 4 && (tail.StartsWith(proc) || proc.StartsWith(tail));
    }

    static List<ISimpleAudioVolume> Find(string aumid)
    {
        var list = new List<ISimpleAudioVolume>();
        var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo();
        IMMDevice dev;
        if (en.GetDefaultAudioEndpoint(0 /*render*/, 1 /*multimedia*/, out dev) != 0 || dev == null) return list;
        Guid iid = typeof(IAudioSessionManager2).GUID; object o;
        if (dev.Activate(ref iid, 23 /*CLSCTX_ALL*/, IntPtr.Zero, out o) != 0) return list;
        IAudioSessionEnumerator se;
        if (((IAudioSessionManager2)o).GetSessionEnumerator(out se) != 0) return list;
        int n; se.GetCount(out n);
        for (int k = 0; k < n; k++)
        {
            IAudioSessionControl2 s;
            if (se.GetSession(k, out s) != 0 || s == null) continue;
            uint pid; s.GetProcessId(out pid);
            if (pid != 0 && Matches(aumid, ProcName(pid))) list.Add((ISimpleAudioVolume)s);
        }
        return list;
    }

    // returns 0..100, or -1 if no audio session belongs to this app
    public static int Get(string aumid)
    {
        try
        {
            float best = -1;
            foreach (var v in Find(aumid)) { float l; bool m; v.GetMasterVolume(out l); v.GetMute(out m); best = Math.Max(best, m ? 0 : l); }
            return best < 0 ? -1 : (int)Math.Round(best * 100);
        }
        catch { return -1; }
    }

    public static void Set(string aumid, int pct)
    {
        try
        {
            float l = Math.Max(0, Math.Min(100, pct)) / 100f;
            foreach (var v in Find(aumid)) { v.SetMasterVolume(l, ref ctx); if (l > 0) v.SetMute(false, ref ctx); }
        }
        catch { }
    }
}

static class Program
{
    static StreamWriter Out;

    static string Esc(string s)
    {
        if (s == null) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.AppendFormat("\\u{0:x4}", (int)c); else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    static Type WT(string name, string asm) { return Type.GetType(name + ", " + asm + ", ContentType=WindowsRuntime"); }
    static MethodInfo asTaskOp;
    static MethodInfo asStreamRead;

    // Await a WinRT IAsyncOperation<T> without compile-time WinRT references.
    static object Await(object op, Type resultType)
    {
        var task = (Task)asTaskOp.MakeGenericMethod(resultType).Invoke(null, new object[] { op });
        if (!task.Wait(4000)) return null;
        return ((dynamic)task).Result;
    }

    static string Thumb(dynamic p)
    {
        try
        {
            dynamic r = p.Thumbnail;
            if (r == null) return "";
            object s = Await(r.OpenReadAsync(), WT("Windows.Storage.Streams.IRandomAccessStreamWithContentType", "Windows.Storage.Streams"));
            if (s == null) return "";
            using (var net = (Stream)asStreamRead.Invoke(null, new object[] { s }))
            using (var ms = new MemoryStream())
            {
                net.CopyTo(ms);
                if (ms.Length < 16) return "";
                var b = ms.ToArray();
                string mime = b[0] == 0x89 ? "image/png" : "image/jpeg";
                return "data:" + mime + ";base64," + Convert.ToBase64String(b);
            }
        }
        catch { return ""; }
    }

    static bool IsPlaying(dynamic s) { return ((object)s.GetPlaybackInfo().PlaybackStatus).ToString() == "Playing"; }

    // shuffle: -1 unsupported, 0 off, 1 on.  repeat: -1 unsupported, 0 none, 1 track, 2 list
    static void Modes(dynamic pi, out int shuf, out int rep)
    {
        shuf = -1; rep = -1;
        try
        {
            dynamic c = pi.Controls;
            object sv = pi.IsShuffleActive, rv = pi.AutoRepeatMode;
            if ((bool)c.IsShuffleEnabled || sv != null) shuf = sv != null && (bool)sv ? 1 : 0;
            if ((bool)c.IsRepeatEnabled || rv != null) rep = rv != null ? Convert.ToInt32(rv) : 0;
        }
        catch { }
    }

    static void Main()
    {
        Out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };

        asTaskOp = typeof(WindowsRuntimeSystemExtensions).GetMethods().First(m =>
            m.Name == "AsTask" && m.GetParameters().Length == 1 && m.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1");
        asStreamRead = typeof(WindowsRuntimeStreamExtensions).GetMethod("AsStreamForRead",
            new Type[] { WT("Windows.Storage.Streams.IInputStream", "Windows.Storage.Streams") });

        var queue = new ConcurrentQueue<string>();
        var reader = new Thread(() =>
        {
            try { string l; while ((l = Console.In.ReadLine()) != null) queue.Enqueue(l); } catch { }
            queue.Enqueue("__quit");
        }) { IsBackground = true };
        reader.Start();

        Type mgrT = WT("Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager", "Windows.Media.Control");
        Type propsT = WT("Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties", "Windows.Media.Control");
        Type repT = WT("Windows.Media.MediaPlaybackAutoRepeatMode", "Windows.Media");
        dynamic mgr = Await(mgrT.GetMethod("RequestAsync").Invoke(null, null), mgrT);

        string lastKey = "", thumb = "", volApp = "";
        int tick = 0, thumbTries = 0, idleMs = 400, vol = -1, noneStreak = 0;

        while (true)
        {
            tick++;
            try
            {
                dynamic cur = mgr.GetCurrentSession();
                dynamic sess = null;
                if (cur != null && IsPlaying(cur)) sess = cur;
                else
                    foreach (dynamic s in mgr.GetSessions())
                        if (IsPlaying(s)) { sess = s; break; }
                if (sess == null) sess = cur;

                string cmd;
                while (queue.TryDequeue(out cmd))
                {
                    if (cmd == "__quit") return;
                    if (sess == null) continue;
                    if (cmd == "toggle") Await(sess.TryTogglePlayPauseAsync(), typeof(bool));
                    else if (cmd == "next") Await(sess.TrySkipNextAsync(), typeof(bool));
                    else if (cmd == "prev") Await(sess.TrySkipPreviousAsync(), typeof(bool));
                    else if (cmd == "shuffle")
                    {
                        int sh, rp; Modes(sess.GetPlaybackInfo(), out sh, out rp);
                        if (sh >= 0) Await(sess.TryChangeShuffleActiveAsync(sh == 0), typeof(bool));
                    }
                    else if (cmd == "repeat")
                    {
                        int sh, rp; Modes(sess.GetPlaybackInfo(), out sh, out rp);
                        if (rp >= 0 && repT != null)
                        {
                            int next = rp == 0 ? 2 : rp == 2 ? 1 : 0;     // none -> list -> track -> none
                            Await(sess.TryChangeAutoRepeatModeAsync((dynamic)Enum.ToObject(repT, next)), typeof(bool));
                        }
                    }
                    else if (cmd.StartsWith("seek:"))
                    {
                        long ms; if (long.TryParse(cmd.Substring(5), out ms)) Await(sess.TryChangePlaybackPositionAsync(ms * 10000), typeof(bool));
                    }
                    else if (cmd.StartsWith("vol:"))
                    {
                        int v; if (int.TryParse(cmd.Substring(4), out v)) { Vol.Set((string)sess.SourceAppUserModelId, v); vol = Math.Max(0, Math.Min(100, v)); }
                    }
                }

                if (sess == null)
                {
                    noneStreak++;
                    Out.WriteLine("{\"none\":true}");
                    idleMs = noneStreak < 10 ? 300 : 1200;
                }
                else
                {
                    noneStreak = 0;
                    dynamic props = Await(sess.TryGetMediaPropertiesAsync(), propsT);
                    string title = props != null ? (string)props.Title : "";
                    string artist = props != null ? (string)props.Artist : "";
                    string album = props != null ? (string)props.AlbumTitle : "";
                    string app = (string)sess.SourceAppUserModelId;
                    string key = app + "|" + title + "|" + artist;
                    dynamic pi = sess.GetPlaybackInfo();
                    bool playing = ((object)pi.PlaybackStatus).ToString() == "Playing";
                    int shuf, rep; Modes(pi, out shuf, out rep);

                    dynamic tl = sess.GetTimelineProperties();
                    double dur = Math.Max(0, ((TimeSpan)tl.EndTime - (TimeSpan)tl.StartTime).TotalMilliseconds);
                    double pos = ((TimeSpan)tl.Position - (TimeSpan)tl.StartTime).TotalMilliseconds;
                    if (playing) pos += (DateTimeOffset.UtcNow - (DateTimeOffset)tl.LastUpdatedTime).TotalMilliseconds;
                    pos = Math.Max(0, pos);
                    if (dur > 0 && pos > dur) pos = dur;

                    if (key != lastKey) { lastKey = key; thumb = ""; thumbTries = 0; }
                    bool newArt = false;
                    if (props != null && (thumbTries == 0 || (thumbTries < 12 && tick % 3 == 0) || tick % 25 == 0))
                    {
                        thumbTries++;
                        string t = Thumb(props);
                        if (t != "" && t != thumb) { thumb = t; newArt = true; }
                    }

                    // volume is comparatively expensive (COM enumeration) -> refresh every ~2 s or when the app changes
                    if (app != volApp || tick % 5 == 0) { volApp = app; vol = Vol.Get(app); }

                    var sb = new StringBuilder(256);
                    sb.Append("{\"none\":false,\"key\":\"").Append(Esc(key)).Append("\",\"title\":\"").Append(Esc(title))
                      .Append("\",\"artist\":\"").Append(Esc(artist)).Append("\",\"album\":\"").Append(Esc(album))
                      .Append("\",\"app\":\"").Append(Esc(app)).Append("\",\"playing\":").Append(playing ? "true" : "false")
                      .Append(",\"pos\":").Append((long)pos).Append(",\"dur\":").Append((long)dur)
                      .Append(",\"shuf\":").Append(shuf).Append(",\"rep\":").Append(rep).Append(",\"vol\":").Append(vol);
                    if (newArt) sb.Append(",\"art\":\"").Append(thumb).Append("\"");
                    sb.Append("}");
                    Out.WriteLine(sb.ToString());
                    idleMs = playing ? 400 : 900;
                }
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("tick error: " + e.Message);
            }
            Thread.Sleep(idleMs);
        }
    }
}
