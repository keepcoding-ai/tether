// The query behind `DaemonIo.holders` on Windows: which processes have a file open, asked of the Restart Manager, which only
// reads here (a session is started, the file named, the list read, the session ended; nothing is ever shut down or restarted),
// and the process table read right after it. One PowerShell per call, whatever the number of files. The script is fixed and the
// paths, which agents wrote, reach it only as JSON on stdin: never in its text nor on a command line. No process' command line
// is read. ops-os.ts serves it as the operation `fileHolders`.
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import type { FileHolders } from '../daemon/ext-api.ts'
import { allUnread, checkHolderFiles, joinHolders, parseHolders, type HoldersSample } from './file-holders.ts'

/** Output format: see parseHolders. ERROR_MORE_DATA (234) asks again with the size it named, a few times and up to a ceiling. */
export const HOLDERS_SCRIPT = `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TetherHolders {
  [StructLayout(LayoutKind.Sequential)] public struct Unique { public int pid; public uint low; public uint high; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct Info {
    public Unique process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string app;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string service;
    public int type; public uint status; public uint session; public int restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint apps, IntPtr processes, uint services, IntPtr serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] Info[] list, out uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  public static string Of(string file) {
    if (!System.IO.File.Exists(file)) return " missing";
    uint session;
    if (RmStartSession(out session, 0, new StringBuilder(64)) != 0) return " failed";
    try {
      if (RmRegisterResources(session, 1, new string[] { file }, 0, IntPtr.Zero, 0, IntPtr.Zero) != 0) return " failed";
      uint size = 16;
      for (int attempt = 0; attempt < 5; attempt++) {
        Info[] list = new Info[size];
        uint count = size, needed, reasons;
        int error = RmGetList(session, out needed, ref count, list, out reasons);
        if (error == 234 && needed <= 4096) { size = Math.Max(needed, size) + 8; continue; }
        if (error != 0) return " failed";
        StringBuilder text = new StringBuilder();
        for (uint i = 0; i < count; i++) text.Append(' ').Append(list[i].process.pid).Append(':').Append(((ulong)list[i].process.high << 32) | list[i].process.low);
        return text.ToString();
      }
      return " failed";
    } finally { RmEndSession(session); }
  }
}
'@
$o=[Console]::Out
$q=ConvertFrom-Json ([Console]::In.ReadToEnd())
foreach ($f in $q.files) {
  $r=' failed'
  try { $r=[TetherHolders]::Of([string]$f) } catch { }
  $o.WriteLine('f' + $r)
}
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,KernelModeTime,UserModeTime,WriteOperationCount | ForEach-Object {
  if ($_.CreationDate) { $o.WriteLine("p $($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToUniversalTime().ToFileTimeUtc()) $($_.KernelModeTime + $_.UserModeTime) $($_.WriteOperationCount) $($_.Name)") }
}
$o.WriteLine('end')
`

/** Asks once. `own` holds the pid of the PowerShell itself, which must not count as a holder. */
type Query = (files: readonly string[]) => Promise<{ sample: HoldersSample; own: number }>

function windowsQuery(timeoutMs: number): Query {
  return (files) => new Promise((done, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', HOLDERS_SCRIPT],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err)
        try { done({ sample: parseHolders(stdout, files.length), own: child.pid! }) } catch (e) { reject(e) }
      })
    child.stdin!.on('error', () => { /* it died before reading: surfaces as its exit */ })
    // ASCII only: PowerShell reads stdin in the console's code page.
    const json = JSON.stringify({ files: files.map((f) => resolve(f)) })
    child.stdin!.end(json.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
  })
}

/**
 * The operation. Queries go one at a time, the others wait; a query that fails answers `failed` for its files and the next goes
 * on. `ownPids`: the service's own processes, read when the answer is put together.
 */
export function createFileHolders(opts: { timeoutMs: number; ownPids: () => readonly (number | undefined)[]; platform?: NodeJS.Platform; query?: Query }): (files: readonly string[]) => Promise<FileHolders[]> {
  const query = opts.query ?? windowsQuery(opts.timeoutMs)
  let last: Promise<unknown> = Promise.resolve()
  return async (files) => {
    checkHolderFiles(files)
    if ((opts.platform ?? process.platform) !== 'win32') return allUnread(files, 'unsupported')
    if (!files.length) return []
    const answer = last.then(async () => {
      try {
        const { sample, own } = await query(files)
        return joinHolders(sample, new Set([own, ...opts.ownPids().filter((p) => p !== undefined)]))
      } catch {
        return allUnread(files, 'failed')
      }
    })
    last = answer
    return answer
  }
}
