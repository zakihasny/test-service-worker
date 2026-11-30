param([switch]$Replace)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$archivePath = Join-Path $projectRoot 'employeeassetoperation-localfile.zip'
if ((Test-Path -LiteralPath $archivePath) -and -not $Replace) {
    throw 'Archive already exists. Use -Replace to keep a timestamped backup and rebuild.'
}

# Explicit source allowlist; no .git, installed dependencies, local credentials or previous archives.
$rootFiles = @('.dockerignore', '.env.example', '.gitattributes', '.gitignore', 'AGENTS.md', 'Dockerfile', 'README.md', 'compose.yaml', 'package.json', 'pnpm-lock.yaml', 'skills.md')
$sourceDirectories = @('src', 'public', 'migrations', 'scripts', 'test', 'docs', 'deploy', '.github')
$files = [Collections.Generic.List[IO.FileInfo]]::new()
function Add-SourceFile([IO.FileInfo]$item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Links are not allowed in the archive: $($item.Name)" }
    $relative = [IO.Path]::GetRelativePath($projectRoot, $item.FullName).Replace('\', '/')
    if ($relative.StartsWith('../') -or [IO.Path]::IsPathRooted($relative)) { throw 'File escapes project root.' }
    if ($relative -match '(^|/)(node_modules|\.git)(/|$)' -or $relative -match '\.(zip|log|pem|key|p12|pfx)$' -or ($item.Name.StartsWith('.env') -and $relative -ne '.env.example')) {
        throw "Forbidden deployment input: $relative"
    }
    $files.Add($item)
}
function Add-SourceDirectory([string]$directory) {
    $item = Get-Item -LiteralPath $directory -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Source directory links are not allowed.' }
    foreach ($child in (Get-ChildItem -LiteralPath $directory -Force)) {
        if ($child.PSIsContainer) { Add-SourceDirectory $child.FullName }
        else { Add-SourceFile $child }
    }
}
foreach ($name in $rootFiles) { Add-SourceFile (Get-Item -LiteralPath (Join-Path $projectRoot $name) -Force) }
foreach ($directory in $sourceDirectories) { Add-SourceDirectory (Join-Path $projectRoot $directory) }

Push-Location -LiteralPath $projectRoot
try {
    & pnpm check
    if ($LASTEXITCODE -ne 0) { throw 'Source checks failed; archive was not created.' }
    & pnpm test
    if ($LASTEXITCODE -ne 0) { throw 'Unit tests failed; archive was not created.' }
} finally { Pop-Location }

if (Test-Path -LiteralPath $archivePath) {
    $backupName = 'employeeassetoperation-localfile.previous-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff') + '.zip'
    $backupPath = [IO.Path]::GetFullPath((Join-Path $projectRoot $backupName))
    if ([IO.Path]::GetDirectoryName($backupPath) -ne $projectRoot) { throw 'Invalid backup target.' }
    Move-Item -LiteralPath $archivePath -Destination $backupPath
    Write-Host "Prior archive retained as $backupName"
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$manifest = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
$archive = [IO.Compression.ZipFile]::Open($archivePath, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($file in ($files | Sort-Object FullName)) {
        $entryName = [IO.Path]::GetRelativePath($projectRoot, $file.FullName).Replace('\', '/')
        $manifest.Add($entryName, (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash)
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $entryName, [IO.Compression.CompressionLevel]::Optimal)
    }
} finally { $archive.Dispose() }

# Reopen and decompress every entry; compare each byte stream against the selected source hash.
$verify = [IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    if ($verify.Entries.Count -ne $manifest.Count) { throw 'Archive entry count mismatch.' }
    foreach ($entry in $verify.Entries) {
        if (-not $manifest.ContainsKey($entry.FullName)) { throw 'Unexpected archive entry.' }
        $stream = $entry.Open()
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $hash = [Convert]::ToHexString($sha.ComputeHash($stream)) }
        finally { $sha.Dispose(); $stream.Dispose() }
        if ($hash -ne $manifest[$entry.FullName]) { throw "Archive content mismatch: $($entry.FullName)" }
    }
    foreach ($required in @('Dockerfile', '.dockerignore', 'package.json', 'pnpm-lock.yaml', 'src/web.js', 'src/worker.js', 'src/migrate.js', 'src/queue-setup.js', 'public/index.html', 'migrations/001_initial.json', 'src/redis/bootstrap.lua', 'src/redis/common.lua', 'src/redis/jobs.lua', 'src/redis/process.lua', 'src/redis/outbox.lua')) {
        if (-not $manifest.ContainsKey($required)) { throw "Missing build input: $required" }
    }
} finally { $verify.Dispose() }

$result = Get-Item -LiteralPath $archivePath
[pscustomobject]@{
    Archive = $result.FullName
    Entries = $manifest.Count
    Bytes = $result.Length
    SHA256 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
    Verification = 'Every entry hash matches source; required Docker build inputs are at archive root.'
} | Format-List
