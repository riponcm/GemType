// GemType Desktop — long-lived PowerShell helper for Windows window/keyboard calls.
// Starting PowerShell and compiling the P/Invoke types costs over a second, so
// it is done once at launch instead of several times per fix.

'use strict';

const { spawn } = require('child_process');
const readline = require('readline');

// One command per stdin line, one "ok <value>" or "err <message>" line back.
// The loop ends when stdin closes, so the helper cannot outlive GemType.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace N -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int pid);
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);
'@
$shell = New-Object -ComObject WScript.Shell
function Get-Front { $p = 0; [void][N.U]::GetWindowThreadProcessId([N.U]::GetForegroundWindow(), [ref]$p); $p }
function Set-Front([int]$target) {
  if ((Get-Front) -eq $target) { return }
  [void]$shell.AppActivate($target)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ((Get-Front) -ne $target) {
    if ($sw.ElapsedMilliseconds -gt 500) { throw 'the original window is not active' }
    Start-Sleep -Milliseconds 10
  }
}
function Send-Combo([byte]$vk) {
  # Keys still held from the hotkey would turn Ctrl+C into Ctrl+Shift+C.
  $held = 0x10, 0x11, 0x12, 0x5B, 0x5C, 0x0D
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($held | Where-Object { [N.U]::GetAsyncKeyState($_) -lt 0 }) {
    if ($sw.ElapsedMilliseconds -gt 2000) { throw 'release the shortcut keys and try again' }
    Start-Sleep -Milliseconds 10
  }
  $z = [System.UIntPtr]::Zero
  [N.U]::keybd_event(0x11, 0, 0, $z); Start-Sleep -Milliseconds 15
  [N.U]::keybd_event($vk, 0, 0, $z); Start-Sleep -Milliseconds 15
  [N.U]::keybd_event($vk, 0, 2, $z); Start-Sleep -Milliseconds 15
  [N.U]::keybd_event(0x11, 0, 2, $z)
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $cmd, $arg = $line -split ' ', 2
    $out = switch ($cmd) {
      'ping' { $PID }
      'front' { Get-Front }
      'activate' { Set-Front $arg }
      'copy' { Send-Combo 0x43 }
      'paste' { Send-Combo 0x56 }
      default { throw "unknown command $cmd" }
    }
    [Console]::Out.WriteLine("ok $out")
  } catch { [Console]::Out.WriteLine('err ' + ($_.Exception.Message -replace '\\s+', ' ')) }
}
`;

function createWinHelper({ timeoutMs = 5000 } = {}) {
  let child = null;
  let queue = []; // requests awaiting a reply, oldest first

  function drop(proc, message) {
    if (child !== proc) return;
    child = null;
    const waiting = queue;
    queue = [];
    waiting.forEach((q) => q.reject(new Error(message)));
    proc.kill();
  }

  function start() {
    if (child) return;
    const proc = spawn('powershell',
      ['-NoProfile', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = proc;
    proc.on('error', (e) => drop(proc, 'Windows helper failed: ' + e.message));
    proc.on('exit', () => drop(proc, 'Windows helper exited'));
    proc.stdin.on('error', () => drop(proc, 'Windows helper exited'));
    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      const q = child === proc && queue.shift();
      if (!q) return;
      if (line.startsWith('ok')) q.resolve(line.slice(3));
      else q.reject(new Error(line.slice(4)));
    });
  }

  function send(command) {
    start();
    const proc = child;
    return new Promise((resolve, reject) => {
      // A late reply would be matched to the wrong request, so a timeout
      // discards the process; the next request starts a new one.
      const timer = setTimeout(() => drop(proc, 'Windows helper timed out'), timeoutMs);
      queue.push({
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      proc.stdin.write(command + '\n');
    });
  }

  return { start, send, stop: () => { if (child) drop(child, 'Windows helper stopped'); } };
}

module.exports = { createWinHelper };
