# The only place accepting a key is the test Zotero window, not this script.
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$guard = [Threading.Mutex]::new($false,'Local\ZoteroPDFPairOnePageValidation')
if (-not $guard.WaitOne(0)) {
  $ws = New-Object -ComObject WScript.Shell
  [void]$ws.AppActivate('授权一次 OpenAI 实测')
  Write-Output 'A validation window is already open. Use Alt+Tab to switch to Zotero.'
  $guard.Dispose()
  exit 0
}
try {
  Set-Location -LiteralPath $repo
  $env:ZOTERO_PLUGIN_ZOTERO_BIN_PATH='D:/Zotero/zotero.exe'
  $env:MOZ_NO_REMOTE='1'
  $env:PDF_PAIR_TEST_LIVE_ONE='1'
  $env:PDF_PAIR_TEST_XPI=(Resolve-Path -LiteralPath '.scaffold/candidate/zotero-pdf-pair-0.1.7.xpi').Path
  & npm.cmd test
  $status=$LASTEXITCODE
} finally { $guard.ReleaseMutex(); $guard.Dispose() }
exit $status
