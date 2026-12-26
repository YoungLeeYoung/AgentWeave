param([int]$Concurrency=6,[switch]$WithThreeB)
$ErrorActionPreference='Stop'
$root=Join-Path (Split-Path $PSScriptRoot -Parent) '.agentweave/models'
New-Item -ItemType Directory -Force -Path $root | Out-Null
$items=@(
  @{scale='0.5';length=491400064;hash='1d9614638d18024d0fbb36575a15f1302a3adf044df10345688ec4f6e1c4ff32'},
  @{scale='1.5';length=1117320768;hash='cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046'}
)
if($WithThreeB){$items+=@{scale='3';length=2104932800;hash='724fb256bec1ff062b2f65e4569e871ad2e95ab2a3989723d1769c54294730b7'}}
foreach($item in $items){
  $scale=$item.scale
  $file="qwen2.5-coder-${scale}b-instruct-q4_k_m.gguf"
  $path=Join-Path $root "$scale.gguf"
  if((Test-Path -LiteralPath $path) -and (Get-FileHash -LiteralPath $path).Hash -eq $item.hash){continue}
  $url="https://www.modelscope.cn/models/Qwen/Qwen2.5-Coder-${scale}B-Instruct-GGUF/resolve/master/$file"
  $chunk=8MB
  $length=$item.length
  $parts=0..([math]::Ceiling($length/$chunk)-1)
  $parts | ForEach-Object -ThrottleLimit $Concurrency -Parallel {
    $p=Join-Path $using:root "ms-$using:scale-$_.part"
    $lo=$_*$using:chunk
    $hi=[Math]::Min([long]($lo+$using:chunk-1),[long]($using:length-1))
    if((Test-Path -LiteralPath $p) -and (Get-Item -LiteralPath $p).Length -eq ($hi-$lo+1)){return}
    curl.exe -fsSL --connect-timeout 40 --max-time 360 --retry 3 --range "$lo-$hi" -o $p $using:url
    if($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $p).Length -ne ($hi-$lo+1)){throw "Part $_ failed"}
  }
  $out=[IO.File]::Create("$path.tmp")
  try{
    foreach($index in $parts){
      $source=[IO.File]::OpenRead((Join-Path $root "ms-$scale-$index.part"))
      try{$source.CopyTo($out)}finally{$source.Dispose()}
    }
  }finally{$out.Dispose()}
  if((Get-FileHash -LiteralPath "$path.tmp").Hash -ne $item.hash){throw 'SHA256 mismatch'}
  Move-Item -LiteralPath "$path.tmp" -Destination $path
  foreach($index in $parts){
    Remove-Item -LiteralPath (Join-Path $root "ms-$scale-$index.part")
  }
  Write-Output "Verified $scale"
}
