param(
    [Parameter(Mandatory)] [string]$Python,
    [Parameter(Mandatory)] [string]$Node,
    [Parameter(Mandatory)] [string]$Git,
    [Parameter(Mandatory)] [string]$ExpectedUser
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
    $env:Path = @((Split-Path $Python),(Split-Path $Node),(Split-Path $Git),"$env:SystemRoot\System32",$env:SystemRoot) -join ';'
    $env:GIT_CONFIG_NOSYSTEM = '1'
    $env:GIT_CONFIG_GLOBAL = 'NUL'
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:PYTHONUTF8 = '1'
    New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
    Set-Content -LiteralPath $log -Encoding utf8 -Value 'Windows x64, temporary standard user, administrator = false'
    Set-Location -LiteralPath $PSScriptRoot
    Invoke-TestStep 'unpack' { & $Python -IB -m zipfile -e source.zip repo }
    Set-Location -LiteralPath "$PSScriptRoot\repo"
    Invoke-TestStep 'fixture Git repository' { & $Git init --quiet --template= }
    Invoke-TestStep 'index' { & $Git -c core.autocrlf=false add . }
    Invoke-TestStep 'Python identity' { & $Python -IB -c "import platform,sys; print(platform.machine(),sys.version); assert sys.platform=='win32' and platform.machine().lower() in ('amd64','x86_64')" }
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    $dev = Join-Path $vs 'Common7\Tools\VsDevCmd.bat'
    $build = 'call "' + $dev + '" -no_logo -arch=x64 -host_arch=x64 && cl /nologo /MT /O1 .github\ci\loader-check.c /Fe:..\loader-check.exe /link /MANIFEST:NO'
    Invoke-TestStep 'compile local runtime diagnostic' { & $env:ComSpec /d /c $build }
    $failures = @()
    $checks = [ordered]@{
        probe = { & $Python -IBS .github/ci/loader-check.py --probe }
        trees = { & $Node --test tests/worktrees-portable.test.mjs }
    }
    foreach ($key in $checks.Keys) {
        try { Invoke-TestStep $key $checks[$key] }
        catch { Add-Content -LiteralPath $log -Value $_.Exception.Message; $failures += $key }
    }
    if ($failures.Count) {
        # Independent diagnostics retain the first native error even if setup failed.
        if ($failures -contains 'native') { & $Python -IBS tests/windows-guard.py *>> $log }
        throw ('Unsuccessful checks: ' + ($failures -join ', '))
    }
    Invoke-TestStep 'native write' { & $Python -IB tests/portable-write.py }
    Add-Content -LiteralPath $log -Value 'PASS standard Windows account'
    exit 0
} catch {
    Add-Content -LiteralPath $log -Value ($_ | Out-String)
    exit 1
}
