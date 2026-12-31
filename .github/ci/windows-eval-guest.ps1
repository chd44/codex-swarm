# Run only from the mounted test DVD on the disposable Windows guest.
# Windows PowerShell 5.1 provisions the guest; the bundled pwsh runs the tests.
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ine 'SwarmSetup' -or $env:COMPUTERNAME -ine 'SWARMTEST') { exit 1 }
$target = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'target.txt'))
if ($target -notin @('10','11')) { throw 'Unexpected Windows target' }
$mode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'mode.txt'))
if ($mode -cnotin @('full','diagnostic','311','314') -or ($mode -cin @('311','314') -and $target -ne '11')) { throw 'Unknown suite' }
$expected = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'guest.id'))
if ($expected -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid media identifier' }
if ($target -eq '11') {
    # Do not read a mounted Windows volume from outside the guest. The first
    # bytes on the private serial link pair this boot with its read-only DVD.
    $port = [IO.Ports.SerialPort]::new('COM1', 115200)
    $port.WriteTimeout = 15000
    $port.Open()
    $stream = $port.BaseStream
    $header = [Text.Encoding]::ASCII.GetBytes($expected + 'SWARM-RESULT-SERIAL-1' + [char]10)
    $stream.Write($header, 0, $header.Length)
} else {
    $discRoot = [IO.DriveInfo]::GetDrives() | Where-Object {
        $_.IsReady -and $_.VolumeLabel -eq 'SWARMLOG' -and $_.DriveType -eq 'Fixed'
    } | Select-Object -First 1
    if (-not $discRoot) { throw 'Dedicated result disk missing' }
    $file = Join-Path $discRoot.RootDirectory.FullName 'RESULT.BIN'
    if ((Get-Item -LiteralPath $file).Length -ne 65536) { throw 'Invalid result disk' }
    $stream = [IO.FileStream]::new($file, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read, 4096, [IO.FileOptions]::WriteThrough)
    # Pair the single-use result volume to the actual boot media. The WMI
    # product string may be replaced by the virtual firmware on hosted machines.
    $pair = [byte[]]::new(32)
    if ($stream.Read($pair,0,32) -ne 32 -or
        [Text.Encoding]::ASCII.GetString($pair) -cne $expected) { throw 'Unpaired test media' }
    $magic = [byte[]]::new(20)
    if ($stream.Read($magic,0,20) -ne 20 -or [Text.Encoding]::ASCII.GetString($magic).Trim() -cne 'SWARM-RESULT-DISK-1') { throw 'Incorrect result marker' }
}
function Write-GuestResult([string]$Message) {
    $data = [Text.Encoding]::ASCII.GetBytes($Message + [char]10)
    if ($target -eq '11') {
        $stream.Write($data, 0, $data.Length)
        $stream.Flush()
    } else {
        if ($stream.Position + $data.Length -gt 65536) { throw 'Result limit exceeded' }
        $stream.Write($data, 0, $data.Length)
        $stream.Flush($true)
    }
}
Write-GuestResult "Win$target PowerShell bootstrap"

function Invoke-ProfileProcess($StartInfo, [string]$Executable, [string]$Arguments) {
    $StartInfo.FileName = $Executable
    $StartInfo.Arguments = $Arguments
    $child = [Diagnostics.Process]::Start($StartInfo)
    try {
        $child.StandardInput.Close()
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        $child.WaitForExit()
        if ($child.ExitCode -ne 0) {
            foreach ($msg in (($stderr.Result + $stdout.Result) -split '\r?\n' | Select-Object -First 12)) {
                if (-not $msg -or $msg -match 'password|token|secret|@|credential|[a-z0-9]{32}') { continue }
                $clean = ($msg.Replace($user, 'fixture') -replace '[A-Za-z]:\\\S+', '[path]') -replace '[^\x20-\x7e]', '?'
                Write-GuestResult "Failure $Version startup $($clean.Substring(0,[Math]::Min(220,$clean.Length)))"
            }
        }
        return [pscustomobject]@{ ExitCode = $child.ExitCode }
    } finally {
        $child.Dispose()
    }
}

function Invoke-GuestRound([string]$Version, [string]$Suffix) {
    $stage = 'install'
    $account = $null
    $password = $null
    $roundPassed = $false
    $work = Join-Path $toolRoot "r$Suffix"
    $pythonDirectory = Join-Path $toolRoot "py$Suffix"
    $python = Join-Path $pythonDirectory 'python.exe'
    Write-GuestResult "Python $Version INSTALL"
    try {
        $installer = Join-Path $PSScriptRoot "py$Suffix.exe"
        $installerLog = Join-Path $toolRoot "tmp\py$Suffix.log"
        $installArgs = @(
            '/quiet', '/norestart', '/log', $installerLog,
            'InstallAllUsers=1', "TargetDir=$pythonDirectory",
            'Include_launcher=0', 'Include_pip=0', 'Include_test=0',
            'Include_doc=0', 'Include_tcltk=0', 'Include_dev=0', 'Include_tools=0',
            'AssociateFiles=0', 'Shortcuts=0', 'PrependPath=0', 'AppendPath=0'
        )
        $setup = Start-Process -FilePath $installer -WorkingDirectory $tmp -ArgumentList $installArgs -Wait -PassThru
        if ($setup.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $python -PathType Leaf)) {
            Write-GuestResult "Python $Version installer exit=$($setup.ExitCode)"
            throw 'Python installation failed'
        }

        $stage = 'prepare'
        $user = 'swt' + [guid]::NewGuid().ToString('N').Substring(0, 12)
        $password = ConvertTo-SecureString ('Z!9a' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
        $account = New-LocalUser -Name $user -Password $password -AccountExpires (Get-Date).AddHours(2)
        $users = Get-LocalGroup -SID 'S-1-5-32-545'
        if (-not (Get-LocalGroupMember -Group $users | Where-Object SID -eq $account.SID)) {
            Add-LocalGroupMember -Group $users -Member $account
        }

        New-Item -ItemType Directory -Path $work | Out-Null
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'source.zip') -Destination $work
        foreach ($item in @('windows-tests.ps1','windows-gates.py','codex.exe','history')) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $item) -Destination $work -Recurse
        }
        & $icacls $work /grant ('*' + $account.SID.Value + ':(OI)(CI)M') | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Cannot grant access to the test directory' }

        $stage = 'tests'
        Write-GuestResult "Python $Version TEST"
        $credential = [pscredential]::new("$env:COMPUTERNAME\$user", $password)
        $arguments = @(
            '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
            '-File', "$work\windows-tests.ps1", '-Python', $python,
            '-Node', $node, '-Git', $git, '-ExpectedUser', $user,
            '-Architecture', 'x64', '-Target', $target
        )
        if ($mode -in @('full','311','314','diagnostic')) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'windows-output-359.py') -Destination $work
            if ($mode -eq 'diagnostic') { $arguments += '-Diagnostic' }
            else { $arguments += '-Recheck' }
        }
        Write-GuestResult "Python $Version suite=$mode"
        $log = Join-Path $work 'results.txt'
        if ($target -eq '11') {
            # Let Windows construct the environment for this user's loaded
            # profile. On .NET Framework, accessing EnvironmentVariables
            # would instead materialize a copy of the provisioning user's block.
            $start = [Diagnostics.ProcessStartInfo]::new()
            $start.UseShellExecute = $false
            $start.LoadUserProfile = $true
            $start.UserName = $user
            $start.Domain = $env:COMPUTERNAME
            $start.Password = $password
            $start.WorkingDirectory = $work
            $start.CreateNoWindow = $true
            $start.RedirectStandardOutput = $true
            $start.RedirectStandardError = $true
            $start.RedirectStandardInput = $true

            # Compare the two launch modes in the same account. Record only
            # whether the system directory, profile and write access are valid.
            $probe = Join-Path $work 'profile-test.py'
            @'
from pathlib import Path
import os, sys
root = os.environ.get('SystemRoot', '')
profile = os.environ.get('USERPROFILE', '')
flags = [root.lower()==r'c:\windows', bool(profile) and Path(profile).name.lower()==sys.argv[1], os.access('.',os.W_OK)]
Path(sys.argv[2]).write_text(' '.join(str(int(flag)) for flag in flags), encoding='ascii')
'@ | Set-Content -LiteralPath $probe -Encoding Ascii
            $stage = 'profile'
            if ($Suffix -eq '311') {
                try {
                    $machine = Start-Process -FilePath $python -WorkingDirectory $work -Credential $credential `
                        -ArgumentList @('-IB', $probe, $user, 'machine.txt') -LoadUserProfile -UseNewEnvironment -PassThru -Wait
                    $flags = Get-Content -LiteralPath "$work\machine.txt" -ErrorAction SilentlyContinue
                    if ($flags -notmatch '^[01] [01] [01]$') { $flags = 'unavailable' }
                    Write-GuestResult "Python $Version machine-only exit=$($machine.ExitCode) systemRoot/profile/write=$flags"
                } catch { Write-GuestResult "Python $Version machine-only unavailable" }
            }
            $check = Invoke-ProfileProcess $start $python "-IB $probe $user profile.txt"
            $flags = Get-Content -LiteralPath "$work\profile.txt" -ErrorAction SilentlyContinue
            if ($flags -notmatch '^[01] [01] [01]$') { $flags = 'unavailable' }
            Write-GuestResult "Python $Version loaded-profile exit=$($check.ExitCode) systemRoot/profile/write=$flags"
            if ($check.ExitCode -ne 0 -or $flags -ne '1 1 1') { throw 'Missing user environment' }

            $stage = 'tests'
            $process = Invoke-ProfileProcess $start $pwsh ($arguments -join ' ')
        } else {
            $process = Start-Process -FilePath $pwsh -WorkingDirectory $work -Credential $credential `
                -LoadUserProfile -UseNewEnvironment -ArgumentList $arguments -PassThru -Wait
        }
        if (-not (Test-Path -LiteralPath $log -PathType Leaf)) {
            Write-GuestResult "Python $Version tests exit=$($process.ExitCode) log=missing"
            throw 'Test log missing'
        }
        $lines = @(Get-Content -LiteralPath $log -Encoding UTF8)
        # The guest only has synthetic data. Avoid exposing account names and paths.
        $failureContext = 0
        foreach ($line in $lines) {
            if ($line -cmatch '^not ok ') { $failureContext = 24 }
            if ($failureContext -gt 0) {
                $failureContext--
                if ($line -notmatch '(?i)secret|credential|token|password|private.key|@') {
                    $detail = ($line.Replace($user, 'fixture') -replace '[A-Za-z]:\\\S+', '[path]') -replace '[^\x20-\x7e]', '?'
                    Write-GuestResult "Failure $Version TAP $($detail.Substring(0,[Math]::Min(240,$detail.Length)))"
                }
            }
            if ($line -cmatch '^(Windows standard account, |Runtime |PASS |OUTPUT_DIAGNOSTIC |FAIL |Checking |ok .*v358 V357-2|ok .*V359 distinct|[a-z]+ returned |Desktop |.{0,6}assert |.+Error: |# (tests|pass|fail|skipped) |Windows AppContainer |OK$|Ran \d+ tests|not ok |[A-Za-z]+Error: |[A-Za-z]+Exception: |\{"platform"|READ-ONLY)') {
                $clean = ($line.Replace($user, 'fixture') -replace '[A-Za-z]:\\\S+', '[path]') -replace '[^\x20-\x7e]', '?'
                Write-GuestResult "Python $Version $($clean.Substring(0,[Math]::Min(330,$clean.Length)))"
            }
        }
        if ($process.ExitCode -ne 0) {
            foreach ($line in ($lines | Select-Object -Last 40)) {
                $clean = ($line.Replace($user, 'fixture') -replace '[A-Za-z]:\\\S+', '[path]') -replace '[^\x20-\x7e]', '?'
                if ($clean -and $clean -notmatch '(?i)secret|credential|token|password|private.key') {
                    Write-GuestResult "Failure $Version $($clean.Substring(0,[Math]::Min(330,$clean.Length)))"
                }
            }
        }
        $allChecksStarted = $true
        $required = @('unpack', 'fixture Git repository', 'index', 'Python identity', 'Node identity', 'frozen')
        if ($mode -eq 'diagnostic') {
            $required += @('measurements','guard','write')
        } else {
            $required += @('probe','package','native','console','permissions','upgrades')
        }
        if ($mode -in @('full','311','314')) { $required += @('snapshot','measurements') }
        foreach ($check in $required) {
            if ($lines -cnotcontains "Checking $check") { $allChecksStarted = $false }
        }
        $expectedRuntime = '^Runtime Python win-amd64 ' + [regex]::Escape($Version) + '\.[0-9]+\b.* build ' + $os.BuildNumber + ' type 1$'
        $pythonConfirmed = [bool]($lines -cmatch $expectedRuntime)
        foreach ($check in @('probe', 'package', 'native')) {
            if ($lines -cmatch ('^' + $check + ' returned -?[0-9]+$')) {
                Write-GuestResult "Python $Version failed $check"
            }
        }
        Write-GuestResult "Python $Version tests exit=$($process.ExitCode) runtime=$pythonConfirmed"
        if ($process.ExitCode -ne 0 -or -not $pythonConfirmed -or -not $allChecksStarted -or
            $lines -cnotcontains "Windows standard account, target=$target runtime=x64 administrator=false" -or
            $lines -cnotcontains 'PASS standard Windows account') {
            throw 'Test evidence incomplete or failing'
        }
        $markers = @('Runtime Windows native=x64 process=x64',
                                'PASS host loopback before Node startup',
                                'PASS Windows guard runtime win-amd64 -> win-amd64',
                                'PASS installed CPython binaries unchanged',
                                'Windows AppContainer native acceptance passed',
                                'PASS rejected ordinary AppContainer before resume',
                                'PASS write plan, fixed script, counterexample, independent approval, stale rejection, confirmed apply')
        if ($mode -eq 'diagnostic') {
            $markers += 'PASS 12 output limit checks'
        } else {
            $markers += @('PASS Windows permissions.py 11 denials',
                          'PASS Windows native permissions and source integrity',
                          'PASS seven previous desktop upgrades with real CLI')
        }
        if ($mode -in @('full','311','314')) {
            $markers += 'PASS 12 output limit checks'
            if (-not ($lines -cmatch '^ok .*v358 V357-2 snapshot iteration')) { throw 'Missing V357-2 success' }
        }
        foreach ($marker in $markers) {
            if ($lines -cnotcontains $marker) { throw 'Missing acceptance marker' }
        }
        $roundPassed = $true
    } catch {
        $nativeError = $_.Exception.GetBaseException().NativeErrorCode
        if ($nativeError) { Write-GuestResult "Python $Version nativeError=$nativeError" }
        Write-GuestResult "Python $Version error=$stage line=$($_.InvocationInfo.ScriptLineNumber) type=$($_.Exception.GetType().Name)"
    } finally {
        if ($account) {
            try {
                # Remaining guest files and profiles belong to the single-use VM disk.
                Remove-LocalUser -SID $account.SID
            } catch {
                $roundPassed = $false
                Write-GuestResult "Python $Version error=account-cleanup"
            }
        }
        if ($password) { $password.Dispose() }
    }
    if ($roundPassed) {
        Write-GuestResult "Python $Version PASS"
    } else {
        Write-GuestResult "Python $Version FAIL"
    }
    return $roundPassed
}

try {
    $root = $PSScriptRoot.TrimEnd('\')
    if ($root -notmatch '^[A-Z]:$') { throw 'Run from the test DVD root' }
    $disc = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID = '$root'"
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    Write-GuestResult "Guest identity dvd=$($disc.DriveType -eq 5) label=$($disc.VolumeName -eq 'SWARMTEST') paired=True user=$($identity.Name -ieq ($env:COMPUTERNAME+'\SwarmSetup')) admin=$($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
    if ($disc.DriveType -ne 5 -or $disc.VolumeName -cne 'SWARMTEST' -or
        $identity.Name -ine "$env:COMPUTERNAME\SwarmSetup" -or
        -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Disposable guest markers are missing'
    }
} catch {
    Write-GuestResult "Guest identity failed at $($_.InvocationInfo.ScriptLineNumber)"
    Write-GuestResult "SWARM_WIN${target}_FAIL"
    $stream.Dispose()
    exit 1
}

$passed = $false
$stage = 'serial'
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    Write-GuestResult "Win$target guest START"

    $stage = 'guest-identity'
    $os = Get-CimInstance Win32_OperatingSystem
    $processors = @(Get-CimInstance Win32_Processor)
    $version = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    Write-GuestResult "Win$target $($os.Caption) $($version.DisplayVersion) build=$($os.BuildNumber).$($version.UBR) productType=$($os.ProductType) architecture=$env:PROCESSOR_ARCHITECTURE CPU=$($processors[0].Architecture)"
    if ($os.ProductType -ne 1 -or $os.SystemDrive -ine 'C:' -or
        $os.Caption -notmatch "\bWindows $target Enterprise\b" -or
        ($target -eq '10' -and $os.BuildNumber -cne '19045') -or
        ($target -eq '11' -and [int]$os.BuildNumber -lt 22000) -or
        $processors.Count -eq 0 -or @($processors | Where-Object Architecture -ne 9).Count -ne 0 -or
        $env:PROCESSOR_ARCHITECTURE -cne 'AMD64' -or -not [Environment]::Is64BitProcess) {
        throw 'Expected the selected Windows Enterprise x64 client'
    }
    if ($target -eq '11') {
        $stage = 'hardware'
        $secure = Confirm-SecureBootUEFI
        $tpm = Get-CimInstance -Namespace root\cimv2\security\microsofttpm -ClassName Win32_Tpm
        $spec = ($tpm.SpecVersion -split ',')[0].Trim()
        $disk = Get-Partition -DriveLetter C | Get-Disk
        $memory = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
        $cores = ($processors | Measure-Object -Property NumberOfCores -Sum).Sum
        Write-GuestResult "Win11 SecureBoot=$secure TPM=$spec disk=$($disk.PartitionStyle) sizeGiB=$($disk.Size / 1GB) cores=$cores memoryMiB=$([int]($memory / 1MB))"
        if (-not $secure -or $spec -ne '2.0' -or $disk.PartitionStyle -ne 'GPT' -or
            $disk.Size -lt 64GB -or $cores -lt 2 -or $memory -lt 4GB) { throw 'Unexpected VM hardware' }
    }

    $stage = 'evaluation'
    $edition = $version.EditionID
    Write-GuestResult "Windows evaluation edition=$edition"
    if ($edition -notmatch '^Enterprise(N)?Eval$') { throw 'Only the installed enterprise evaluation is eligible' }
    function Read-Evaluation {
        $rows = @(Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID = '55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" |
            Where-Object { -not $_.LicenseIsAddon -and $_.Name -match 'Enterprise.*Eval' })
        if ($rows.Count -eq 0) { return $null }
        if ($rows.Count -ne 1) { throw 'Ambiguous Microsoft evaluation edition' }
        return $rows[0]
    }
    $license = Read-Evaluation
    Write-GuestResult "Windows evaluation initial status=$($license.LicenseStatus)"
    if ($license.LicenseStatus -ne 1) {
        $stage = 'activation'
        Write-GuestResult 'SWARM_REQUEST_ACTIVATION'
        try {
            for ($i=0; $i -lt 25; $i++) {
                Start-Sleep -Seconds 2
                if (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue) { break }
            }
            Write-GuestResult "Network route available=$([bool](Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue))"
            Start-Sleep -Seconds 8
            $license = Read-Evaluation
            if ($license.LicenseStatus -ne 1) {
                # Only Windows' built-in activation using the installed evaluation.
                $out = & "$env:WINDIR\System32\cscript.exe" //Nologo "$env:WINDIR\System32\slmgr.vbs" /ato 2>&1
                if (($out -join ' ') -match '0x[0-9a-fA-F]{8}') {
                    Write-GuestResult "Activation response $($Matches[0])"
                }
                Start-Sleep -Seconds 6
                if (($out -join ' ') -match '0x80072[0-9a-fA-F]{3}' -and (Read-Evaluation).LicenseStatus -ne 1) {
                    Start-Sleep -Seconds 12
                    $retry = & "$env:WINDIR\System32\cscript.exe" //Nologo "$env:WINDIR\System32\slmgr.vbs" /ato 2>&1
                    if (($retry -join ' ') -match '0x[0-9a-fA-F]{8}') { Write-GuestResult "Activation retry $($Matches[0])" }
                    Start-Sleep -Seconds 5
                }
            }
        } finally {
            Write-GuestResult 'SWARM_DISCONNECT'
        }
    } else {
        Write-GuestResult 'SWARM_DISCONNECT'
    }
    $stage = 'disconnect'
    Start-Sleep -Seconds 5
    Get-NetAdapter | Where-Object Status -ne 'Disabled' | Disable-NetAdapter -Confirm:$false
    Start-Sleep -Seconds 3
    if (Get-NetAdapter | Where-Object Status -eq 'Up') { throw 'Guest networking still active' }
    if (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue) { throw 'Guest default route is still present' }
    if (Get-NetRoute -DestinationPrefix '::/0' -ErrorAction SilentlyContinue) { throw 'Guest IPv6 route is still present' }
    Write-GuestResult 'Windows network disconnected, no active adapter or default routes'
    $stage = 'license-check'
    $license = Read-Evaluation
    Write-GuestResult "Windows evaluation final status=$($license.LicenseStatus) reason=$('0x{0:X8}' -f $license.LicenseStatusReason)"
    if ($license.LicenseStatus -ne 1) { throw 'No active Windows evaluation license' }
    Write-GuestResult 'PASS Windows evaluation licensed and offline'
    $stage = 'stage-tools'
    $toolRoot = 'C:\SwarmTools'
    if (Test-Path -LiteralPath $toolRoot) { throw 'The test root already exists' }
    foreach ($file in @('source.zip', 'windows-tests.ps1', 'windows-gates.py', 'codex.exe', 'git\cmd\git.exe', 'node\node.exe', 'pwsh\pwsh.exe', 'py311.exe', 'py314.exe')) {
        if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)) {
            throw 'Test media is incomplete'
        }
    }
    $icacls = Join-Path $os.WindowsDirectory 'System32\icacls.exe'
    New-Item -ItemType Directory -Path $toolRoot | Out-Null
    & $icacls $toolRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot protect the staged tools' }
    foreach ($tool in @('git', 'node', 'pwsh')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $tool) -Destination $toolRoot -Recurse
    }
    $tmp = Join-Path $toolRoot 'tmp'
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $env:TEMP = $tmp
    $env:TMP = $tmp
    $git = Join-Path $toolRoot 'git\cmd\git.exe'
    $node = Join-Path $toolRoot 'node\node.exe'
    $pwsh = Join-Path $toolRoot 'pwsh\pwsh.exe'

    $stage = 'runtime-integrity'
    $nodeHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $node).Hash
    if ($nodeHash -ine [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'node.sha256')).Trim()) {
        throw 'Staged Node binary does not match the archive'
    }
    Write-GuestResult 'PASS Windows Node binary matches distribution'
    $stage = 'run-rounds'
    if ($mode -eq '311') {
        $passed = Invoke-GuestRound '3.11' '311'
    } elseif ($mode -eq '314') {
        $passed = Invoke-GuestRound '3.14' '314'
    } else {
        $passed311 = Invoke-GuestRound '3.11' '311'
        $passed314 = Invoke-GuestRound '3.14' '314'
        $passed = $passed311 -and $passed314
    }
} catch {
    Write-GuestResult "Win$target guest error=$stage line=$($_.InvocationInfo.ScriptLineNumber) type=$($_.Exception.GetType().Name)"
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
    try {
        if ($passed) { Write-GuestResult "SWARM_WIN${target}_PASS" }
        else { Write-GuestResult "SWARM_WIN${target}_FAIL" }
    } finally {
        $stream.Dispose()
    }
}
if ($passed) { exit 0 }
exit 1
