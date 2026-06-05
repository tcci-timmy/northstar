$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Node = if ($env:NORTHSTAR_NODE) { $env:NORTHSTAR_NODE } else { "node" }

& $Node (Join-Path $ScriptDir "northstar-watch-here.mjs")
exit $LASTEXITCODE
