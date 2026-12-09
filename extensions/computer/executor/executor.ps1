# executor.ps1 - the computer use executor of the tether (Windows only).
# One long-lived process for the whole daemon: reads JSON lines {"id","op","args"} on stdin and answers
# {"id","ok","result"|"error","ms"} on stdout, one line per request, in order.
# C# compiled on the spot by Add-Type (Windows PowerShell 5.1, C# 5: no ?. and no $"..." here).
# ASCII only in this file (PowerShell 5.1 reads a .ps1 without BOM as ANSI).
#
# Decisions proven on the bench (see the computer use bench report):
#  - screen capture is BitBlt with CAPTUREBLT (Graphics.CopyFromScreen rejects that flag);
#  - a window is captured with PrintWindow(PW_RENDERFULLCONTENT) into a 24 bit bitmap (32 bit comes out transparent) and
#    cropped to the DWM extended frame (PrintWindow returns the invisible resize border too);
#  - UI Automation runs on a worker thread (MTA) with a timeout: a modal dialog opened by Invoke would hang the loop;
#  - DPI awareness is PER_MONITOR_AWARE_V2: UIA, windows, SetCursorPos and capture all speak physical screen pixels.
# The mouse here is the person's real mouse: a click does NOT give the cursor back.
$ErrorActionPreference = 'Stop'
$boot = [Diagnostics.Stopwatch]::StartNew()

$src = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

[StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
[StructLayout(LayoutKind.Sequential)] public struct PT { public int x, y; }
[StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
[StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
[StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
  [FieldOffset(0)] public MOUSEINPUT mi;
  [FieldOffset(0)] public KEYBDINPUT ki;
  [FieldOffset(0)] public HARDWAREINPUT hi;
}
[StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
[StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
public delegate bool MonitorEnumProc(IntPtr hm, IntPtr dc, ref RECT r, IntPtr d);
public delegate object Work();

public static class Nat {
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] public static extern bool AreDpiAwarenessContextsEqual(IntPtr a, IntPtr b);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc p, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out PT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorEnumProc p, IntPtr d);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr m, int t, out uint x, out uint y);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, uint rop);
  [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")] public static extern int DwmRect(IntPtr h, int a, out RECT r, int sz);
  [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")] public static extern int DwmInt(IntPtr h, int a, out int v, int sz);
}

// The person's hands: low-level mouse and keyboard hooks on a thread of their own, with its own message loop. A callback
// only stamps the instant of the last PHYSICAL input (injected input, ours or any program's, carries LLMHF_INJECTED /
// LLKHF_INJECTED and is skipped) and hands the event on at once: a slow low-level hook stalls the person's mouse.
// SetCursorPos is not always flagged as injected, so mouse moves are also skipped while (and shortly after) an op of ours
// moves the pointer. If a hook cannot be installed the executor goes on without it; State says so in `ping` and `input`.
public static class Hook {
  public delegate IntPtr LowLevelProc(int code, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int ptx, pty; }
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetWindowsHookEx(int id, LowLevelProc p, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

  // Kept in static fields: the GC must never collect a delegate the system calls.
  static LowLevelProc mouseProc = new LowLevelProc(OnMouse);
  static LowLevelProc keyProc = new LowLevelProc(OnKey);
  static IntPtr mouseHook = IntPtr.Zero, keyHook = IntPtr.Zero;
  static long lastTicks = 0;      // DateTime.UtcNow.Ticks of the last physical input; 0 = none since the start
  static long selfUntil = 0;      // mouse moves before this instant are ours
  static volatile bool selfMoving = false;
  const long SelfGraceTicks = 100 * 10000;   // 100 ms
  public static string State = "off";

  static IntPtr OnMouse(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      int flags = Marshal.ReadInt32(l, 12);   // MSLLHOOKSTRUCT.flags
      if ((flags & 0x3) == 0) {                 // LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED
        long now = DateTime.UtcNow.Ticks;
        bool ours = w.ToInt64() == 0x200 && (selfMoving || now < Interlocked.Read(ref selfUntil));
        if (!ours) Interlocked.Exchange(ref lastTicks, now);
      }
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }

  static IntPtr OnKey(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      int flags = Marshal.ReadInt32(l, 8);    // KBDLLHOOKSTRUCT.flags
      if ((flags & 0x12) == 0) Interlocked.Exchange(ref lastTicks, DateTime.UtcNow.Ticks);   // LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }

  public static void Start() {
    try {
      ManualResetEvent ready = new ManualResetEvent(false);
      Thread th = new Thread(delegate() {
        try {
          IntPtr mod = GetModuleHandle(null);
          mouseHook = SetWindowsHookEx(14, mouseProc, mod, 0);   // WH_MOUSE_LL
          int me = Marshal.GetLastWin32Error();
          keyHook = SetWindowsHookEx(13, keyProc, mod, 0);       // WH_KEYBOARD_LL
          int ke = Marshal.GetLastWin32Error();
          if (mouseHook != IntPtr.Zero && keyHook != IntPtr.Zero) State = "on";
          else State = "failed(mouse " + (mouseHook != IntPtr.Zero ? "ok" : "err " + me) + ", keyboard " + (keyHook != IntPtr.Zero ? "ok" : "err " + ke) + ")";
        } catch (Exception e) { State = "failed(" + e.Message + ")"; }
        ready.Set();
        if (mouseHook == IntPtr.Zero && keyHook == IntPtr.Zero) return;
        MSG m;
        while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
      });
      th.IsBackground = true;
      th.Start();
      if (!ready.WaitOne(3000)) State = "failed(timeout)";
    } catch (Exception e) { State = "failed(" + e.Message + ")"; }
  }

  public static void SelfBegin() { selfMoving = true; }
  public static void SelfEnd() { Interlocked.Exchange(ref selfUntil, DateTime.UtcNow.Ticks + SelfGraceTicks); selfMoving = false; }

  // Milliseconds since the last physical input, or null when none came since the start (or no hook is on).
  public static object IdleMs() {
    long last = Interlocked.Read(ref lastTicks);
    if (last == 0) return null;
    return Math.Max(0L, (DateTime.UtcNow.Ticks - last) / 10000);
  }
}

// What the stale-image guard remembers of a capture: the delivered pixels (before any mark is drawn) and where they came from.
public class ShotRef {
  public long hwnd; public int ox, oy, srcW, srcH, w, h, stride; public byte[] px;
}

public static class Exec {
  static JavaScriptSerializer js = new JavaScriptSerializer();
  static Dictionary<int, ShotRef> refs = new Dictionary<int, ShotRef>();
  static Queue<int> refOrder = new Queue<int>();
  static int nextRef = 1;
  const int RefCap = 8;
  static bool listening = false;
  static Dictionary<string, AutomationElement> elById = new Dictionary<string, AutomationElement>();
  static Dictionary<string, string> ridToId = new Dictionary<string, string>();
  static Dictionary<uint, string> procNames = new Dictionary<uint, string>();
  static Dictionary<string, ushort> keyMap = BuildKeys();
  static int nextId = 1;
  static IDataObject savedClip = null;
  static bool clipSaved = false;
  static string[] savedFormats = new string[0];
  static double bootMs = 0;
  static string dpiState = "unset";

  public static void Boot(double ms) {
    bootMs = ms;
    bool ok = Nat.SetProcessDpiAwarenessContext(new IntPtr(-4));
    int err = Marshal.GetLastWin32Error();
    bool v2 = Nat.AreDpiAwarenessContextsEqual(Nat.GetThreadDpiAwarenessContext(), new IntPtr(-4));
    dpiState = (ok ? "set" : "failed(err " + err + ")") + (v2 ? ",PER_MONITOR_AWARE_V2" : ",not-v2");
    Hook.Start();
  }

  // An op that moves the pointer: the hook skips the mouse moves it makes (see Hook).
  static object Self(Work w) {
    Hook.SelfBegin();
    try { return w(); } finally { Hook.SelfEnd(); }
  }

  // ---------- helpers ----------
  static Dictionary<string, object> D(params object[] kv) {
    Dictionary<string, object> d = new Dictionary<string, object>();
    for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
    return d;
  }
  static Dictionary<string, object> Rc(int x, int y, int w, int h) { return D("x", x, "y", y, "w", w, "h", h); }
  static Dictionary<string, object> Rc(RECT r) { return Rc(r.left, r.top, r.right - r.left, r.bottom - r.top); }
  static string Str(Dictionary<string, object> a, string k, string d) { object o; if (a.TryGetValue(k, out o) && o != null) return Convert.ToString(o); return d; }
  static double Num(Dictionary<string, object> a, string k, double d) { object o; if (a.TryGetValue(k, out o) && o != null) return Convert.ToDouble(o); return d; }
  static int Int(Dictionary<string, object> a, string k, int d) { return (int)Math.Round(Num(a, k, d)); }
  static bool Bool(Dictionary<string, object> a, string k, bool d) { object o; if (a.TryGetValue(k, out o) && o is bool) return (bool)o; return d; }
  static Dictionary<string, object> Sub(Dictionary<string, object> a, string k) { object o; if (a.TryGetValue(k, out o)) return o as Dictionary<string, object>; return null; }
  static List<object> ListOf(Dictionary<string, object> a, string k) {
    List<object> l = new List<object>(); object o;
    if (a.TryGetValue(k, out o) && o != null && !(o is string) && o is IEnumerable) foreach (object e in (IEnumerable)o) l.Add(e);
    return l;
  }
  static IntPtr Hwnd(Dictionary<string, object> a, string k) {
    object o; if (!a.TryGetValue(k, out o) || o == null) throw new Exception("missing arg: " + k);
    return new IntPtr(Convert.ToInt64(o));
  }
  static bool Has(Dictionary<string, object> a, string k) { object o; return a.TryGetValue(k, out o) && o != null; }

  static object OnWorker(Work w, int timeoutMs) {
    object res = null; Exception err = null;
    Thread th = new Thread(delegate() { try { res = w(); } catch (Exception e) { err = e; } });
    th.IsBackground = true; th.SetApartmentState(ApartmentState.MTA); th.Start();
    if (!th.Join(timeoutMs)) throw new TimeoutException("operation exceeded " + timeoutMs + " ms (target app hung or modal dialog open)");
    if (err != null) throw new Exception(err.GetType().Name + ": " + err.Message + " [worker: " + (err.StackTrace == null ? "" : err.StackTrace.Replace("\r", "").Replace("\n", " | ")) + "]");
    return res;
  }
  static object OnSta(Work w) {
    if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA) return w();
    object res = null; Exception err = null;
    Thread th = new Thread(delegate() { try { res = w(); } catch (Exception e) { err = e; } });
    th.SetApartmentState(ApartmentState.STA); th.Start(); th.Join();
    if (err != null) throw err;
    return res;
  }
  static IntPtr RootAt(int x, int y) {
    PT p = new PT(); p.x = x; p.y = y;
    IntPtr w = Nat.WindowFromPoint(p);
    if (w == IntPtr.Zero) return IntPtr.Zero;
    IntPtr r = Nat.GetAncestor(w, 2);
    return r == IntPtr.Zero ? w : r;
  }
  static string TitleOf(IntPtr h) {
    int len = Nat.GetWindowTextLength(h);
    if (len <= 0) return "";
    StringBuilder sb = new StringBuilder(len + 2); Nat.GetWindowText(h, sb, sb.Capacity); return sb.ToString();
  }
  static string ProcOf(uint pid) {
    string n; if (procNames.TryGetValue(pid, out n)) return n;
    try { n = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { n = "?"; }
    procNames[pid] = n; return n;
  }
  static Dictionary<string, object> Cur() { PT p; Nat.GetCursorPos(out p); return D("x", p.x, "y", p.y); }

  // ---------- loop ----------
  public static void Run() {
    js.MaxJsonLength = int.MaxValue; js.RecursionLimit = 500;
    StreamReader rd = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), false, 1 << 16);
    Stream so = Console.OpenStandardOutput();
    string line;
    while ((line = rd.ReadLine()) != null) {
      if (line.Trim().Length == 0) continue;
      Stopwatch sw = Stopwatch.StartNew();
      Dictionary<string, object> resp = new Dictionary<string, object>();
      bool quit = false; object id = null;
      try {
        Dictionary<string, object> req = (Dictionary<string, object>)js.DeserializeObject(line);
        if (req.ContainsKey("id")) id = req["id"];
        string op = Str(req, "op", "");
        Dictionary<string, object> a = Sub(req, "args"); if (a == null) a = new Dictionary<string, object>();
        object res = Dispatch(op, a, ref quit);
        resp["id"] = id; resp["ok"] = true; resp["result"] = res;
      } catch (Exception e) {
        resp["id"] = id; resp["ok"] = false; resp["error"] = e.GetType().Name + ": " + e.Message;
      }
      resp["ms"] = Math.Round(sw.Elapsed.TotalMilliseconds, 1);
      byte[] b = Encoding.UTF8.GetBytes(js.Serialize(resp) + "\n");
      so.Write(b, 0, b.Length); so.Flush();
      if (quit) break;
    }
  }

  static object Dispatch(string op, Dictionary<string, object> a, ref bool quit) {
    switch (op) {
      case "ping": return D("pong", true, "protocol", 1, "pid", Process.GetCurrentProcess().Id, "apartment", Thread.CurrentThread.GetApartmentState().ToString(),
                            "bootMs", Math.Round(bootMs, 0), "dpi", dpiState, "clr", Environment.Version.ToString(), "bits", IntPtr.Size * 8, "hook", Hook.State);
      case "input": return D("hook", Hook.State, "idleMs", Hook.IdleMs());
      case "displays": return Displays();
      case "screenshot": return Screenshot(a);
      case "cursor": return Cur();
      case "click": return Self(delegate() { return Click(a); });
      case "move": return Self(delegate() { return Move(a); });
      case "drag": return Self(delegate() { return Drag(a); });
      case "mouse_down": return Self(delegate() { return MouseButton(a, true); });
      case "mouse_up": return Self(delegate() { return MouseButton(a, false); });
      case "scroll": return Self(delegate() { return Scroll(a); });
      case "type": return TypeText(a);
      case "key": return Key(a);
      case "windows": return Windows(a);
      case "elements": return OnWorker(delegate() { return Elements(a); }, Int(a, "timeoutMs", 10000));
      case "find": return OnWorker(delegate() { return Find(a); }, Int(a, "timeoutMs", 8000));
      case "open": return Open(a);
      case "act": return Act(a);
      case "clipboard": return Clip(a);
      case "focus": return Focus(a);
      case "hit": return Hit(a);
      case "close": return D("posted", Nat.PostMessage(Hwnd(a, "window"), 0x10, IntPtr.Zero, IntPtr.Zero));
      case "quit": quit = true; return D("bye", true);
      default: throw new Exception("unknown op: " + op);
    }
  }

  // ---------- displays ----------
  static object Displays() {
    List<object> mons = new List<object>(); int idx = 0;
    Nat.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr hm, IntPtr dc, ref RECT r, IntPtr d) {
      MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      Nat.GetMonitorInfo(hm, ref mi);
      uint dx = 96, dy = 96; int hr = Nat.GetDpiForMonitor(hm, 0, out dx, out dy);
      Dictionary<string, object> m = Rc(mi.rcMonitor);
      m["index"] = idx++; m["primary"] = (mi.dwFlags & 1) != 0; m["workArea"] = Rc(mi.rcWork);
      m["dpi"] = (int)dx; m["scale"] = Math.Round(dx / 96.0, 3); m["dpiHr"] = hr;
      m["logicalW"] = (int)Math.Round((mi.rcMonitor.right - mi.rcMonitor.left) * 96.0 / dx);
      m["logicalH"] = (int)Math.Round((mi.rcMonitor.bottom - mi.rcMonitor.top) * 96.0 / dx);
      mons.Add(m); return true;
    }, IntPtr.Zero);
    return D("monitors", mons,
      "virtual", Rc(Nat.GetSystemMetrics(76), Nat.GetSystemMetrics(77), Nat.GetSystemMetrics(78), Nat.GetSystemMetrics(79)),
      "dpiAwareness", dpiState);
  }

  // ---------- screenshot ----------
  static ImageCodecInfo Codec(string mime) {
    foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == mime) return c;
    throw new Exception("codec not found: " + mime);
  }
  // The default scale of a capture: min(1, max / longest side, sqrt(maxPixels / (w * h))). Mirrors captureScale in geometry.ts.
  static double ScaleFor(int w, int h, int max, double maxPixels) {
    double s = 1.0;
    if (max > 0) s = Math.Min(s, (double)max / Math.Max(w, h));
    if (maxPixels > 0) s = Math.Min(s, Math.Sqrt(maxPixels / ((double)w * h)));
    return s;
  }
  // The source pixels of what the arguments name: a window (id), a monitor, a region or the whole virtual screen.
  static Bitmap Grab(Dictionary<string, object> a, out int ox, out int oy, out string source, out bool pwOk) {
    Dictionary<string, object> reg = Sub(a, "region");
    Bitmap bmp; pwOk = true;
    int vx = Nat.GetSystemMetrics(76), vy = Nat.GetSystemMetrics(77), vw = Nat.GetSystemMetrics(78), vh = Nat.GetSystemMetrics(79);
    if (Has(a, "window")) {
      IntPtr h = Hwnd(a, "window"); RECT r;
      if (!Nat.IsWindow(h) || !Nat.GetWindowRect(h, out r)) throw new Exception("invalid window");
      if (Nat.IsIconic(h)) throw new Exception("window is minimized: restore it first (op focus)");
      int w = r.right - r.left, hh = r.bottom - r.top;
      if (w <= 0 || hh <= 0) throw new Exception("window has empty rect");
      RECT f = new RECT();
      if (Nat.DwmRect(h, 9, out f, Marshal.SizeOf(typeof(RECT))) != 0) f = r;
      Bitmap full = new Bitmap(w, hh, PixelFormat.Format24bppRgb);
      using (Graphics g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc();
        try { pwOk = Nat.PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
      }
      // crop to the visible frame (DWMWA_EXTENDED_FRAME_BOUNDS) inside the PrintWindow bitmap
      int cx = Math.Max(0, f.left - r.left), cy = Math.Max(0, f.top - r.top);
      int cw = Math.Min(w - cx, f.right - f.left), ch = Math.Min(hh - cy, f.bottom - f.top);
      if (cw <= 0 || ch <= 0) { cx = 0; cy = 0; cw = w; ch = hh; }
      bmp = full.Clone(new Rectangle(cx, cy, cw, ch), PixelFormat.Format24bppRgb);
      full.Dispose();
      ox = r.left + cx; oy = r.top + cy; source = "window";
      if (reg != null) {   // a region in screen pixels cuts the window capture
        int rx = Math.Max(0, Int(reg, "x", ox) - ox), ry = Math.Max(0, Int(reg, "y", oy) - oy);
        int rw = Math.Min(bmp.Width - rx, Int(reg, "w", bmp.Width)), rh = Math.Min(bmp.Height - ry, Int(reg, "h", bmp.Height));
        if (rw <= 0 || rh <= 0) throw new Exception("region outside window");
        Bitmap c = bmp.Clone(new Rectangle(rx, ry, rw, rh), PixelFormat.Format24bppRgb);
        bmp.Dispose(); bmp = c; ox += rx; oy += ry; source = "window-region";
      }
    } else {
      int x = vx, y = vy, w = vw, hh = vh; source = "screen";
      if (reg != null) {
        int rx = Int(reg, "x", x), ry = Int(reg, "y", y), rw = Int(reg, "w", w), rh = Int(reg, "h", hh);
        int x1 = Math.Max(vx, rx), y1 = Math.Max(vy, ry), x2 = Math.Min(vx + vw, rx + rw), y2 = Math.Min(vy + vh, ry + rh);
        if (x2 <= x1 || y2 <= y1) throw new Exception("region outside the virtual screen");
        x = x1; y = y1; w = x2 - x1; hh = y2 - y1; source = "region";
      } else if (Has(a, "monitor")) {
        List<object> ml = (List<object>)((Dictionary<string, object>)Displays())["monitors"]; int mi = Int(a, "monitor", 0);
        if (mi < 0 || mi >= ml.Count) throw new Exception("no such monitor: " + mi);
        Dictionary<string, object> m = (Dictionary<string, object>)ml[mi];
        x = (int)m["x"]; y = (int)m["y"]; w = (int)m["w"]; hh = (int)m["h"]; source = "monitor";
      }
      bmp = new Bitmap(w, hh, PixelFormat.Format24bppRgb);
      // BitBlt straight on the screen DC: CAPTUREBLT (0x40000000) includes layered windows, and CopyFromScreen rejects it.
      using (Graphics g = Graphics.FromImage(bmp)) {
        IntPtr dst = g.GetHdc(); IntPtr scr = Nat.GetDC(IntPtr.Zero);
        try { if (!Nat.BitBlt(dst, 0, 0, w, hh, scr, x, y, 0x40CC0020u)) throw new Exception("BitBlt failed"); }
        finally { Nat.ReleaseDC(IntPtr.Zero, scr); g.ReleaseHdc(dst); }
      }
      ox = x; oy = y;
    }
    return bmp;
  }
  static object Screenshot(Dictionary<string, object> a) {
    string format = Str(a, "format", "jpeg").ToLowerInvariant();
    int max = Int(a, "max", 1568); double maxPixels = Num(a, "maxPixels", 1150000);
    int quality = Math.Min(100, Math.Max(1, Int(a, "quality", 80)));
    bool wantData = Bool(a, "data", true);
    Stopwatch t = Stopwatch.StartNew();
    int ox, oy; string source; bool pwOk;
    Bitmap bmp = Grab(a, out ox, out oy, out source, out pwOk);
    double capMs = t.Elapsed.TotalMilliseconds;
    int bw = bmp.Width, bh = bmp.Height; double scale = ScaleFor(bw, bh, max, maxPixels); Bitmap outp = bmp;
    if (scale < 1.0) {
      int nw = Math.Max(1, (int)Math.Round(bw * scale)), nh = Math.Max(1, (int)Math.Round(bh * scale));
      outp = new Bitmap(nw, nh, PixelFormat.Format24bppRgb);
      using (Graphics g = Graphics.FromImage(outp)) {
        g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.DrawImage(bmp, new Rectangle(0, 0, nw, nh), 0, 0, bw, bh, GraphicsUnit.Pixel);
      }
    } else scale = 1.0;
    // The native capture as PNG, for the daemon's record (the docs and the large replay); before the marks, which may be drawn on it.
    string original = null;
    if (Bool(a, "original", false)) { using (MemoryStream oms = new MemoryStream()) { bmp.Save(oms, ImageFormat.Png); original = Convert.ToBase64String(oms.ToArray()); } }
    // The guard keeps the pixels as delivered, before the marks (a mark is not on the screen).
    int refId = KeepRef(Has(a, "window") ? Hwnd(a, "window").ToInt64() : 0, ox, oy, bw, bh, outp);
    DrawMarks(outp, ListOf(a, "marks"), ox, oy, bw, bh);
    MemoryStream ms = new MemoryStream(); string mime;
    if (format == "png") { mime = "image/png"; outp.Save(ms, ImageFormat.Png); }
    else {
      format = "jpeg"; mime = "image/jpeg";
      EncoderParameters ep = new EncoderParameters(1);
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
      outp.Save(ms, Codec("image/jpeg"), ep);
    }
    int ow = outp.Width, oh = outp.Height;
    // A small JPEG of the delivered image (marks included) for the daemon's record of what the agent saw.
    string thumb = null; int thumbSide = Int(a, "thumb", 0);
    if (thumbSide > 0) {
      double ts = Math.Min(1.0, (double)thumbSide / Math.Max(ow, oh));
      int tw = Math.Max(1, (int)Math.Round(ow * ts)), th = Math.Max(1, (int)Math.Round(oh * ts));
      using (Bitmap tb = new Bitmap(tw, th, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(tb)) {
          g.InterpolationMode = InterpolationMode.HighQualityBilinear;
          g.DrawImage(outp, new Rectangle(0, 0, tw, th), 0, 0, ow, oh, GraphicsUnit.Pixel);
        }
        MemoryStream tms = new MemoryStream();
        EncoderParameters tep = new EncoderParameters(1);
        tep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 60L);
        tb.Save(tms, Codec("image/jpeg"), tep);
        thumb = Convert.ToBase64String(tms.ToArray());
      }
    }
    if (!object.ReferenceEquals(outp, bmp)) outp.Dispose();
    bmp.Dispose();
    double totalMs = t.Elapsed.TotalMilliseconds;
    byte[] bytes = ms.ToArray();
    return D("format", format, "mime", mime, "width", ow, "height", oh, "srcWidth", bw, "srcHeight", bh, "scale", Math.Round(scale, 5),
             "origin", D("x", ox, "y", oy), "source", source, "pwOk", pwOk, "ref", refId,
             "bytes", bytes.Length, "captureMs", Math.Round(capMs, 1), "totalMs", Math.Round(totalMs, 1),
             "base64", wantData ? Convert.ToBase64String(bytes) : null, "thumb", thumb, "original", original);
  }

  // ---------- marks (set-of-marks) and the stale-image guard ----------
  static byte[] Pixels(Bitmap b, out int stride) {
    BitmapData bd = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    try {
      stride = bd.Stride; byte[] px = new byte[Math.Abs(bd.Stride) * b.Height];
      Marshal.Copy(bd.Scan0, px, 0, px.Length); return px;
    } finally { b.UnlockBits(bd); }
  }
  static int KeepRef(long hwnd, int ox, int oy, int srcW, int srcH, Bitmap delivered) {
    ShotRef r = new ShotRef(); r.hwnd = hwnd; r.ox = ox; r.oy = oy; r.srcW = srcW; r.srcH = srcH; r.w = delivered.Width; r.h = delivered.Height;
    r.px = Pixels(delivered, out r.stride);
    int id = nextRef++; refs[id] = r; refOrder.Enqueue(id);
    while (refOrder.Count > RefCap) refs.Remove(refOrder.Dequeue());
    return id;
  }
  // Numbered boxes over the elements: the number is the element's id without the "e". Rects come in screen pixels.
  static void DrawMarks(Bitmap img, List<object> marks, int ox, int oy, int srcW, int srcH) {
    if (marks.Count == 0) return;
    double kx = (double)img.Width / srcW, ky = (double)img.Height / srcH;
    Color[] pal = new Color[] { Color.FromArgb(230, 40, 40), Color.FromArgb(20, 110, 230), Color.FromArgb(20, 150, 60), Color.FromArgb(200, 90, 0), Color.FromArgb(150, 40, 190) };
    using (Graphics g = Graphics.FromImage(img))
    using (Font f = new Font("Arial", 9f, FontStyle.Bold, GraphicsUnit.Pixel)) {
      g.SmoothingMode = SmoothingMode.None; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
      int k = 0;
      foreach (object o in marks) {
        Dictionary<string, object> m = o as Dictionary<string, object>; if (m == null) continue;
        int x = (int)Math.Round((Int(m, "x", 0) - ox) * kx), y = (int)Math.Round((Int(m, "y", 0) - oy) * ky);
        int w = Math.Max(2, (int)Math.Round(Int(m, "w", 0) * kx)), h = Math.Max(2, (int)Math.Round(Int(m, "h", 0) * ky));
        if (x >= img.Width || y >= img.Height || x + w <= 0 || y + h <= 0) continue;
        Color c = pal[k++ % pal.Length];
        using (Pen p = new Pen(c, 2f)) g.DrawRectangle(p, x, y, w, h);
        string label = Convert.ToString(Int(m, "n", 0)); SizeF sz = g.MeasureString(label, f);
        int lw = (int)sz.Width + 2, lh = 11, lx = Math.Max(0, x), ly = Math.Max(0, y - lh);
        using (Brush b = new SolidBrush(c)) g.FillRectangle(b, lx, ly, lw, lh);
        g.DrawString(label, f, Brushes.White, lx, ly);
      }
    }
  }
  static double[] BlockMeans(byte[] px, int stride, int x0, int y0, int w, int h, int nb) {
    double[] m = new double[nb * nb * 3];
    for (int bj = 0; bj < nb; bj++) for (int bi = 0; bi < nb; bi++) {
      int xa = x0 + bi * w / nb, xb = x0 + (bi + 1) * w / nb, ya = y0 + bj * h / nb, yb = y0 + (bj + 1) * h / nb;
      if (xb <= xa) xb = xa + 1; if (yb <= ya) yb = ya + 1;
      double sb = 0, sg = 0, sr = 0; int n = 0;
      for (int y = ya; y < yb; y++) { int o = y * stride; for (int x = xa; x < xb; x++) { int p = o + x * 3; sb += px[p]; sg += px[p + 1]; sr += px[p + 2]; n++; } }
      int i = (bj * nb + bi) * 3; m[i] = sb / n; m[i + 1] = sg / n; m[i + 2] = sr / n;
    }
    return m;
  }
  // Refuses when the small area around the point (64x64 of the capture's image, compared in 8x8 block means so that scaling
  // and the caret do not matter) no longer looks like what the model saw. A capture older than the last RefCap passes.
  static void Guard(Dictionary<string, object> a) {
    Dictionary<string, object> g = Sub(a, "guard"); if (g == null) return;
    ShotRef r; if (!refs.TryGetValue(Int(g, "ref", 0), out r)) return;
    int cw = Math.Min(64, r.w), ch = Math.Min(64, r.h);
    int cx0 = Math.Max(0, Math.Min(r.w - cw, (int)Math.Round(Num(g, "x", 0)) - cw / 2)), cy0 = Math.Max(0, Math.Min(r.h - ch, (int)Math.Round(Num(g, "y", 0)) - ch / 2));
    int sx0 = (int)Math.Floor(cx0 * (double)r.srcW / r.w), sx1 = Math.Min(r.srcW, (int)Math.Ceiling((cx0 + cw) * (double)r.srcW / r.w));
    int sy0 = (int)Math.Floor(cy0 * (double)r.srcH / r.h), sy1 = Math.Min(r.srcH, (int)Math.Ceiling((cy0 + ch) * (double)r.srcH / r.h));
    Dictionary<string, object> ga = new Dictionary<string, object>();
    ga["region"] = Rc(r.ox + sx0, r.oy + sy0, Math.Max(1, sx1 - sx0), Math.Max(1, sy1 - sy0));
    if (r.hwnd != 0) ga["window"] = r.hwnd;
    int fx, fy; string fsrc; bool fok; Bitmap fresh;
    try { fresh = Grab(ga, out fx, out fy, out fsrc, out fok); }
    catch (Exception e) { throw new Exception("refused: the screen changed since the capture (" + e.Message + ")"); }
    int nb = Math.Max(1, Math.Min(8, Math.Min(cw, ch))), fstride, fw = fresh.Width, fh = fresh.Height; byte[] fpx;
    try { fpx = Pixels(fresh, out fstride); } finally { fresh.Dispose(); }
    double[] now = BlockMeans(fpx, fstride, 0, 0, fw, fh, nb), was = BlockMeans(r.px, r.stride, cx0, cy0, cw, ch, nb);
    int changed = 0; double sum = 0;
    for (int b = 0; b < nb * nb; b++) {
      double d = Math.Max(Math.Abs(now[b * 3] - was[b * 3]), Math.Max(Math.Abs(now[b * 3 + 1] - was[b * 3 + 1]), Math.Abs(now[b * 3 + 2] - was[b * 3 + 2])));
      sum += d; if (d > 20) changed++;
    }
    if (changed >= 2 || sum / (nb * nb) > 6) throw new Exception("refused: the screen changed around the point since the capture (" + changed + " of " + (nb * nb) + " blocks differ)");
  }

  // ---------- windows ----------
  static IntPtr Alive(IntPtr h) {
    if (h == IntPtr.Zero || !Nat.IsWindow(h)) throw new Exception("invalid window " + h.ToInt64() + ": no such window");
    return h;
  }
  // The window an op names, or the foreground one.
  static IntPtr TargetHwnd(Dictionary<string, object> a) {
    if (Has(a, "window")) return Alive(Hwnd(a, "window"));
    IntPtr fg = Nat.GetForegroundWindow(); IntPtr root = fg == IntPtr.Zero ? IntPtr.Zero : Nat.GetAncestor(fg, 2);
    if (root == IntPtr.Zero) root = fg;
    if (root == IntPtr.Zero) throw new Exception("no foreground window");
    return root;
  }
  static object Windows(Dictionary<string, object> a) {
    bool all = Bool(a, "all", false); string tf = Str(a, "title", null); if (tf != null) tf = tf.ToLowerInvariant();
    IntPtr fg = Nat.GetForegroundWindow(); List<object> list = new List<object>(); int z = 0;
    Nat.EnumWindows(delegate(IntPtr h, IntPtr l) {
      z++;
      string title = TitleOf(h); bool vis = Nat.IsWindowVisible(h);
      int cloaked = 0; Nat.DwmInt(h, 14, out cloaked, 4);
      if (!all && (!vis || title.Length == 0 || cloaked != 0)) return true;
      if (tf != null && title.ToLowerInvariant().IndexOf(tf) < 0) return true;
      uint pid; Nat.GetWindowThreadProcessId(h, out pid);
      RECT r; Nat.GetWindowRect(h, out r);
      RECT f = new RECT(); int hr = Nat.DwmRect(h, 9, out f, Marshal.SizeOf(typeof(RECT)));
      StringBuilder cn = new StringBuilder(256); Nat.GetClassName(h, cn, 256);
      list.Add(D("window", h.ToInt64(), "title", title, "class", cn.ToString(), "pid", (int)pid, "process", ProcOf(pid),
                 "rect", Rc(r), "frame", hr == 0 ? Rc(f) : null, "visible", vis, "minimized", Nat.IsIconic(h),
                 "cloaked", cloaked != 0, "foreground", h == fg, "z", z));
      return true;
    }, IntPtr.Zero);
    return D("windows", list, "count", list.Count);
  }

  // ---------- UI Automation ----------
  static string[] PatNames = new string[] { "Invoke", "Value", "Toggle", "ExpandCollapse", "SelectionItem", "Selection", "Scroll", "ScrollItem", "RangeValue", "Text", "Window", "Transform", "Grid", "Table" };
  static AutomationProperty[] PatProps = new AutomationProperty[] {
    AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
    AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsSelectionPatternAvailableProperty,
    AutomationElement.IsScrollPatternAvailableProperty, AutomationElement.IsScrollItemPatternAvailableProperty, AutomationElement.IsRangeValuePatternAvailableProperty,
    AutomationElement.IsTextPatternAvailableProperty, AutomationElement.IsWindowPatternAvailableProperty, AutomationElement.IsTransformPatternAvailableProperty,
    AutomationElement.IsGridPatternAvailableProperty, AutomationElement.IsTablePatternAvailableProperty };

  static CacheRequest curReq = null;
  static string IdFor(AutomationElement el) {
    int[] rid = el.GetRuntimeId();
    string key = string.Join(".", Array.ConvertAll<int, string>(rid, delegate(int i) { return i.ToString(); }));
    string id; if (!ridToId.TryGetValue(key, out id)) { id = "e" + (nextId++); ridToId[key] = id; }
    elById[id] = el; return id;
  }
  static bool Av(AutomationElement el, AutomationProperty p) { object o = el.GetCachedPropertyValue(p); return o is bool && (bool)o; }

  static Dictionary<string, object> Node(AutomationElement el, int depth, int maxDepth, int[] cnt, int maxNodes) {
    cnt[0]++;
    Dictionary<string, object> d = new Dictionary<string, object>();
    d["id"] = IdFor(el);
    var c = el.Cached;
    d["name"] = c.Name; d["role"] = c.ControlType.ProgrammaticName.Replace("ControlType.", "");
    d["automationId"] = c.AutomationId; d["class"] = c.ClassName;
    System.Windows.Rect r = c.BoundingRectangle;
    if (!r.IsEmpty && !double.IsInfinity(r.X) && !double.IsInfinity(r.Width))
      d["rect"] = Rc((int)Math.Round(r.X), (int)Math.Round(r.Y), (int)Math.Round(r.Width), (int)Math.Round(r.Height));
    d["enabled"] = c.IsEnabled; d["offscreen"] = c.IsOffscreen;
    if (c.HasKeyboardFocus) d["focused"] = true;
    List<object> pats = new List<object>();
    for (int i = 0; i < PatProps.Length; i++) if (Av(el, PatProps[i])) pats.Add(PatNames[i]);
    d["patterns"] = pats;
    if (!c.IsPassword) {
      if (Av(el, AutomationElement.IsValuePatternAvailableProperty)) { object v = el.GetCachedPropertyValue(ValuePattern.ValueProperty); if (v is string) d["value"] = v; }
    } else d["password"] = true;
    if (Av(el, AutomationElement.IsTogglePatternAvailableProperty)) d["toggle"] = el.GetCachedPropertyValue(TogglePattern.ToggleStateProperty).ToString();
    if (Av(el, AutomationElement.IsSelectionItemPatternAvailableProperty)) { object s = el.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty); if (s is bool) d["selected"] = s; }
    if (Av(el, AutomationElement.IsExpandCollapsePatternAvailableProperty)) d["expanded"] = el.GetCachedPropertyValue(ExpandCollapsePattern.ExpandCollapseStateProperty).ToString();
    TreeWalker w = TreeWalker.ControlViewWalker;
    if (depth < maxDepth) {
      List<object> kids = new List<object>();
      AutomationElement ch = w.GetFirstChild(el, curReq);
      while (ch != null) {
        if (cnt[0] >= maxNodes) { cnt[1]++; break; }
        kids.Add(Node(ch, depth + 1, maxDepth, cnt, maxNodes));
        ch = w.GetNextSibling(ch, curReq);
      }
      if (kids.Count > 0) d["children"] = kids;
    } else if (w.GetFirstChild(el) != null) d["hasMore"] = true;
    return d;
  }
  // Chromium and Electron build their accessibility tree only for a client that listens: registering a UIA event handler is
  // the documented way to say so (Chromium asks UiaClientsAreListening). A no-op handler, registered once per process.
  static void EnsureListener() {
    if (listening) return; listening = true;
    try { Automation.AddAutomationFocusChangedEventHandler(delegate(object s, AutomationFocusChangedEventArgs e) { }); } catch (Exception) { }
  }
  static CacheRequest NewReq() {
    CacheRequest req = new CacheRequest();
    req.Add(AutomationElement.NameProperty); req.Add(AutomationElement.ControlTypeProperty); req.Add(AutomationElement.BoundingRectangleProperty);
    req.Add(AutomationElement.AutomationIdProperty); req.Add(AutomationElement.ClassNameProperty); req.Add(AutomationElement.IsEnabledProperty);
    req.Add(AutomationElement.IsOffscreenProperty); req.Add(AutomationElement.IsPasswordProperty); req.Add(AutomationElement.HasKeyboardFocusProperty);
    foreach (AutomationProperty p in PatProps) req.Add(p);
    req.Add(ValuePattern.ValueProperty); req.Add(TogglePattern.ToggleStateProperty); req.Add(SelectionItemPattern.IsSelectedProperty); req.Add(ExpandCollapsePattern.ExpandCollapseStateProperty);
    req.TreeScope = TreeScope.Element; req.TreeFilter = Automation.ControlViewCondition;
    return req;
  }
  static object Elements(Dictionary<string, object> a) {
    int maxDepth = Int(a, "maxDepth", 5), maxNodes = Int(a, "maxNodes", 400);
    EnsureListener();
    CacheRequest req = NewReq();
    // Bounded: a long-lived executor must not keep every element it ever saw.
    if (elById.Count > 20000) { elById.Clear(); ridToId.Clear(); }
    int[] cnt = new int[2]; Dictionary<string, object> tree; curReq = req; long hw = 0;
    using (req.Activate()) {
      AutomationElement root;
      if (Has(a, "id")) { AutomationElement e; if (!elById.TryGetValue(Str(a, "id", ""), out e)) throw new Exception("unknown id"); root = e.GetUpdatedCache(req); }
      else { IntPtr h = TargetHwnd(a); hw = h.ToInt64(); root = AutomationElement.FromHandle(h).GetUpdatedCache(req); }
      tree = Node(root, 0, maxDepth, cnt, maxNodes);
      // A Chromium window answers the first query with a bare shell while its tree is being built: ask once more.
      string cls = root.Cached.ClassName;
      if (cnt[0] <= 6 && cls != null && cls.StartsWith("Chrome_WidgetWin")) {
        Thread.Sleep(800); cnt = new int[2]; tree = Node(root, 0, maxDepth, cnt, maxNodes);
      }
    }
    return D("root", tree, "window", hw, "count", cnt[0], "truncated", cnt[1] > 0);
  }
  static ControlType RoleOf(string role) {
    FieldInfo f = typeof(ControlType).GetField(role.Trim(), BindingFlags.Public | BindingFlags.Static | BindingFlags.IgnoreCase);
    if (f == null || f.FieldType != typeof(ControlType)) throw new Exception("unknown role '" + role + "' (Button, Edit, MenuItem, CheckBox, ListItem, TabItem, Text, ...)");
    return (ControlType)f.GetValue(null);
  }
  // The first element of a window (or the foreground one) whose name contains `name` and/or has the role `role`.
  static object Find(Dictionary<string, object> a) {
    string name = Str(a, "name", null), role = Str(a, "role", null);
    if (name == null && role == null) throw new Exception("find needs a name or a role");
    if (name != null) name = name.ToLowerInvariant();
    EnsureListener();
    IntPtr h = TargetHwnd(a);
    CacheRequest req = NewReq(); curReq = req;
    Condition cond = Automation.ControlViewCondition;
    if (role != null) cond = new AndCondition(cond, new PropertyCondition(AutomationElement.ControlTypeProperty, RoleOf(role)));
    int checkedN = 0;
    using (req.Activate()) {
      AutomationElement root = AutomationElement.FromHandle(h);
      AutomationElementCollection all = root.FindAll(TreeScope.Descendants, cond);
      foreach (AutomationElement el in all) {
        checkedN++;
        if (name != null && el.Cached.Name.ToLowerInvariant().IndexOf(name) < 0) continue;
        return D("found", true, "window", h.ToInt64(), "checked", checkedN, "element", Node(el, 0, 0, new int[2], int.MaxValue));
      }
    }
    return D("found", false, "window", h.ToInt64(), "checked", checkedN);
  }
  static object Pat(AutomationElement el, AutomationPattern p, string what) {
    object o; if (!el.TryGetCurrentPattern(p, out o)) throw new Exception("this element does not support '" + what + "' (see its actions in elements)"); return o;
  }
  static object Act(Dictionary<string, object> a) {
    string id = Str(a, "id", ""); AutomationElement el;
    if (!elById.TryGetValue(id, out el)) throw new Exception("unknown id '" + id + "': run elements first");
    string action = Str(a, "action", "invoke").ToLowerInvariant(); string val = Str(a, "value", "");
    string state = null;
    OnWorker(delegate() {
      try {
        if (action == "invoke") ((InvokePattern)Pat(el, InvokePattern.Pattern, "invoke")).Invoke();
        else if (action == "set") {
          ValuePattern vp = (ValuePattern)Pat(el, ValuePattern.Pattern, "set_value");
          if (vp.Current.IsReadOnly) throw new Exception("this element is read-only");
          vp.SetValue(val);
          if (!el.Current.IsPassword) state = vp.Current.Value;
        }
        else if (action == "toggle") { TogglePattern tp = (TogglePattern)Pat(el, TogglePattern.Pattern, "toggle"); tp.Toggle(); state = tp.Current.ToggleState.ToString(); }
        else if (action == "select") { SelectionItemPattern sp = (SelectionItemPattern)Pat(el, SelectionItemPattern.Pattern, "select"); sp.Select(); state = sp.Current.IsSelected ? "selected" : "not selected"; }
        else if (action == "expand") { ExpandCollapsePattern ep = (ExpandCollapsePattern)Pat(el, ExpandCollapsePattern.Pattern, "expand"); ep.Expand(); state = ep.Current.ExpandCollapseState.ToString(); }
        else if (action == "collapse") { ExpandCollapsePattern ep = (ExpandCollapsePattern)Pat(el, ExpandCollapsePattern.Pattern, "collapse"); ep.Collapse(); state = ep.Current.ExpandCollapseState.ToString(); }
        else if (action == "scroll_into_view") ((ScrollItemPattern)Pat(el, ScrollItemPattern.Pattern, "scroll_into_view")).ScrollIntoView();
        else if (action == "focus") el.SetFocus();
        else throw new Exception("unknown action: " + action);
      } catch (ElementNotAvailableException) { throw new Exception("the element is gone (the window changed): run elements again"); }
      return null;
    }, Int(a, "timeoutMs", 4000));
    Thread.Sleep(60);
    return D("action", action, "state", state);
  }
  // ShellExecute, like the Run box: a program, a file (its default app) or an address. Reports the process and the windows that appeared.
  static object Open(Dictionary<string, object> a) {
    string target = Str(a, "target", ""); if (target.Trim().Length == 0) throw new Exception("open: target is required");
    string args = Str(a, "args", null), cwd = Str(a, "cwd", null), verb = Str(a, "verb", null);
    int waitMs = Math.Min(15000, Math.Max(0, Int(a, "waitMs", 3000)));
    HashSet<long> before = new HashSet<long>();
    foreach (object o in (List<object>)((Dictionary<string, object>)Windows(new Dictionary<string, object>()))["windows"]) before.Add(Convert.ToInt64(((Dictionary<string, object>)o)["window"]));
    ProcessStartInfo psi = new ProcessStartInfo(target.Trim()); psi.UseShellExecute = true;
    if (args != null) psi.Arguments = args; if (cwd != null) psi.WorkingDirectory = cwd; if (verb != null) psi.Verb = verb;
    Process p = Process.Start(psi);
    int pid = p == null ? 0 : p.Id; string pname = null; bool exited = false; int exitCode = 0;
    List<object> fresh = new List<object>(); Stopwatch sw = Stopwatch.StartNew();
    while (waitMs > 0) {
      Thread.Sleep(150);
      fresh.Clear();
      foreach (object o in (List<object>)((Dictionary<string, object>)Windows(new Dictionary<string, object>()))["windows"])
        if (!before.Contains(Convert.ToInt64(((Dictionary<string, object>)o)["window"]))) fresh.Add(o);
      if (fresh.Count > 0 || sw.ElapsedMilliseconds >= waitMs) break;
    }
    if (p != null) { try { pname = p.ProcessName; exited = p.HasExited; if (exited) exitCode = p.ExitCode; } catch (Exception) { } }
    return D("started", true, "pid", p == null ? null : (object)pid, "process", pname, "exited", exited, "exitCode", exited ? (object)exitCode : null, "windows", fresh);
  }

  // ---------- keys ----------
  static void AddKeys(Dictionary<string, ushort> m, ushort vk, string names) {
    foreach (string n in names.Split(' ')) if (n.Length > 0) m[n] = vk;
  }
  static Dictionary<string, ushort> BuildKeys() {
    Dictionary<string, ushort> m = new Dictionary<string, ushort>();
    AddKeys(m, 0x11, "ctrl control"); AddKeys(m, 0x10, "shift"); AddKeys(m, 0x12, "alt option menu"); AddKeys(m, 0x5B, "win windows meta super cmd command");
    AddKeys(m, 0x0D, "enter return"); AddKeys(m, 0x09, "tab"); AddKeys(m, 0x1B, "esc escape"); AddKeys(m, 0x20, "space spacebar");
    AddKeys(m, 0x08, "backspace bksp"); AddKeys(m, 0x2E, "delete del"); AddKeys(m, 0x2D, "insert ins");
    AddKeys(m, 0x24, "home"); AddKeys(m, 0x23, "end"); AddKeys(m, 0x21, "pageup pgup prior"); AddKeys(m, 0x22, "pagedown pgdn next");
    AddKeys(m, 0x25, "left"); AddKeys(m, 0x26, "up"); AddKeys(m, 0x27, "right"); AddKeys(m, 0x28, "down");
    AddKeys(m, 0x14, "capslock caps"); AddKeys(m, 0x90, "numlock"); AddKeys(m, 0x91, "scrolllock"); AddKeys(m, 0x2C, "printscreen prtsc");
    AddKeys(m, 0x13, "pause break"); AddKeys(m, 0x5D, "apps contextmenu");
    AddKeys(m, 0xAF, "volumeup"); AddKeys(m, 0xAE, "volumedown"); AddKeys(m, 0xAD, "mute");
    AddKeys(m, 0xB0, "medianext"); AddKeys(m, 0xB1, "mediaprev"); AddKeys(m, 0xB3, "mediaplay");
    AddKeys(m, 0xBA, "; semicolon"); AddKeys(m, 0xBB, "= equal plus"); AddKeys(m, 0xBC, ", comma"); AddKeys(m, 0xBD, "- minus");
    AddKeys(m, 0xBE, ". period"); AddKeys(m, 0xBF, "/ slash"); AddKeys(m, 0xC0, "` backtick grave"); AddKeys(m, 0xDB, "[ lbracket");
    AddKeys(m, 0xDC, "\\ backslash"); AddKeys(m, 0xDD, "] rbracket"); AddKeys(m, 0xDE, "' quote");
    AddKeys(m, 0x6A, "multiply"); AddKeys(m, 0x6B, "add"); AddKeys(m, 0x6D, "subtract"); AddKeys(m, 0x6E, "decimal"); AddKeys(m, 0x6F, "divide");
    for (int i = 0; i < 26; i++) m[((char)('a' + i)).ToString()] = (ushort)(0x41 + i);
    for (int i = 0; i < 10; i++) { m[i.ToString()] = (ushort)(0x30 + i); m["numpad" + i] = (ushort)(0x60 + i); }
    for (int i = 1; i <= 24; i++) m["f" + i] = (ushort)(0x6F + i);
    return m;
  }
  static bool IsMod(ushort vk) { return vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B; }
  static bool IsExt(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2C || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0x6F || vk == 0x90; }
  static List<ushort> ParseKeys(string s) {
    s = s.Trim();
    if (s == "+") s = "plus"; else if (s.EndsWith("++")) s = s.Substring(0, s.Length - 1) + "plus";
    List<ushort> l = new List<ushort>();
    foreach (string raw in s.Split('+')) {
      string n = raw.Trim().ToLowerInvariant(); if (n.Length == 0) continue;
      ushort vk; if (!keyMap.TryGetValue(n, out vk)) throw new Exception("unknown key: " + raw.Trim());
      l.Add(vk);
    }
    if (l.Count == 0) throw new Exception("no keys");
    return l;
  }
  static List<ushort> ModsOf(Dictionary<string, object> a) {
    List<ushort> l = new List<ushort>();
    foreach (object o in ListOf(a, "modifiers")) {
      string n = Convert.ToString(o).Trim().ToLowerInvariant(); ushort vk;
      if (!keyMap.TryGetValue(n, out vk) || !IsMod(vk)) throw new Exception("unknown modifier: " + n);
      if (!l.Contains(vk)) l.Add(vk);
    }
    return l;
  }

  // ---------- input ----------
  static INPUT MouseIn(uint flags, uint data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
  static INPUT KeyIn(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
  static INPUT VkIn(ushort vk, bool up) {
    uint flags = (IsExt(vk) ? 1u : 0u) | (up ? 2u : 0u);
    return KeyIn(vk, (ushort)Nat.MapVirtualKey(vk, 0), flags);
  }
  static void Send(INPUT[] arr) {
    uint n = Nat.SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    if (n != arr.Length) throw new Exception("SendInput injected " + n + "/" + arr.Length + " (err " + Marshal.GetLastWin32Error() + "; target may be elevated, UIPI)");
  }
  static void ModsDown(List<ushort> mods) { foreach (ushort vk in mods) Send(new INPUT[] { VkIn(vk, false) }); }
  static void ModsUp(List<ushort> mods) { for (int i = mods.Count - 1; i >= 0; i--) { try { Send(new INPUT[] { VkIn(mods[i], true) }); } catch (Exception) { } } }
  static void Btn(string btn, out uint down, out uint up, out uint data) {
    data = 0;
    switch (btn) {
      case "left": down = 0x2; up = 0x4; break;
      case "right": down = 0x8; up = 0x10; break;
      case "middle": down = 0x20; up = 0x40; break;
      case "back": down = 0x80; up = 0x100; data = 1; break;
      case "forward": down = 0x80; up = 0x100; data = 2; break;
      default: throw new Exception("unknown button: " + btn + " (left|right|middle|back|forward)");
    }
  }
  static void PointOk(int x, int y) {
    int vx = Nat.GetSystemMetrics(76), vy = Nat.GetSystemMetrics(77), vw = Nat.GetSystemMetrics(78), vh = Nat.GetSystemMetrics(79);
    if (x < vx || y < vy || x >= vx + vw || y >= vy + vh) throw new Exception("point (" + x + "," + y + ") outside the virtual screen");
  }
  static void Expect(Dictionary<string, object> a, int x, int y, string when) {
    if (Has(a, "expect") && RootAt(x, y) != Hwnd(a, "expect")) throw new Exception("refused: the window under the point is not the expected one" + when);
  }
  static void GoTo(int x, int y) { PointOk(x, y); Nat.SetCursorPos(x, y); }

  static object Click(Dictionary<string, object> a) {
    int x = Int(a, "x", 0), y = Int(a, "y", 0); string btn = Str(a, "button", "left").ToLowerInvariant();
    int times = Math.Min(3, Math.Max(1, Int(a, "times", 1)));
    uint down, up, data; Btn(btn, out down, out up, out data);
    List<ushort> mods = ModsOf(a);
    PointOk(x, y); Expect(a, x, y, ""); Guard(a);
    Stopwatch sw = Stopwatch.StartNew();
    ModsDown(mods);
    try {
      Nat.SetCursorPos(x, y); Thread.Sleep(25);
      Expect(a, x, y, " (it changed before the click)");
      for (int i = 0; i < times; i++) {
        Send(new INPUT[] { MouseIn(down, data) }); Thread.Sleep(15); Send(new INPUT[] { MouseIn(up, data) });
        if (i < times - 1) Thread.Sleep(60);
      }
      Thread.Sleep(40);
    } finally { ModsUp(mods); }
    return D("x", x, "y", y, "button", btn, "times", times, "cursor", Cur(), "ms", Math.Round(sw.Elapsed.TotalMilliseconds, 0));
  }
  static object Move(Dictionary<string, object> a) {
    int x = Int(a, "x", 0), y = Int(a, "y", 0);
    PointOk(x, y); Guard(a);
    GoTo(x, y); Thread.Sleep(15);
    return D("cursor", Cur());
  }
  static object MouseButton(Dictionary<string, object> a, bool pressed) {
    string btn = Str(a, "button", "left").ToLowerInvariant(); uint down, up, data; Btn(btn, out down, out up, out data);
    if (Has(a, "x") && Has(a, "y")) { Guard(a); GoTo(Int(a, "x", 0), Int(a, "y", 0)); Thread.Sleep(15); }
    Send(new INPUT[] { MouseIn(pressed ? down : up, data) });
    return D("button", btn, "pressed", pressed, "cursor", Cur());
  }
  static object Drag(Dictionary<string, object> a) {
    List<object> raw = ListOf(a, "path");
    if (raw.Count < 2) throw new Exception("drag needs a path of at least 2 points");
    if (raw.Count > 256) throw new Exception("drag path has more than 256 points");
    List<int[]> pts = new List<int[]>();
    foreach (object o in raw) {
      Dictionary<string, object> p = o as Dictionary<string, object>; if (p == null) throw new Exception("path point must be {x,y}");
      int px = Int(p, "x", 0), py = Int(p, "y", 0); PointOk(px, py); pts.Add(new int[] { px, py });
    }
    Guard(a);
    string btn = Str(a, "button", "left").ToLowerInvariant(); uint down, up, data; Btn(btn, out down, out up, out data);
    int stepMs = Math.Max(1, Int(a, "stepMs", 6));
    List<ushort> mods = ModsOf(a);
    Stopwatch sw = Stopwatch.StartNew(); bool pressed = false;
    ModsDown(mods);
    try {
      Nat.SetCursorPos(pts[0][0], pts[0][1]); Thread.Sleep(30);
      Send(new INPUT[] { MouseIn(down, data) }); pressed = true; Thread.Sleep(30);
      for (int i = 1; i < pts.Count; i++) {
        int fx = pts[i - 1][0], fy = pts[i - 1][1], tx = pts[i][0], ty = pts[i][1];
        double dist = Math.Sqrt((double)(tx - fx) * (tx - fx) + (double)(ty - fy) * (ty - fy));
        int steps = Math.Max(1, (int)Math.Ceiling(dist / 24.0));
        for (int s = 1; s <= steps; s++) {
          Nat.SetCursorPos(fx + (int)Math.Round((tx - fx) * (double)s / steps), fy + (int)Math.Round((ty - fy) * (double)s / steps));
          Thread.Sleep(stepMs);
        }
      }
      Thread.Sleep(40);
    } finally {
      if (pressed) { try { Send(new INPUT[] { MouseIn(up, data) }); } catch (Exception) { } }
      ModsUp(mods);
    }
    return D("button", btn, "points", pts.Count, "cursor", Cur(), "ms", Math.Round(sw.Elapsed.TotalMilliseconds, 0));
  }
  static object Scroll(Dictionary<string, object> a) {
    // dy > 0 scrolls down, dx > 0 scrolls right; the unit is one wheel notch.
    int dx = Int(a, "dx", 0), dy = Int(a, "dy", 0);
    if (Math.Abs(dx) > 200 || Math.Abs(dy) > 200) throw new Exception("scroll is limited to 200 notches per axis");
    if (Has(a, "x") && Has(a, "y")) { Guard(a); GoTo(Int(a, "x", 0), Int(a, "y", 0)); Thread.Sleep(20); }
    List<ushort> mods = ModsOf(a);
    ModsDown(mods);
    try {
      List<INPUT> list = new List<INPUT>();
      for (int i = 0; i < Math.Abs(dy); i++) list.Add(MouseIn(0x800, unchecked((uint)(dy > 0 ? -120 : 120))));
      for (int i = 0; i < Math.Abs(dx); i++) list.Add(MouseIn(0x1000, unchecked((uint)(dx > 0 ? 120 : -120))));
      if (list.Count > 0) Send(list.ToArray());
      Thread.Sleep(30);
    } finally { ModsUp(mods); }
    return D("dx", dx, "dy", dy, "cursor", Cur());
  }
  static object TypeText(Dictionary<string, object> a) {
    string text = Str(a, "text", ""); int delay = Int(a, "delayMs", 0);
    RequireForeground(a);
    List<INPUT> list = new List<INPUT>(); int sent = 0;
    foreach (char ch in text) {
      if (ch == '\r') continue;
      if (ch == '\n') { list.Add(KeyIn(0x0D, 0, 0)); list.Add(KeyIn(0x0D, 0, 2)); }
      else if (ch == '\t') { list.Add(KeyIn(0x09, 0, 0)); list.Add(KeyIn(0x09, 0, 2)); }
      else { list.Add(KeyIn(0, ch, 4)); list.Add(KeyIn(0, ch, 6)); }   // KEYEVENTF_UNICODE, one UTF-16 unit each (surrogate pairs go as two)
      sent++;
      if (delay > 0 || list.Count >= 200) { Send(list.ToArray()); list.Clear(); if (delay > 0) Thread.Sleep(delay); }
    }
    if (list.Count > 0) Send(list.ToArray());
    return D("chars", sent);
  }
  // The top-level window that has the keyboard focus: { window, title }.
  static Dictionary<string, object> Fg() {
    IntPtr fg = Nat.GetForegroundWindow(); IntPtr root = fg == IntPtr.Zero ? fg : Nat.GetAncestor(fg, 2); if (root == IntPtr.Zero) root = fg;
    return D("window", root.ToInt64(), "title", root == IntPtr.Zero ? "" : TitleOf(root));
  }
  // Keyboard actions refuse when `expect` names a window that is not the one in front, and say which one is.
  static Dictionary<string, object> RequireForeground(Dictionary<string, object> a) {
    Dictionary<string, object> f = Fg();
    if (Has(a, "expect") && Convert.ToInt64(f["window"]) != Hwnd(a, "expect").ToInt64())
      throw new Exception("refused: foreground window is not the expected one (in front: window " + f["window"] + " \"" + f["title"] + "\")");
    return f;
  }
  static void AddVk(List<INPUT> l, List<ushort> vks, bool up) {
    if (!up) { foreach (ushort vk in vks) l.Add(VkIn(vk, false)); }
    else { for (int i = vks.Count - 1; i >= 0; i--) l.Add(VkIn(vks[i], true)); }
  }
  static List<object> Describe(List<INPUT> l) {
    List<object> o = new List<object>();
    foreach (INPUT i in l) o.Add(D("vk", (int)i.u.ki.wVk, "scan", (int)i.u.ki.wScan, "flags", (int)i.u.ki.dwFlags));
    return o;
  }
  static object Key(Dictionary<string, object> a) {
    List<ushort> keys = ParseKeys(Str(a, "keys", ""));
    bool onlyDown = Bool(a, "down", false), onlyUp = Bool(a, "up", false), dry = Bool(a, "dry", false);
    if (onlyDown && onlyUp) throw new Exception("key: down and up are exclusive");
    int repeat = Math.Min(200, Math.Max(1, Int(a, "repeat", 1)));
    double hold = Math.Min(30.0, Math.Max(0.0, Num(a, "hold", 0)));
    Dictionary<string, object> fg = RequireForeground(a);
    if (onlyDown || onlyUp) {
      List<INPUT> one = new List<INPUT>(); AddVk(one, keys, onlyUp);
      if (dry) return D("events", Describe(one));
      Send(one.ToArray());
      return D(onlyDown ? "down" : "up", keys.Count, "foreground", fg);
    }
    List<ushort> mods = new List<ushort>(), mains = new List<ushort>();
    foreach (ushort vk in keys) { if (IsMod(vk)) mods.Add(vk); else mains.Add(vk); }
    // One SendInput per press: modifiers down, main keys down, main keys up, modifiers up (reverse order), so the target sees the
    // whole chord at once. With repeat or hold the modifiers stay down across the presses.
    List<INPUT> planned = new List<INPUT>(); bool modsHeld = false;
    try {
      if (mains.Count == 0) {
        List<INPUT> d = new List<INPUT>(); AddVk(d, mods, false); planned.AddRange(d);
        AddVk(planned, mods, true);
        if (!dry) { modsHeld = true; Send(d.ToArray()); Thread.Sleep(hold > 0 ? (int)(hold * 1000) : 30); List<INPUT> u = new List<INPUT>(); AddVk(u, mods, true); Send(u.ToArray()); modsHeld = false; }
      } else {
        for (int r = 0; r < repeat; r++) {
          List<INPUT> ev = new List<INPUT>();
          if (r == 0) AddVk(ev, mods, false);
          AddVk(ev, mains, false);
          if (hold > 0) { planned.AddRange(ev); if (!dry) { modsHeld = mods.Count > 0; Send(ev.ToArray()); Thread.Sleep((int)(hold * 1000)); } ev = new List<INPUT>(); }
          AddVk(ev, mains, true);
          if (r == repeat - 1) AddVk(ev, mods, true);
          planned.AddRange(ev);
          if (!dry) { modsHeld = mods.Count > 0 && r < repeat - 1; Send(ev.ToArray()); if (r < repeat - 1) Thread.Sleep(30); }
        }
      }
    } catch (Exception) {
      if (modsHeld) ModsUp(mods);
      throw;
    }
    if (dry) return D("events", Describe(planned));
    return D("keys", keys.Count, "repeat", repeat, "hold", hold, "foreground", fg);
  }
  static object Focus(Dictionary<string, object> a) {
    IntPtr h = Alive(Hwnd(a, "window"));
    if (Nat.IsIconic(h)) Nat.ShowWindow(h, 9);
    IntPtr fg = Nat.GetForegroundWindow(); uint pid; uint fgT = Nat.GetWindowThreadProcessId(fg, out pid); uint me = Nat.GetCurrentThreadId();
    bool att = false; if (fgT != 0 && fgT != me) att = Nat.AttachThreadInput(me, fgT, true);
    Nat.BringWindowToTop(h); bool ok = Nat.SetForegroundWindow(h);
    if (att) Nat.AttachThreadInput(me, fgT, false);
    Thread.Sleep(60);
    return D("foreground", Nat.GetForegroundWindow() == h, "returned", ok, "attached", att);
  }
  static object Hit(Dictionary<string, object> a) {
    IntPtr r = RootAt(Int(a, "x", 0), Int(a, "y", 0));
    return D("window", r.ToInt64(), "title", r == IntPtr.Zero ? "" : TitleOf(r));
  }

  // ---------- clipboard (STA) ----------
  static void Retry(Work w) {
    Exception last = null;
    for (int i = 0; i < 10; i++) { try { w(); return; } catch (Exception e) { last = e; Thread.Sleep(40); } }
    throw last;
  }
  static object Clip(Dictionary<string, object> a) {
    string mode = Str(a, "mode", "read"); string text = Str(a, "text", "");
    return OnSta(delegate() {
      switch (mode) {
        case "read": {
          object t = null; Retry(delegate() { t = Clipboard.ContainsText(TextDataFormat.UnicodeText) ? Clipboard.GetText(TextDataFormat.UnicodeText) : null; return null; });
          IDataObject d = Clipboard.GetDataObject();
          return D("text", t, "hasText", t != null, "formats", d != null ? d.GetFormats(false) : new string[0]);
        }
        case "write": Retry(delegate() { Clipboard.SetText(text, TextDataFormat.UnicodeText); return null; }); return D("written", text.Length);
        case "save": {
          IDataObject d = null; Retry(delegate() { d = Clipboard.GetDataObject(); return null; });
          string[] f = d != null ? d.GetFormats(false) : new string[0]; DataObject n = new DataObject(); int copied = 0;
          foreach (string fm in f) { try { object v = d.GetData(fm, false); if (v != null) { n.SetData(fm, false, v); copied++; } } catch (Exception) { } }
          savedClip = n; clipSaved = true; savedFormats = f;
          return D("formats", f, "copied", copied);
        }
        case "restore": {
          if (!clipSaved) throw new Exception("nothing saved");
          if (savedFormats.Length == 0) Retry(delegate() { Clipboard.Clear(); return null; });
          else Retry(delegate() { Clipboard.SetDataObject(savedClip, true); return null; });
          return D("restored", savedFormats.Length);
        }
        case "clear": Retry(delegate() { Clipboard.Clear(); return null; }); return D("cleared", true);
        default: throw new Exception("unknown clipboard mode: " + mode);
      }
    });
  }
}
'@

Add-Type -TypeDefinition $src -ReferencedAssemblies @('System.Windows.Forms', 'System.Drawing', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Web.Extensions')
[Exec]::Boot($boot.Elapsed.TotalMilliseconds)
try { [Exec]::Run() } catch { [Console]::Error.WriteLine($_.Exception.ToString()); exit 1 }
