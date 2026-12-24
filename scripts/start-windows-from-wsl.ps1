param(
  [Parameter(Mandatory = $true)][string]$SourceRoot,
  [Parameter(Mandatory = $true)][string]$Distro
)

$ErrorActionPreference = 'Stop'

function Write-Utf8NoBom([string]$Path, [string]$Text) {
  if ((Test-Path -LiteralPath $Path) -and [System.IO.File]::ReadAllText($Path).Equals($Text)) { return }
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Text, $encoding)
}

function Copy-Changed([string]$Source, [string]$Destination) {
  if ((Test-Path -LiteralPath $Destination) -and
      (Get-FileHash -LiteralPath $Source).Hash -eq (Get-FileHash -LiteralPath $Destination).Hash) { return }
  Copy-Item -Force -LiteralPath $Source -Destination $Destination
}

function Wait-Turn([System.Threading.Mutex]$Turn, [int]$Milliseconds) {
  try { return $Turn.WaitOne($Milliseconds) }
  catch [System.Threading.AbandonedMutexException] { return $true } # a start that was ended left it to this one
}

function Get-HashPrefix([string]$Identity) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Identity)
    $hash = $sha.ComputeHash($bytes)
    return ([System.BitConverter]::ToString($hash) -replace '-', '').Substring(0, 16).ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Get-JsonProperty($Object, [string]$Name) {
  if ($null -eq $Object) { return $null }
  $property = $Object.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

$sourcePackage = Join-Path $SourceRoot 'package.json'
$sourceLock = Join-Path $SourceRoot 'package-lock.json'
$sourceBootstrap = Join-Path $SourceRoot 'scripts\windows-dev-bootstrap.js'
$sourceRuntime = Join-Path $SourceRoot 'src\runtime-source.js'
$sourcePostinstall = Join-Path $SourceRoot 'scripts\postinstall.js'
$sourcePtyPerms = Join-Path $SourceRoot 'scripts\fix-pty-perms.js'
foreach ($required in @($sourcePackage, $sourceLock, $sourceBootstrap, $sourceRuntime, $sourcePostinstall, $sourcePtyPerms)) {
  if (-not (Test-Path -LiteralPath $required)) {
    throw "Required development file is missing: $required"
  }
}

$runnerKey = Get-HashPrefix "$Distro`n$SourceRoot"
$runnerBase = Join-Path $env:LOCALAPPDATA "AgentTermWslDev\$runnerKey"

# A source launch may overlap older AgentTerm processes. Windows keeps files in
# their Electron distribution locked, so npm ci must never replace a dependency
# tree that a running generation can still be using. Derive an immutable cache
# generation from the inputs that affect npm ci; test/build command edits do not
# create a needless generation, while dependency or lifecycle changes do.
$manifest = Get-Content -Raw -LiteralPath $sourcePackage | ConvertFrom-Json
$lockHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $sourceLock).Hash
$installManifest = [ordered]@{}
foreach ($name in @(
  'dependencies', 'devDependencies', 'optionalDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'bundledDependencies',
  'bundleDependencies', 'overrides', 'workspaces', 'os', 'cpu', 'libc',
  'engines', 'packageManager', 'allowScripts'
)) {
  $installManifest[$name] = Get-JsonProperty $manifest $name
}
$lifecycleScripts = [ordered]@{}
$sourceScripts = Get-JsonProperty $manifest 'scripts'
foreach ($name in @(
  'preinstall', 'install', 'postinstall', 'prepublish',
  'preprepare', 'prepare', 'postprepare'
)) {
  $lifecycleScripts[$name] = Get-JsonProperty $sourceScripts $name
}
$installManifest['scripts'] = $lifecycleScripts
$installIdentity = @(
  $lockHash,
  ($installManifest | ConvertTo-Json -Depth 100 -Compress),
  (Get-FileHash -Algorithm SHA256 -LiteralPath $sourcePostinstall).Hash,
  (Get-FileHash -Algorithm SHA256 -LiteralPath $sourcePtyPerms).Hash
) -join "`n"
$dependencyKey = Get-HashPrefix $installIdentity
$runnerRoot = Join-Path $runnerBase "runtime\$dependencyKey"
$runnerScripts = Join-Path $runnerRoot 'scripts'
$runnerPackage = Join-Path $runnerRoot 'package.json'
$runnerLock = Join-Path $runnerRoot 'package-lock.json'
$runnerBootstrap = Join-Path $runnerRoot 'bootstrap.js'
$installStamp = Join-Path $runnerRoot '.dependency-stamp'
$electronExe = Join-Path $runnerRoot 'node_modules\electron\dist\electron.exe'

# Starts at the same moment share this folder, and Windows refuses a write to a
# file another process has open. They get it ready one at a time, and write only
# what differs, since AgentTerm may be reading it already. The one that installs
# keeps the others waiting, and they find it done.
$turn = New-Object System.Threading.Mutex($false, "Local\AgentTermWslDev-$runnerKey-$dependencyKey")
if (-not (Wait-Turn $turn 3000)) {
  Write-Host 'Another start is preparing AgentTerm. Waiting for it...'
  [void](Wait-Turn $turn ([System.Threading.Timeout]::Infinite))
}
try {
  New-Item -ItemType Directory -Force -Path $runnerScripts | Out-Null

  # Keep the source dependency graph and version, but make the cache-resident
  # bootstrap the Electron entry point. Its per-process source snapshot has this
  # runner's Windows node_modules as an ancestor, so Linux and Windows native
  # modules never share a directory.
  $manifest.main = 'bootstrap.js'
  Write-Utf8NoBom $runnerPackage ($manifest | ConvertTo-Json -Depth 100)
  Copy-Changed $sourceLock $runnerLock
  Copy-Changed $sourceRuntime (Join-Path $runnerScripts 'runtime-source.js')
  Copy-Changed $sourceBootstrap $runnerBootstrap
  Copy-Changed $sourcePostinstall (Join-Path $runnerScripts 'postinstall.js')
  Copy-Changed $sourcePtyPerms (Join-Path $runnerScripts 'fix-pty-perms.js')

  $wantedStamp = $installIdentity
  $currentStamp = if (Test-Path -LiteralPath $installStamp) {
    Get-Content -Raw -LiteralPath $installStamp
  } else {
    ''
  }

  if ($currentStamp -ne $wantedStamp -or -not (Test-Path -LiteralPath $electronExe)) {
    # Invalidate before mutating node_modules. If npm ci is interrupted, the next
    # launch must retry instead of trusting the stamp from a partial install.
    Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $installStamp

    $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
    $npmPath = if ($npmCommand) { $npmCommand.Source } else { '' }
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    $nodePath = if ($nodeCommand) { $nodeCommand.Source } else { '' }
    if (-not $npmPath) {
      # A WSL session opened before Node was installed can carry an old Windows
      # PATH. The MSI's standard location still makes the first launch work
      # immediately, without asking the contributor to restart WSL.
      $standardNpm = Join-Path $env:ProgramFiles 'nodejs\npm.cmd'
      if (Test-Path -LiteralPath $standardNpm) {
        $npmPath = $standardNpm
      }
    }
    if (-not $nodePath -and $npmPath) {
      $siblingNode = Join-Path (Split-Path -Parent $npmPath) 'node.exe'
      if (Test-Path -LiteralPath $siblingNode) {
        $nodePath = $siblingNode
      }
    }
    if (-not $npmPath -or -not $nodePath) {
      throw 'Windows Node.js/npm is required. Install Windows Node.js, then run this WSL command again.'
    }

    # npm.cmd can be found by its absolute path while package lifecycle scripts
    # still fail to resolve bare `node`. This happens when WSL was opened before
    # the Windows Node MSI was installed, so refresh PATH for this process.
    $nodeDirectory = Split-Path -Parent $nodePath
    $pathEntries = @($env:Path -split ';' | Where-Object { $_ })
    if ($pathEntries -notcontains $nodeDirectory) {
      $env:Path = "$nodeDirectory;$env:Path"
    }

    # Corporate TLS roots normally live in the Windows certificate store. Newer
    # Node LTS releases can combine that store with Node's bundled roots, which
    # lets Electron's postinstall download work without weakening TLS checks.
    $originalNodeOptions = $env:NODE_OPTIONS
    $nodeHelp = (& $nodePath --help 2>$null) -join "`n"
    if ($nodeHelp -match '--use-system-ca' -and $originalNodeOptions -notmatch '(^|\s)--use-system-ca($|\s)') {
      $env:NODE_OPTIONS = @($originalNodeOptions, '--use-system-ca') -join ' '
      $env:NODE_OPTIONS = $env:NODE_OPTIONS.Trim()
    }

    Write-Host "Preparing isolated Windows Electron dependencies in $runnerRoot"
    Push-Location $runnerRoot
    try {
      & $npmPath ci
      if ($LASTEXITCODE -ne 0) { throw "Windows npm ci failed with exit code $LASTEXITCODE" }
    } finally {
      Pop-Location
      $env:NODE_OPTIONS = $originalNodeOptions
    }
    Write-Utf8NoBom $installStamp $wantedStamp
  }
} finally {
  $turn.ReleaseMutex()
  $turn.Dispose()
}

if (-not (Test-Path -LiteralPath $electronExe)) {
  throw "Electron executable was not installed: $electronExe"
}

$env:AGENT_TERM_DEV_SOURCE_WIN = $SourceRoot
$env:AGENT_TERM_WSL_DISTRO = $Distro
# Existing file-URL paths use this standard name when choosing the UNC share.
$env:WSL_DISTRO_NAME = $Distro

Push-Location $runnerRoot
try {
  & $electronExe $runnerRoot
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
