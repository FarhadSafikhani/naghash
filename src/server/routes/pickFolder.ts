import type { FastifyInstance } from 'fastify'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, writeFile, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const execFileAsync = promisify(execFile)

function psSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

async function pickFolderWindows(initialPath?: string): Promise<string | null> {
  const scriptPath = join(tmpdir(), `naghash-pick-${randomUUID()}.ps1`)
  let selectedPathLine = ''
  if (initialPath?.trim()) {
    try {
      await access(initialPath.trim(), constants.F_OK)
      selectedPathLine = `$dialog.SelectedPath = ${psSingleQuote(initialPath.trim())}`
    } catch {
      // ignore missing initial path
    }
  }

  // WinForms dialogs from a Node-spawned process often open behind Cursor/browser
  // (or appear "stuck"). Force an STA thread + foreground owner window.
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NaghashNative {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  public const int SW_RESTORE = 9;
}
"@

$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose output folder'
$dialog.ShowNewFolderButton = $true
${selectedPathLine}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Naghash'
$form.TopMost = $true
$form.ShowInTaskbar = $true
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.Size = New-Object System.Drawing.Size(200, 60)
$form.Opacity = 0

$form.Show()
$form.Activate()
[void][NaghashNative]::ShowWindow($form.Handle, [NaghashNative]::SW_RESTORE)
[void][NaghashNative]::BringWindowToTop($form.Handle)
[void][NaghashNative]::SetForegroundWindow($form.Handle)

$result = $dialog.ShowDialog($form)
$path = if ($result -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.SelectedPath } else { '' }
$form.Close()
$form.Dispose()
$dialog.Dispose()
if ($path) { [Console]::Out.Write($path) }
`
  await writeFile(scriptPath, script, 'utf8')
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: false, maxBuffer: 1024 * 1024 },
    )
    const path = stdout.trim()
    return path.length > 0 ? path : null
  } finally {
    await unlink(scriptPath).catch(() => undefined)
  }
}

export async function pickFolderRoute(app: FastifyInstance) {
  app.post<{ Body: { initialPath?: string } }>('/api/pick-folder', async (request, reply) => {
    if (process.platform !== 'win32') {
      return reply.code(501).send({
        error: 'Folder picker is only implemented for Windows in v1. Type the path instead.',
      })
    }
    const initialPath =
      typeof request.body?.initialPath === 'string' ? request.body.initialPath : undefined
    const path = await pickFolderWindows(initialPath)
    if (!path) return reply.code(200).send({ path: null, cancelled: true })
    return { path, cancelled: false }
  })
}
