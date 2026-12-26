#Requires -Version 7
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
$archive=[IO.Path]::GetFullPath($Destination,(Get-Location).Path)
if([IO.Path]::GetExtension($archive) -ne '.zip' -or (Test-Path -LiteralPath $archive)){throw 'Choose an unused .zip path'}
$root=Split-Path $PSScriptRoot -Parent
Push-Location $root
try{
  $entries=@('.github','.gitignore','.gitattributes','.prettierrc.json','package.json','package-lock.json','tsconfig.json','src','web','test','lab','probe','docs','examples','scripts','dsh')
  $entries+=(Get-ChildItem -File -Path *.md,*.ts,*.mjs).Name
  $files=foreach($item in $entries){
    $file=Get-Item -LiteralPath $item -Force
    if($file.PSIsContainer){Get-ChildItem -LiteralPath $file.FullName -File -Recurse -Force}else{$file}
  }
  $paths=foreach($file in $files){
    $relative=[IO.Path]::GetRelativePath($root,$file.FullName).Replace('\','/')
    if($file.LinkType -or $relative -match '(^|/)(\.agentweave|\.env|\.git/|node_modules|\.\.)|\.(db|exe|gguf|pem|zip)$'){throw "Unexpected entry $relative"}
    $relative
  }
  tar -a -cf $archive @paths
  if($LASTEXITCODE -ne 0){throw 'Archive failed'}
  $zip=[IO.Compression.ZipFile]::OpenRead($archive)
  try{
    if($zip.Entries.Count -ne $paths.Count){throw 'Count mismatch'}
    foreach($name in $paths){
      $stream=$zip.GetEntry($name).Open()
      try{$hash=(Get-FileHash -InputStream $stream).Hash}finally{$stream.Dispose()}
      if($hash -ne (Get-FileHash -LiteralPath $name).Hash){throw "Mismatch $name"}
    }
  }finally{$zip.Dispose()}
  Write-Output "Verified $($paths.Count) entries"
  Write-Output (Get-FileHash -LiteralPath $archive).Hash
}finally{Pop-Location}
