#!/usr/bin/env bash
# A single-use Windows 10 Enterprise evaluation for this project's test branch.
# The guest has no network, host drive shares, repository credentials or agents.
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$RUNNER_ENVIRONMENT" == github-hosted &&
   "$RUNNER_OS" == Linux && "$GITHUB_REPOSITORY" == chd44/codex-swarm &&
   "$GITHUB_REF" == refs/heads/ci/native-350-20261229 && "$GITHUB_EVENT_NAME" == push ]]
test -c /dev/kvm
umask 077
repo=$(pwd)
temp=$(mktemp -d "$RUNNER_TEMP/swarm-win10.XXXXXXXX")
cleanup() {
    if [[ -f "$temp/kvm.acl" ]]; then
        sudo -n setfacl --restore="$temp/kvm.acl" || echo 'Could not restore temporary KVM device ACL' >&2
    fi
    rm -rf -- "$temp"
    test ! -e "$temp"
    echo 'Guest temporary media and disk removed'
}
trap cleanup EXIT
# Grant this runner access to its own ephemeral KVM device for the job.
if ! [[ -r /dev/kvm && -w /dev/kvm ]]; then
    getfacl --absolute-names /dev/kvm > "$temp/kvm.acl"
    sudo -n setfacl -m "u:$(id -u):rw" /dev/kvm
fi
python3 -c 'import fcntl,os; f=os.open("/dev/kvm",os.O_RDWR); os.close(fcntl.ioctl(f,0xae01)); print("KVM ready as non-admin")'
mkdir "$temp/seed"
git archive --format=zip -o "$temp/seed/source.zip" HEAD
git rev-parse HEAD
cp .github/ci/{win10-guest,windows-tests}.ps1 "$temp/seed/"
cd "$temp"
download() {
    echo "Guest acquiring $1"
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 480 --output "$1" "$2"
    echo "$3  $1" | sha256sum -c -
}
download windows.iso 'https://software-download.microsoft.com/download/db/444969d5-f34g-4e03-ac9d-1f9786c69161/19044.1288.211006-0501.21h2_release_svc_refresh_CLIENT_LTSC_EVAL_x64FRE_en-us.iso' e4ab2e3535be5748252a8d5d57539a6e59be8d6726345ee10e7afd2cb89fefb5
download seed/py311.exe https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe 5ee42c4eee1e6b4464bb23722f90b45303f79442df63083f05322f1785f5fdde
download seed/py314.exe https://www.python.org/ftp/python/3.14.11/python-3.14.11-amd64.exe 6151191bc5710e215e92edd214056313415330105e563c8028b78054539dabae
download node.zip https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip 4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3
download git.zip https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28
download pwsh.zip https://github.com/PowerShell/PowerShell/releases/download/v7.7.1/PowerShell-7.7.1-win-x64.zip 8f4c3878c8da9a5a599c23294fd585ab3c4269a4ec140cf18b7904cdca132a48
unzip -qj node.zip '*/node.exe' -d seed/node
unzip -q git.zip -d seed/git
unzip -q pwsh.zip -d seed/pwsh
test -f seed/git/cmd/git.exe && test -f seed/pwsh/pwsh.exe && test -f seed/node/node.exe || exit 1
python3 - "$repo/.github/ci/win10-answer.xml.in" <<'PY'
import secrets, sys
from pathlib import Path
s = Path(sys.argv[1]).read_text()
assert s.count('__TEMPORARY__') == 2
Path('seed/Autounattend.xml').write_text(s.replace('__TEMPORARY__', 'Z9!a' + secrets.token_hex(20)))
PY
genisoimage -quiet -iso-level 3 -J -joliet-long -R -V SWARMTEST -o tools.iso seed/
qemu-img create -q -f qcow2 system.qcow2 48G
python3 -IB "$repo/.github/ci/win10-vm.py"
