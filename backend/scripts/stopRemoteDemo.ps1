# Stops only DeliverFlow's isolated demo processes, leaving normal app servers running.
$ErrorActionPreference = 'Stop'
$demoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\database\private-imports\remote-demo'))
foreach ($kind in @('tunnel','server')) {
    $pidFile = Join-Path $demoRoot "$kind.pid"
    if (-not (Test-Path -LiteralPath $pidFile)) { continue }
    $demoProcessId = [int](Get-Content -LiteralPath $pidFile)
    $demoProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$demoProcessId"
    if (-not $demoProcess) { continue }
    $matchesDemo = if ($kind -eq 'tunnel') {
        $demoProcess.Name -eq 'cloudflared.exe' -and $demoProcess.CommandLine -like '*http://127.0.0.1:3201*'
    } else {
        $demoProcess.Name -eq 'node.exe' -and $demoProcess.CommandLine -like '*scripts/remoteDemo.js*--isolated-remote-demo*'
    }
    if ($matchesDemo) { Stop-Process -Id $demoProcessId }
    else { Write-Warning "Skipped $kind PID because it no longer belongs to this demo." }
}
Push-Location $PSScriptRoot\..
try {
@'
import {readFile} from 'node:fs/promises';
import pool from './src/config/db.js';
try {
  const state=JSON.parse(await readFile('../database/private-imports/remote-demo/access-private.json','utf8'));
  if(!/^df_demo_\d+_[a-f0-9]{8}$/.test(state.schema)) throw new Error('Invalid demo schema');
  await pool.query(`UPDATE ${state.schema}.api_access_tokens SET revoked_at=NOW() WHERE revoked_at IS NULL`);
  console.log('Remote demo stopped and its API tokens revoked. Demo records retained.');
} finally {await pool.end();}
'@ | node --input-type=module -
} finally { Pop-Location }
