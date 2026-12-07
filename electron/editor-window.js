'use strict';
const { execFile } = require('node:child_process');

// Unreal's capture tool fails with CAPTURE_FAILED while the editor is minimized.
// SW_SHOWNOACTIVATE (4) restores the window without taking focus from the user.
const SCRIPT = [
  '$sig = \'[DllImport("user32.dll")] public static extern bool ShowWindowAsync(System.IntPtr h, int n); [DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);\'',
  'Add-Type -MemberDefinition $sig -Name Win -Namespace CortexEditor',
  'Get-Process UnrealEditor -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and [CortexEditor.Win]::IsIconic($_.MainWindowHandle) } | ForEach-Object { [void][CortexEditor.Win]::ShowWindowAsync($_.MainWindowHandle, 4); "restored" }',
].join('; ');

/** Restores a minimized Unreal Editor window. Resolves true when one was restored. */
function restoreEditorWindow({ platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, timeout: 10000 },
      (err, out) => resolve(!err && /restored/.test(String(out || ''))));
  });
}

module.exports = { restoreEditorWindow, SCRIPT };
