# The walk's hands outside the web page, on Windows: give the app's window the size 1280x800, photograph what is on the
# screen there, fill the system's "choose a folder" window, and close the app as its close button does.
param(
  [Parameter(Mandatory = $true)] [ValidateSet('size', 'shot', 'folder-wait', 'folder-type', 'folder-ok', 'close', 'enter')] [string] $Action,
  [string] $Path = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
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
function Find-In([IntPtr] $window, [string] $id, $type) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($window)
  $byId = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
  $byType = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $type)
  $both = New-Object System.Windows.Automation.AndCondition($byId, $byType)
  return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $both)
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
  'folder-type' {
    $dialog = Get-Dialog 10
    $edit = Find-In $dialog '1152' ([System.Windows.Automation.ControlType]::Edit)
    if (-not $edit) { throw 'the folder window has no box for the folder name' }
    $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Path)
    Write-Output 'the folder is typed in'
  }
  'folder-ok' {
    $dialog = Get-Dialog 10
    $button = Find-In $dialog '1' ([System.Windows.Automation.ControlType]::Button)
    if (-not $button) { throw 'the folder window has no button to choose the folder' }
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Seconds 2
    # The first press can only step into the folder; the second one chooses it.
    $still = Get-Dialog 1
    if ($still) {
      $button = Find-In $still '1' ([System.Windows.Automation.ControlType]::Button)
      if ($button) { $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
      Start-Sleep -Seconds 2
    }
    if (Get-Dialog 1) { throw 'the folder window did not close' }
    Write-Output 'the folder is chosen'
  }
  'close' {
    [void][Win]::PostMessage((Get-MainWindow), 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
    Write-Output 'asked the window to close'
  }
  'enter' {
    $dialog = Get-Dialog 5
    if (-not $dialog) { Write-Output 'nothing was asked'; return }
    [void][Win]::SetForegroundWindow($dialog)
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Write-Output 'pressed Enter on the question'
  }
}
