param(
    [switch]$Diagnostic,
    [ValidateSet('arm64','x64')] [string]$Architecture = 'x64',
    [ValidateSet('Server','11')] [string]$Target = 'Server'
)
# This helper only provisions a local account inside the disposable hosted VM.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Use the hosted Windows job only.'
}
$os = Get-CimInstance Win32_OperatingSystem
$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture
Write-Output "OS evidence $($os.Caption) build=$($os.BuildNumber) productType=$($os.ProductType) processor=$cpu"
if ($Target -eq '11') {
    if ($os.ProductType -ne 1 -or $os.Caption -notmatch 'Windows 11' -or [int]$os.BuildNumber -lt 22000 -or $cpu -ne 12) {
        throw 'Expected a Windows 11 Arm64 client'
    }
} elseif ($os.ProductType -ne 3 -or $cpu -ne 9) { throw 'Expected a Windows x64 server' }
$name = 'swt' + [guid]::NewGuid().ToString('N').Substring(0,10)
$dir = Join-Path $env:SystemDrive $name
$python = (Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$git = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
$secret = ConvertTo-SecureString ('Z!9a' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$account = $null
$created = $false
try {
    $account = New-LocalUser -Name $name -Password $secret -AccountExpires (Get-Date).AddHours(2)
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if (-not (Get-LocalGroupMember -Group $users | Where-Object SID -eq $account.SID)) {
        Add-LocalGroupMember -Group $users -Member $account
    }
    New-Item -ItemType Directory -Path $dir | Out-Null
    $created = $true
    & icacls.exe $dir /grant ('*' + $account.SID.Value + ':(OI)(CI)M') | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot grant access to the disposable test directory' }
    if ($Diagnostic) {
        & $python -IB "$PSScriptRoot\stage-359.py" $dir source
        if ($LASTEXITCODE -ne 0) { throw 'Cannot prepare diagnostic environment' }
        foreach ($file in @('windows-tests.ps1','windows-gates.py','windows-output-359.py')) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $dir
        }
    } else {
        & $python -IB "$PSScriptRoot\stage-359.py" $dir $Architecture
    }
    if ($LASTEXITCODE -ne 0) { throw 'Cannot stage the frozen test materials' }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$name", $secret)
    $pwsh = Join-Path $PSHOME 'pwsh.exe'
    $arguments = "-NoLogo -NoProfile -NonInteractive -File $dir\windows-tests.ps1 -Python ""$python"" -Node ""$node"" -Git ""$git"" -ExpectedUser $name -Architecture $Architecture -Target $Target"
    if ($Diagnostic) { $arguments += ' -Diagnostic' }
    else {
        Copy-Item -LiteralPath "$PSScriptRoot\windows-output-359.py" -Destination $dir
        $arguments += ' -Recheck'
    }
    if ($Target -eq '11' -and $Architecture -eq 'x64') {
        $arm = $env:SWARM_ARM64_PYTHON
        if (-not $arm -or -not (Test-Path -LiteralPath $arm -PathType Leaf)) { throw 'ARM64 installation missing' }
        $arguments += " -ArmPython ""$arm"""
    }
    $process = Start-Process -FilePath $pwsh -WorkingDirectory $dir -Credential $credential -LoadUserProfile -UseNewEnvironment -ArgumentList $arguments -PassThru -Wait
    if (Test-Path -LiteralPath "$dir\results.txt") {
        Get-Content -LiteralPath "$dir\results.txt" -Encoding utf8 | ForEach-Object {
            if ($_ -notmatch '(?i)secret|credential|token|password|private.key') {
                ($_.Replace($name, 'fixture') -replace '[A-Za-z]:\\\S+', '[path]') -replace '::', ': :'
            }
        }
    } else {
        throw 'Standard-account test harness did not start'
    }
    if ($process.ExitCode -ne 0) { throw "Standard-account tests returned $($process.ExitCode)" }
} finally {
    if ($account) { Remove-LocalUser -SID $account.SID }
    if ($created) { Remove-Item -LiteralPath $dir -Recurse -Force }
    $secret.Dispose()
}
