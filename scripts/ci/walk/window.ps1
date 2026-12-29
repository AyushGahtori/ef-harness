# The walk's hands outside the web page, on Windows: give the app's window the size 1280x800, photograph what is on the
# screen there, fill the system's "choose a folder" window, and close the app as its close button does.
param(
  [Parameter(Mandatory = $true)] [ValidateSet('size', 'shot', 'folder-wait', 'folder-type', 'folder-ok', 'close', 'window-count', 'stop-all')] [string] $Action,
  [string] $Path = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Win {
  public struct Rect { public int Left, Top, Right, Bottom; }
  public delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect rect, int size);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  public static List<IntPtr> Of(int[] pids, string className) {
    var found = new List<IntPtr>();
    EnumWindows((window, data) => {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (Array.IndexOf(pids, (int)pid) >= 0 && IsWindowVisible(window)) {
        var name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        if (name.ToString() == className) found.Add(window);
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[void][Win]::SetProcessDPIAware()

function Get-AppPids { [int[]]@(Get-Process -Name 'EF Harness' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) }
function Get-MainWindow {
  $pids = Get-AppPids
  if (-not $pids) { throw 'the app is not running' }
  $windows = [Win]::Of($pids, 'Chrome_WidgetWin_1')
  $best = $null; $area = 0
  foreach ($window in $windows) {
    $r = New-Object Win+Rect
    [void][Win]::GetWindowRect($window, [ref] $r)
    $a = ($r.Right - $r.Left) * ($r.Bottom - $r.Top)
    if ($a -gt $area) { $area = $a; $best = $window }
  }
  if (-not $best) { throw 'the app shows no window' }
  return $best
}
# What a person sees of the window: without the invisible border Windows adds around it.
function Get-Seen([IntPtr] $window) {
  $r = New-Object Win+Rect
  if ([Win]::DwmGetWindowAttribute($window, 9, [ref] $r, 16) -ne 0) { [void][Win]::GetWindowRect($window, [ref] $r) }
  return $r
}
function Get-Dialog([int] $Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $pids = Get-AppPids
    if ($pids) { $found = [Win]::Of($pids, '#32770'); if ($found.Count -gt 0) { return $found[0] } }
    Start-Sleep -Milliseconds 500
  }
  return $null
}
# Types into whatever has the keyboard. SendKeys reads + ^ % ~ ( ) { } [ ] as commands unless they are in braces.
function Send-Text([string] $text) {
  [System.Windows.Forms.SendKeys]::SendWait(($text -replace '[+^%~(){}\[\]]', '{$0}'))
}

switch ($Action) {
  'size' {
    $window = Get-MainWindow
    [void][Win]::ShowWindow($window, 9)
    [void][Win]::SetWindowPos($window, [IntPtr]::Zero, 0, 0, 1280, 800, 0x40)
    Start-Sleep -Milliseconds 800
    $whole = New-Object Win+Rect
    [void][Win]::GetWindowRect($window, [ref] $whole)
    $seen = Get-Seen $window
    $left = $seen.Left - $whole.Left; $top = $seen.Top - $whole.Top
    $right = $whole.Right - $seen.Right; $bottom = $whole.Bottom - $seen.Bottom
    [void][Win]::SetWindowPos($window, [IntPtr]::Zero, -$left, -$top, 1280 + $left + $right, 800 + $top + $bottom, 0x40)
    [void][Win]::SetForegroundWindow($window)
    Start-Sleep -Milliseconds 800
    $seen = Get-Seen $window
    $screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
    Write-Output "window $($seen.Right - $seen.Left)x$($seen.Bottom - $seen.Top) on a screen $($screen.Width)x$($screen.Height)"
  }
  'shot' {
    $window = Get-MainWindow
    $r = Get-Seen $window
    $bitmap = New-Object System.Drawing.Bitmap ($r.Right - $r.Left), ($r.Bottom - $r.Top)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($r.Left, $r.Top, 0, 0, $bitmap.Size)
    $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
  }
  'folder-wait' {
    $dialog = Get-Dialog 45
    if (-not $dialog) { throw 'no window to choose a folder opened' }
    [void][Win]::SetForegroundWindow($dialog)
    Write-Output 'the window to choose a folder is open'
  }
  # The folder window opens with the cursor in its "Folder:" box, so the path is typed there as a person would.
  'folder-type' {
    $dialog = Get-Dialog 10
    [void][Win]::SetForegroundWindow($dialog)
    Start-Sleep -Milliseconds 500
    Send-Text $Path
    Start-Sleep -Milliseconds 800
    Write-Output 'the folder is typed in'
  }
  'folder-ok' {
    $dialog = Get-Dialog 10
    [void][Win]::SetForegroundWindow($dialog)
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Seconds 2
    # The first Enter can only step into the folder; the second one chooses it.
    if (Get-Dialog 1) {
      [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
      Start-Sleep -Seconds 2
    }
    if (Get-Dialog 1) { throw 'the folder window did not close' }
    Write-Output 'the folder is chosen'
  }
  'close' {
    [void][Win]::PostMessage((Get-MainWindow), 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
    Write-Output 'asked the window to close'
  }
  # How many windows of the app a person can see: none while it only sits in the tray.
  'window-count' {
    $pids = Get-AppPids
    if (-not $pids) { Write-Output 'not running'; return }
    Write-Output ([Win]::Of($pids, 'Chrome_WidgetWin_1').Count)
  }
  # Ends every program that runs from the installed app's folder or its staged CLI folder, as switching the computer off
  # would. -Path is the app's .exe in that folder, so nothing the test did not install is touched.
  'stop-all' {
    $folder = (Split-Path -Parent $Path) + '\'
    $staged = (Join-Path $env:APPDATA 'com.efharness.desktop') + '\'
    $roots = @($folder, $staged)
    $find = {
      @(Get-Process | Where-Object {
        $p = $_.Path
        $p -and ($roots | Where-Object { $p.StartsWith($_, [System.StringComparison]::OrdinalIgnoreCase) })
      })
    }
    $stopped = 0
    for ($round = 0; $round -lt 5; $round++) {
      $mine = & $find
      if ($mine.Count -eq 0) { break }
      $stopped += $mine.Count
      $mine | Stop-Process -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
    }
    Write-Output "ended $stopped programs of the app"
  }
}
