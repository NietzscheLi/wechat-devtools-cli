#Requires -Version 7
$ErrorActionPreference = 'Stop'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Error '未找到 Node.js；请安装 Node.js 18+ 并确保 node 在 PATH 中。'
  exit 1
}

& $node.Source (Join-Path $PSScriptRoot 'wechat-devtools.mjs') @args
exit $LASTEXITCODE
