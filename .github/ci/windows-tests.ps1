param(
    [switch]$Diagnostic,
    [switch]$Recheck,
    [Parameter(Mandatory)] [string]$Python,
    [Parameter(Mandatory)] [string]$Node,
    [Parameter(Mandatory)] [string]$Git,
    [Parameter(Mandatory)] [string]$ExpectedUser,
    [Parameter(Mandatory)] [ValidateSet('arm64','x64')] [string]$Architecture,
    [Parameter(Mandatory)] [ValidateSet('Server','10','11')] [string]$Target,
    [string]$ArmPython
)
$ErrorActionPreference = 'Stop'
$log = Join-Path $PSScriptRoot 'results.txt'
function Invoke-TestStep([string]$label, [scriptblock]$command) {
    Add-Content -LiteralPath $log -Value "Checking $label"
    . $command *>> $log
    if ($LASTEXITCODE -ne 0) { throw "$label returned $LASTEXITCODE" }
}
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $OutputEncoding = [Console]::OutputEncoding
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
        $identity.Name.Split('\')[-1] -ne $ExpectedUser) { throw 'A fresh non-admin account is required' }
    # The launcher inherits the runner's shell environment. Resolve this
    # loaded user's profile by SID, never via the administrator's variables.
    $profileKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\' + $identity.User.Value
    $homePath = (Get-ItemProperty -LiteralPath $profileKey -Name ProfileImagePath).ProfileImagePath
    if (-not $homePath -or (Split-Path -Leaf $homePath) -ne $ExpectedUser) { throw 'Unexpected Windows profile' }
    $env:USERPROFILE = $homePath
    $env:HOME = $homePath
    $env:HOMEDRIVE = Split-Path -Qualifier $homePath
    $env:HOMEPATH = Split-Path -NoQualifier $homePath
    $env:USERNAME = $ExpectedUser
    $env:APPDATA = Join-Path $homePath 'AppData\Roaming'
    $env:LOCALAPPDATA = Join-Path $homePath 'AppData\Local'
    $env:TEMP = Join-Path $env:LOCALAPPDATA 'Temp'
    $env:TMP = $env:TEMP
    # A machine-only profile created by Start-Process can lack SystemRoot.
    # Winsock expands its provider path against this variable, even offline.
    $systemDir = [Environment]::SystemDirectory
    $windowsDir = Split-Path -Parent $systemDir
    if (-not [IO.Path]::IsPathFullyQualified($systemDir) -or
        -not (Test-Path -LiteralPath (Join-Path $systemDir 'mswsock.dll'))) { throw 'Invalid system directory' }
    $hadSystemRoot = $env:SystemRoot -eq $windowsDir
    $env:SystemRoot = $windowsDir
    $env:WINDIR = $windowsDir
    $env:SystemDrive = Split-Path -Qualifier $windowsDir
    $env:ComSpec = Join-Path $systemDir 'cmd.exe'
    $env:PATHEXT = '.COM;.EXE;.BAT;.CMD'
    $env:Path = @((Split-Path $Python),(Split-Path $Node),(Split-Path $Git),"$env:SystemRoot\System32",$env:SystemRoot) -join ';'
    $env:GIT_CONFIG_NOSYSTEM = '1'
    $env:GIT_CONFIG_GLOBAL = 'NUL'
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:PYTHONUTF8 = '1'
    New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
    Set-Content -LiteralPath $log -Encoding utf8 -Value "Windows standard account, target=$Target runtime=$Architecture administrator=false"
    Add-Content -LiteralPath $log -Value "Runtime initial SystemRoot correct=$hadSystemRoot"
    Set-Location -LiteralPath $PSScriptRoot
    Invoke-TestStep 'unpack' { & $Python -IB -m zipfile -e source.zip repo }
    Set-Location -LiteralPath "$PSScriptRoot\repo"
    Invoke-TestStep 'fixture Git repository' { & $Git init --quiet --template= }
    Invoke-TestStep 'index' { & $Git -c core.autocrlf=false add . }
    Invoke-TestStep 'Python identity' { & $Python -IB -c "import sys,sysconfig; w=sys.getwindowsversion(); arch=sysconfig.get_platform(); print('Runtime Python',arch,sys.version,'build',w.build,'type',w.product_type); assert arch=={'x64':'win-amd64','arm64':'win-arm64'}['$Architecture'] and {'Server':w.product_type==3,'10':w.product_type==1 and w.build in (19044,19045),'11':w.product_type==1 and w.build>=22000}['$Target']" }
    $failures = @()
    try {
        Invoke-TestStep 'Node identity' { & $Python -IB .github/ci/node-check.py $Node $Architecture }
    } catch {
        $failures += 'Node identity'
        Add-Content -LiteralPath $log -Value $_.Exception.Message
    }
    # Target denotes the Windows version. An x64 process can run on either
    # native x64 or Arm64 Windows 11. Only the latter needs an Arm64 worker.
    $nativeOS = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
    Add-Content -LiteralPath $log -Value "Runtime Windows native=$nativeOS process=$Architecture"
    if ($nativeOS -eq 'arm64' -and $Target -eq '11' -and $Architecture -eq 'x64') {
        if (-not $ArmPython) { throw 'Missing native ARM64 interpreter for the restricted worker' }
        Invoke-TestStep 'native ARM64 companion' { & $ArmPython -IB -c "import sys,sysconfig; print('Runtime companion',sysconfig.get_platform(),sys.version); assert sysconfig.get_platform()=='win-arm64'" }
        $env:SWARM_ARM64_PYTHON = $Python
        Invoke-TestStep 'reject wrong worker architecture' { & $Python -IB -c "import subprocess,sys; r=subprocess.run([sys.executable,'-IBS','skills/codex-swarm/scripts/windows_guard.py','--probe'],capture_output=True); assert r.returncode and b'expected an ARM64 CPython image' in r.stderr and not r.stdout,r; print('PASS wrong worker architecture rejected')" }
        $env:SWARM_ARM64_PYTHON = $ArmPython
    } elseif ($nativeOS -ne $Architecture -or $ArmPython) {
        throw 'Runtime and native architecture do not match the requested test'
    }
    $targetArgs = @('--require-write')
    if ($Target -ne 'Server') { $targetArgs += @('--windows-client', $Target) }
    $gates = Join-Path $PSScriptRoot 'windows-gates.py'
    Invoke-TestStep 'frozen' { & $Python -IBu $gates identity }
    $checks = [ordered]@{
        probe = { & $Python -IBu $gates probe }
        package = { & $Python -IB tests/package-check.py }
        native = { & $Python -IB tests/check.py @targetArgs }
        console = { & $Python -IBu $gates console }
        permissions = { & $Python -IBu $gates permissions }
        upgrades = { & $Python -IBu $gates upgrades }
    }
    if ($Diagnostic) {
        $checks = [ordered]@{
            probe = { & $Python -IBu $gates probe }
            console = { & $Python -IBu $gates console }
            measurements = { & $Python -IBu "$PSScriptRoot\windows-output-359.py" }
            guard = { & $Python -IBu tests/windows-guard.py }
            write = { & $Python -IBu tests/portable-write.py }
        }
    }
    foreach ($key in $checks.Keys) {
        try { Invoke-TestStep $key $checks[$key] }
        catch { Add-Content -LiteralPath $log -Value $_.Exception.Message; $failures += $key }
    }
    if ($Recheck) {
        # Keep the broad suite's status. Independently run the failed case,
        # measure both streams and finish any tests blocked by fail-fast.
        $env:SWARM_GUARD_PYTHON = $Python
        $env:CASE_OS_TEST = '1'
        try {
            Invoke-TestStep 'snapshot' { & $Node --test --test-reporter=tap '--test-name-pattern=v358 V357-2 snapshot iteration' tests/blind.test.mjs }
        } catch { Add-Content -LiteralPath $log -Value $_.Exception.Message; $failures += 'snapshot' }
        Remove-Item Env:SWARM_GUARD_PYTHON,Env:CASE_OS_TEST
        try {
            Invoke-TestStep 'measurements' { & $Python -IBu "$PSScriptRoot\windows-output-359.py" }
        } catch { Add-Content -LiteralPath $log -Value $_.Exception.Message; $failures += 'measurements' }
        if ($failures -contains 'native') {
            try { Invoke-TestStep 'guard' { & $Python -IBu tests/windows-guard.py } }
            catch { Add-Content -LiteralPath $log -Value $_.Exception.Message; $failures += 'guard' }
            try { Invoke-TestStep 'write' { & $Python -IBu tests/portable-write.py } }
            catch { Add-Content -LiteralPath $log -Value $_.Exception.Message; $failures += 'write' }
        }
    }
    if ($failures.Count) {
        # Independent diagnostics retain the first native error even if setup failed.
        if (($failures -contains 'native') -and -not (Select-String -Path $log -SimpleMatch 'Checking windows-guard.py' -Quiet)) {
            & $Python -IBS skills/codex-swarm/scripts/windows_guard.py --probe *>> $log
        }
        throw ('Unsuccessful checks: ' + ($failures -join ', '))
    }
    Add-Content -LiteralPath $log -Value 'PASS standard Windows account'
    exit 0
} catch {
    Add-Content -LiteralPath $log -Value ($_ | Out-String)
    exit 1
}
