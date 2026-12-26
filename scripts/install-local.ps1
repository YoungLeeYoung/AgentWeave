#Requires -Version 7
param([ValidateRange(1,12)][int]$Concurrency=4)
$ErrorActionPreference='Stop'
$homeDir=Join-Path (Split-Path $PSScriptRoot -Parent) '.agentweave'
New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
$archive=Join-Path $homeDir 'llama.zip'
$dest=Join-Path $homeDir 'llama'
if(!(Test-Path -LiteralPath $archive)){
  curl.exe -fSL --retry 3 -o "$archive.partial" 'https://github.com/ggml-org/llama.cpp/releases/download/b13718/llama-b13718-bin-win-cpu-x64.zip'
  if($LASTEXITCODE -ne 0){throw 'Download failed'}
  Move-Item -LiteralPath "$archive.partial" -Destination $archive
}
if((Get-FileHash -LiteralPath $archive).Hash -ne 'ca89c205048e38ec40f2408b8b9d1b5092db20c12e1ad4c71596c2c6f96a5c78'){throw 'llama.cpp archive mismatch'}
if(!(Test-Path -LiteralPath $dest)){
  Expand-Archive -LiteralPath $archive -DestinationPath $dest
}
if(!(Test-Path -LiteralPath (Join-Path $dest 'llama-server.exe'))){throw 'Missing llama-server.exe'}
& (Join-Path $PSScriptRoot 'models.ps1') -Concurrency $Concurrency -WithThreeB
