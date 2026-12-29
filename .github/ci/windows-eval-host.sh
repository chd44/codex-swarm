#!/usr/bin/env bash
# A single-use Windows Enterprise evaluation for this project's test branch.
# No guest networking except during normal activation. No host shares or credentials.
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$RUNNER_ENVIRONMENT" == github-hosted &&
   "$RUNNER_OS" == Linux && "$GITHUB_REPOSITORY" == chd44/codex-swarm &&
   "$GITHUB_REF" == refs/heads/ci/native-350-20261229 && "$GITHUB_EVENT_NAME" == push ]]
[[ "$SWARM_EVAL_WINDOWS" == 10 || "$SWARM_EVAL_WINDOWS" == 11 ]]
test "$(uname -m)" = x86_64
test -c /dev/kvm
umask 077
repo=$(pwd)
temp=$(mktemp -d "$RUNNER_TEMP/swarm-win$SWARM_EVAL_WINDOWS.XXXXXXXX")
cleanup() {
    rm -rf -- "$temp"
    test ! -e "$temp"
    echo 'Guest temporary media and disk removed'
}
trap cleanup EXIT
mkdir "$temp/seed"
git archive --format=zip -o "$temp/seed/source.zip" HEAD
git rev-parse HEAD
cp .github/ci/{windows-eval-guest,windows-tests}.ps1 "$temp/seed/"
cd "$temp"
download() {
    echo "Guest acquiring $1"
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 480 --output "$1" "$2"
    echo "$3  $1" | sha256sum -c -
}
printf '%s' "$SWARM_EVAL_WINDOWS" >seed/target.txt
if [[ "$SWARM_EVAL_WINDOWS" == 11 ]]; then
    # Microsoft en-US Enterprise Evaluation 26H2, use only the published ISO hash.
    # https://support.microsoft.com/en-us/servicing/os/windows/docs/2026/09/verify-the-authenticity-of-a-windows-11-enterprise-evaluation-iso-file
    download windows.iso 'https://software-static.download.prss.microsoft.com/dbazure/26300.9457.260913-1737.26h2_ge_release_svc_refresh_CLIENTENTERPRISEEVAL_OEMRET_x64FRE_en-us.iso' bc3f24086ebadc94489066b5ad78089e2cf5c3491e90e790bb81a2b199c10e38
    # Retain the packaged Microsoft PK, KEK and revocations. Add the official
    # Windows UEFI CA to this private copy if the firmware predates the rollover.
    firmware=/usr/share/OVMF/OVMF_VARS_4M.ms.fd
    virt-fw-vars -i "$firmware" -p >certs.txt
    if grep -Fq 'Windows UEFI CA 2023' certs.txt; then
        cp "$firmware" vars.fd
    else
        download windows.der 'https://www.microsoft.com/pkiops/certs/windows%20uefi%20ca%202023.crt' 076f1fea90ac29155ebf77c17682f75f1fdd1be196da302dc8461e350a9ae330
        openssl x509 -inform DER -in windows.der -out windows.pem
        virt-fw-vars -i "$firmware" --add-db 77fa9abd-0359-4d32-bd60-28f4e78f784b windows.pem --sb -o vars.fd
    fi
    qemu-img create -q -f qcow2 system.qcow2 80G
else
    download windows.iso 'https://software-static.download.prss.microsoft.com/dbazure/988969d5-f34g-4e03-ac9d-1f9786c66750/19045.2006.220908-0225.22h2_release_svc_refresh_CLIENTENTERPRISEEVAL_OEMRET_x64FRE_en-us.iso' ef7312733a9f5d7d51cfa04ac497671995674ca5e1058d5164d6028f0938d668
    qemu-img create -q -f qcow2 system.qcow2 48G
fi
download seed/py311.exe https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe 5ee42c4eee1e6b4464bb23722f90b45303f79442df63083f05322f1785f5fdde
download seed/py314.exe https://www.python.org/ftp/python/3.14.11/python-3.14.11-amd64.exe 6151191bc5710e215e92edd214056313415330105e563c8028b78054539dabae
download node.zip https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip 4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366
download git.zip https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28
download pwsh.zip https://github.com/PowerShell/PowerShell/releases/download/v7.7.1/PowerShell-7.7.1-win-x64.zip 8f4c3878c8da9a5a599c23294fd585ab3c4269a4ec140cf18b7904cdca132a48
unzip -qj node.zip '*/node.exe' -d seed/node
sha256sum seed/node/node.exe | cut -d' ' -f1 > seed/node.sha256
unzip -q git.zip -d seed/git
unzip -q pwsh.zip -d seed/pwsh
test -f seed/git/cmd/git.exe && test -f seed/pwsh/pwsh.exe && test -f seed/node/node.exe || exit 1
python3 - "$repo/.github/ci" "$SWARM_EVAL_WINDOWS" <<'PY'
import secrets, sys
from pathlib import Path
Path('seed/guest.id').write_text(secrets.token_hex(16), encoding='ascii')
ci, target = Path(sys.argv[1]), sys.argv[2]
s = (ci/'windows-eval-answer.xml.in').read_text()
s = s.replace('__PARTITIONS__', (ci/f'win{target}-partitions.xml.in').read_text().rstrip())
s = s.replace('__OS_PARTITION__', {'10':'1', '11':'3'}[target])
assert s.count('__TEMPORARY__') == 2
Path('seed/Autounattend.xml').write_text(s.replace('__TEMPORARY__', 'Z9!a' + secrets.token_hex(20)))
PY
# Preallocated output file on a private drive. No guest filesystem is mounted on the host.
truncate -s 64M status.raw
echo 'start=2048, type=6' | sfdisk --quiet status.raw
mkfs.fat -F 16 -h 2048 -n SWARMLOG --offset=2048 status.raw
cp seed/guest.id result.bin
printf 'SWARM-RESULT-DISK-1\n' >>result.bin
truncate -s 65536 result.bin
mcopy -i status.raw@@1048576 result.bin ::RESULT.BIN
cat > seed/swarm.cmd <<'CMD'
@echo off
echo SWARM_BOOT_CMD>COM1
if /i not "%USERNAME%"=="SwarmSetup" exit /b 1
if /i not "%COMPUTERNAME%"=="SWARMTEST" exit /b 1
for %%L in (D E F G H) do if exist %%L:\windows-eval-guest.ps1 set "disc=%%L:"
if not defined disc goto failure
C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%disc%\windows-eval-guest.ps1" >C:\swarm-setup.log 2>&1
if not errorlevel 1 exit /b 0
:failure
echo SWARM_BOOT_ERROR>COM1
exit /b 1
CMD
sed -i 's/$/\r/' seed/swarm.cmd
genisoimage -quiet -iso-level 3 -J -joliet-long -R -V SWARMTEST -o tools.iso seed/
df -h .
# Scope the KVM group to this non-root process. Do not change device ACLs
# or group memberships, which may be refreshed by the hosted runner.
test "$(stat -c %G /dev/kvm)" = kvm
test "$(id -u)" != 0
if ! sudo -n /usr/sbin/runuser -u "$(id -un)" -g kvm -G "$(id -gn)" -- \
    env RUNNER_TEMP="$RUNNER_TEMP" RUNNER_ENVIRONMENT="$RUNNER_ENVIRONMENT" \
    /usr/bin/python3 -IB "$repo/.github/ci/windows-eval-vm.py" "$SWARM_EVAL_WINDOWS"
then
    # After QEMU stops, check only our own setup logs in a read-only guest
    # partition image. Do not mount the guest or publish its files.
    # Use the actual partition table, including the EFI and MSR on Windows 11.
    if qemu-img dd -f qcow2 -O raw if=system.qcow2 of=table.img bs=512 count=2048 &&
        truncate -s "$(qemu-img info --output=json system.qcow2 | python3 -c 'import sys,json; print(json.load(sys.stdin)["virtual-size"])')" table.img &&
        offset=$(sfdisk --json table.img 2>/dev/null | python3 -c '
import json, sys
table=json.load(sys.stdin)["partitiontable"]
partition=table["partitions"][2 if sys.argv[1]=="11" else 0]
print(partition["start"]*table["sectorsize"])' "$SWARM_EVAL_WINDOWS") &&
        qemu-img convert -O raw --image-opts "driver=raw,offset=$offset,file.driver=qcow2,file.file.driver=file,file.file.filename=system.qcow2" partition.img; then
        python3 - <<'PY'
import re,subprocess
for path in ('/swarm.cmd', '/swarm-setup.log', '/Windows/Panther/UnattendGC/setupact.log',
             '/Windows/Panther/UnattendGC/setuperr.log', '/Windows/Panther/setuperr.log'):
    item = subprocess.run(['ntfscat', 'partition.img', path], capture_output=True, timeout=20)
    print('Guest diagnostic', path, 'bytes', len(item.stdout), 'status', item.returncode)
    if path == '/swarm.cmd':
        continue
    data = item.stdout.decode('utf-16' if item.stdout.startswith(b'\xff\xfe') else 'utf-8', 'ignore')
    lines = [line for line in data.splitlines() if re.search(
        r'error|fail|firstlogon|swarm\.cmd|logoncommand|not recognized|cannot|unattend|incorrect|invalid|permission|missing|denied',line,re.I)
        and not re.search(r'password|account|username|passphrase|@|[a-f0-9]{20}|productkey|secret',line,re.I)]
    for line in lines[-12:]:
        print('Guest setup',line[:220])
PY
    fi
    exit 1
fi
