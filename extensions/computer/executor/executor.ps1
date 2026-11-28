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

public static class Exec {
  static JavaScriptSerializer js = new JavaScriptSerializer();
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
                            "bootMs", Math.Round(bootMs, 0), "dpi", dpiState, "clr", Environment.Version.ToString(), "bits", IntPtr.Size * 8);
      case "displays": return Displays();
      case "screenshot": return Screenshot(a);
      case "cursor": return Cur();
      case "click": return Click(a);
      case "move": return Move(a);
      case "drag": return Drag(a);
      case "mouse_down": return MouseButton(a, true);
      case "mouse_up": return MouseButton(a, false);
      case "scroll": return Scroll(a);
      case "type": return TypeText(a);
      case "key": return Key(a);
      case "windows": return Windows(a);
      case "elements": return OnWorker(delegate() { return Elements(a); }, Int(a, "timeoutMs", 10000));
      case "act": return Act(a);
      case "clipboard": return Clip(a);
      case "focus": return Focus(a);
      case "hit": return Hit(a);
      case "close": return D("posted", Nat.PostMessage(Hwnd(a, "hwnd"), 0x10, IntPtr.Zero, IntPtr.Zero));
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
  static object Screenshot(Dictionary<string, object> a) {
    string format = Str(a, "format", "jpeg").ToLowerInvariant();
    int max = Int(a, "max", 1568); double maxPixels = Num(a, "maxPixels", 1150000);
    int quality = Math.Min(100, Math.Max(1, Int(a, "quality", 80)));
    bool wantData = Bool(a, "data", true);
    Dictionary<string, object> reg = Sub(a, "region");
    Stopwatch t = Stopwatch.StartNew();
    Bitmap bmp; int ox, oy; string source; bool pwOk = true;
    int vx = Nat.GetSystemMetrics(76), vy = Nat.GetSystemMetrics(77), vw = Nat.GetSystemMetrics(78), vh = Nat.GetSystemMetrics(79);
    if (Has(a, "hwnd")) {
      IntPtr h = Hwnd(a, "hwnd"); RECT r;
      if (!Nat.IsWindow(h) || !Nat.GetWindowRect(h, out r)) throw new Exception("invalid hwnd");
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
    MemoryStream ms = new MemoryStream(); string mime;
    if (format == "png") { mime = "image/png"; outp.Save(ms, ImageFormat.Png); }
    else {
      format = "jpeg"; mime = "image/jpeg";
      EncoderParameters ep = new EncoderParameters(1);
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
      outp.Save(ms, Codec("image/jpeg"), ep);
    }
    int ow = outp.Width, oh = outp.Height;
    if (!object.ReferenceEquals(outp, bmp)) outp.Dispose();
    bmp.Dispose();
    double totalMs = t.Elapsed.TotalMilliseconds;
    byte[] bytes = ms.ToArray();
    return D("format", format, "mime", mime, "width", ow, "height", oh, "srcWidth", bw, "srcHeight", bh, "scale", Math.Round(scale, 5),
             "origin", D("x", ox, "y", oy), "source", source, "pwOk", pwOk,
             "bytes", bytes.Length, "captureMs", Math.Round(capMs, 1), "totalMs", Math.Round(totalMs, 1),
             "base64", wantData ? Convert.ToBase64String(bytes) : null);
  }

  // ---------- windows ----------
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
      list.Add(D("hwnd", h.ToInt64(), "title", title, "class", cn.ToString(), "pid", (int)pid, "process", ProcOf(pid),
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
  static object Elements(Dictionary<string, object> a) {
    int maxDepth = Int(a, "maxDepth", 5), maxNodes = Int(a, "maxNodes", 400);
    CacheRequest req = new CacheRequest();
    req.Add(AutomationElement.NameProperty); req.Add(AutomationElement.ControlTypeProperty); req.Add(AutomationElement.BoundingRectangleProperty);
    req.Add(AutomationElement.AutomationIdProperty); req.Add(AutomationElement.ClassNameProperty); req.Add(AutomationElement.IsEnabledProperty);
    req.Add(AutomationElement.IsOffscreenProperty); req.Add(AutomationElement.IsPasswordProperty); req.Add(AutomationElement.HasKeyboardFocusProperty);
    foreach (AutomationProperty p in PatProps) req.Add(p);
    req.Add(ValuePattern.ValueProperty); req.Add(TogglePattern.ToggleStateProperty); req.Add(SelectionItemPattern.IsSelectedProperty); req.Add(ExpandCollapsePattern.ExpandCollapseStateProperty);
    req.TreeScope = TreeScope.Element; req.TreeFilter = Automation.ControlViewCondition;
    int[] cnt = new int[2]; Dictionary<string, object> tree; curReq = req;
    using (req.Activate()) {
      AutomationElement root;
      if (Has(a, "id")) { AutomationElement e; if (!elById.TryGetValue(Str(a, "id", ""), out e)) throw new Exception("unknown id"); root = e.GetUpdatedCache(req); }
      else root = AutomationElement.FromHandle(Hwnd(a, "hwnd")).GetUpdatedCache(req);
      tree = Node(root, 0, maxDepth, cnt, maxNodes);
    }
    return D("root", tree, "count", cnt[0], "truncated", cnt[1] > 0);
  }
  static object Act(Dictionary<string, object> a) {
    string id = Str(a, "id", ""); AutomationElement el;
    if (!elById.TryGetValue(id, out el)) throw new Exception("unknown id '" + id + "': run elements first");
    string action = Str(a, "action", "invoke").ToLowerInvariant(); string val = Str(a, "value", "");
    string state = null;
    OnWorker(delegate() {
      if (action == "invoke") ((InvokePattern)el.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
      else if (action == "set") ((ValuePattern)el.GetCurrentPattern(ValuePattern.Pattern)).SetValue(val);
      else if (action == "toggle") { TogglePattern tp = (TogglePattern)el.GetCurrentPattern(TogglePattern.Pattern); tp.Toggle(); state = tp.Current.ToggleState.ToString(); }
      else throw new Exception("unknown action: " + action);
      return null;
    }, Int(a, "timeoutMs", 4000));
    Thread.Sleep(60);
    return D("action", action, "state", state);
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
    PointOk(x, y); Expect(a, x, y, "");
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
    GoTo(x, y); Thread.Sleep(15);
    return D("cursor", Cur());
  }
  static object MouseButton(Dictionary<string, object> a, bool pressed) {
    string btn = Str(a, "button", "left").ToLowerInvariant(); uint down, up, data; Btn(btn, out down, out up, out data);
    if (Has(a, "x") && Has(a, "y")) { GoTo(Int(a, "x", 0), Int(a, "y", 0)); Thread.Sleep(15); }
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
    if (Has(a, "x") && Has(a, "y")) { GoTo(Int(a, "x", 0), Int(a, "y", 0)); Thread.Sleep(20); }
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
    if (Has(a, "expect")) {
      IntPtr fg = Nat.GetForegroundWindow(); IntPtr root = Nat.GetAncestor(fg, 2); if (root == IntPtr.Zero) root = fg;
      if (root != Hwnd(a, "expect")) throw new Exception("refused: foreground window is not the expected one");
    }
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
  static object Key(Dictionary<string, object> a) {
    List<ushort> keys = ParseKeys(Str(a, "keys", ""));
    bool onlyDown = Bool(a, "down", false), onlyUp = Bool(a, "up", false);
    if (onlyDown && onlyUp) throw new Exception("key: down and up are exclusive");
    int repeat = Math.Min(200, Math.Max(1, Int(a, "repeat", 1)));
    double hold = Math.Min(30.0, Math.Max(0.0, Num(a, "hold", 0)));
    if (onlyDown) { foreach (ushort vk in keys) Send(new INPUT[] { VkIn(vk, false) }); return D("down", keys.Count); }
    if (onlyUp) { for (int i = keys.Count - 1; i >= 0; i--) Send(new INPUT[] { VkIn(keys[i], true) }); return D("up", keys.Count); }
    List<ushort> mods = new List<ushort>(), mains = new List<ushort>();
    foreach (ushort vk in keys) { if (IsMod(vk)) mods.Add(vk); else mains.Add(vk); }
    ModsDown(mods);
    try {
      if (mains.Count == 0) { if (hold > 0) Thread.Sleep((int)(hold * 1000)); else Thread.Sleep(30); }
      for (int r = 0; r < repeat && mains.Count > 0; r++) {
        foreach (ushort vk in mains) Send(new INPUT[] { VkIn(vk, false) });
        if (hold > 0) Thread.Sleep((int)(hold * 1000));
        for (int i = mains.Count - 1; i >= 0; i--) Send(new INPUT[] { VkIn(mains[i], true) });
        if (r < repeat - 1) Thread.Sleep(30);
      }
    } finally { ModsUp(mods); }
    return D("keys", keys.Count, "repeat", repeat, "hold", hold);
  }
  static object Focus(Dictionary<string, object> a) {
    IntPtr h = Hwnd(a, "hwnd");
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
    return D("hwnd", r.ToInt64(), "title", r == IntPtr.Zero ? "" : TitleOf(r));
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
