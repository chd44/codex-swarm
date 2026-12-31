"""Boot only our transient test disk. Keep the offline guest away from the host."""
from pathlib import Path
from contextlib import contextmanager
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time


def monitor(command, **arguments):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(6)
        client.connect("vm.sock")
        with client.makefile("rb") as stream:
            if "QMP" not in json.loads(stream.readline()):
                raise RuntimeError("Missing QEMU monitor greeting")
            for name, args in (("qmp_capabilities", {}), (command, arguments)):
                client.sendall(json.dumps({"execute": name, "arguments": args}).encode() + b"\r\n")
                while True:
                    response = json.loads(stream.readline())
                    if "error" in response:
                        raise RuntimeError(response["error"]["desc"])
                    if "return" in response:
                        break


def network(enabled):
    monitor("set_link", name="guestnic", up=enabled)
    print("Guest virtual link", "up for activation only" if enabled else "down", flush=True)


def setup_progress():
    # If unattended setup stalls, expose a few installation status words only.
    Path("screen.ppm").unlink(missing_ok=True)
    monitor("screendump", filename="screen.ppm")
    if Path("screen.ppm").is_file():
        read = subprocess.run(["tesseract", "screen.ppm", "stdout"], capture_output=True,
                              timeout=10, text=True, errors="replace")
        # Only report short setup messages on the blank disposable desktop.
        lines = [line.strip() for line in read.stdout.splitlines()
                 if len(line.strip()) > 2 and not re.search(
                     r"password|account|@|secret|key\b|[a-zA-Z0-9]{20}|user(name)?\s*:", line, re.I)]
        print("Guest display", " | ".join(lines)[:620] or "booting", flush=True)
        return bool(re.search(r"Windows License is expired", read.stdout, re.I))
    return False


@contextmanager
def virtual_tpm(target):
    if target == "10":
        yield
        return
    Path("tpm").mkdir(mode=0o700)
    with subprocess.Popen([
        "swtpm", "socket", "--tpm2", "--tpmstate", "dir=tpm", "--ctrl",
        "type=unixio,path=tpm.sock", "--terminate",
    ], stdin=subprocess.DEVNULL) as tpm:
        try:
            for _ in range(100):
                if tpm.poll() is not None:
                    raise RuntimeError("Could not start software TPM")
                if Path("tpm.sock").exists():
                    break
                time.sleep(.1)
            else:
                raise TimeoutError("Software TPM unavailable")
            yield
        finally:
            if tpm.poll() is None:
                tpm.terminate()
                try:
                    tpm.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    tpm.kill()


def machine(target):
    if target == "10":
        return [
            "-machine", "pc,accel=kvm", "-smp", "4", "-m", "6656",
            "-drive", "file=system.qcow2,index=0,if=ide,format=qcow2,cache=writeback",
            "-drive", "file=status.raw,index=1,if=ide,format=raw,cache=writethrough",
            "-drive", "file=windows.iso,index=2,if=ide,media=cdrom,format=raw,readonly=on",
            "-drive", "file=tools.iso,index=3,if=ide,media=cdrom,format=raw,readonly=on",
            "-boot", "order=c,once=d",
        ]
    return [
        "-machine", "q35,accel=kvm,smm=on", "-smp", "4,sockets=1,cores=4,threads=1", "-m", "8192",
        "-global", "driver=cfi.pflash01,property=secure,value=on",
        "-drive", "if=pflash,unit=0,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.ms.fd",
        "-drive", "if=pflash,unit=1,format=raw,file=vars.fd",
        "-chardev", "socket,id=chrtpm,path=tpm.sock", "-tpmdev", "emulator,id=tpm0,chardev=chrtpm",
        "-device", "tpm-crb,tpmdev=tpm0",
        "-drive", "if=none,id=osdisk,file=system.qcow2,format=qcow2,cache=writeback",
        "-device", "ide-hd,drive=osdisk,bus=ide.0,bootindex=1",
        "-drive", "if=none,id=setup,file=windows.iso,media=cdrom,format=raw,readonly=on",
        "-device", "ide-cd,drive=setup,bus=ide.2,bootindex=2",
        "-drive", "if=none,id=tools,file=tools.iso,media=cdrom,format=raw,readonly=on",
        "-device", "ide-cd,drive=tools,bus=ide.3",
    ]


def main(target):
    if (target not in ("10", "11") or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or
            Path.cwd().parent != Path(os.environ["RUNNER_TEMP"]).resolve() or
            not Path.cwd().name.startswith(f"swarm-win{target}.")):
        raise RuntimeError("Disposable runner directory required")
    print("KVM access", os.geteuid(), os.getegid(), oct(os.stat("/dev/kvm").st_mode), flush=True)
    if os.geteuid() == 0:
        raise RuntimeError("Run QEMU as the regular runner with KVM access")
    args = [
        "qemu-system-x86_64", *machine(target), "-cpu", "host",
        "-S", "-netdev", "user,id=private,ipv6=off",
        "-device", "e1000,id=guestnic,netdev=private", "-display", "none", "-vga", "std",
        "-smbios", f"type=1,manufacturer=QEMU,product=SwarmWin{target}Test",
        "-qmp", "unix:vm.sock,server=on,wait=off", "-serial", "file:serial.log",
    ]
    with virtual_tpm(target):
        run_guest(args, target)


def run_guest(args, target):
    started = time.monotonic()
    next_progress = 40
    def stop(*_):
        raise SystemExit("Guest run interrupted")
    signal.signal(signal.SIGTERM, stop)
    print("Guest booting from verified installation media with KVM, network initially disconnected", flush=True)
    vm = subprocess.Popen(args, stdin=subprocess.DEVNULL, env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
    try:
        for _ in range(120):
            if Path("vm.sock").exists() or vm.poll() is not None:
                break
            time.sleep(.1)
        network(False)
        monitor("cont")
        if target == "11":
            # Only the initial DVD boot prompts for a key. On reboot the
            # installed Windows Boot Manager takes priority over the DVD.
            for _ in range(22):
                time.sleep(.6)
                monitor("send-key", keys=[{"type": "qcode", "data": "spc"}])
        if target == "11":
            status = Path("serial.log")
            marker = Path("seed/guest.id").read_bytes() + b"SWARM-RESULT-SERIAL-1\n"
            offset = None
        else:
            status = Path("status.raw")
            marker = b"SWARM-RESULT-DISK-1\n"
            initial = status.read_bytes()
            assert initial.count(marker) == 1
            offset = initial.index(marker) + len(marker)
            del initial
        login_seen = False
        specialize = False
        automatic = False
        pos = 0
        connected = None
        disconnected = False
        verified = False
        started_test = False
        completed_rounds = set()
        mode = Path('seed/mode.txt').read_text(encoding='ascii')
        required = {'Python 3.11 PASS', 'Python 3.14 PASS'}
        if mode in ('311','314') and target == '11':
            required = {'Python 3.' + mode[1:] + ' PASS'}
        elif mode not in ('full', 'diagnostic'):
            raise ValueError('Invalid desktop test selection')
        while vm.poll() is None:
            elapsed = int(time.monotonic() - started)
            if connected is not None and elapsed - connected > 200:
                network(False)
                raise TimeoutError("Official activation exceeded its time window")
            if elapsed > 7200 or (elapsed > 2700 and not pos) or (elapsed > 3100 and not verified):
                raise TimeoutError("Guest setup or test did not finish")
            if not login_seen and Path("serial.log").exists():
                if not specialize and b"SWARM_SPECIALIZE" in Path("serial.log").read_bytes():
                    specialize = True
                    print("Guest specialize command started", flush=True)
                if b"SWARM_BOOT_CMD" in Path("serial.log").read_bytes():
                    print("Guest login command started", flush=True)
                    login_seen = True
                    logged_in_at = elapsed
            if login_seen and not pos and elapsed - logged_in_at > 280:
                reached = b"SWARM_BOOT_POWERSHELL" in Path("serial.log").read_bytes()
                raise TimeoutError(f"No guest result channel after login (PowerShell boot={reached})")
            if offset is None and status.exists():
                serial = status.read_bytes()
                if marker in serial:
                    offset = serial.index(marker) + len(marker)
                    print("Guest result serial paired", flush=True)
            if offset is not None:
                with status.open("rb") as stream:
                    stream.seek(offset + pos)
                    if pos >= 65536 - 52:
                        raise RuntimeError("Result length exceeded")
                    lines = stream.read(65536 - 52 - pos).split(b"\0", 1)[0]
                for raw in lines.splitlines(keepends=True):
                    if not raw.endswith(b"\n"):
                        break
                    pos += len(raw)
                    line = raw.decode("ascii", "replace").strip()
                    if not line:
                        continue
                    print("Guest", line[:600], flush=True)
                    if line == "SWARM_REQUEST_ACTIVATION":
                        if automatic and connected is not None and not disconnected:
                            automatic = False
                            continue
                        if connected is not None or disconnected or started_test:
                            raise RuntimeError("Unexpected connection request")
                        network(True)
                        connected = elapsed
                    if line == "SWARM_DISCONNECT":
                        network(False)
                        disconnected = True
                        connected = None
                    if line == "PASS Windows evaluation licensed and offline":
                        if not disconnected:
                            raise RuntimeError("Network disconnect not confirmed")
                        verified = True
                    if line.startswith("Python "):
                        if not verified or connected is not None:
                            raise RuntimeError("No proof of activation and disconnection")
                        started_test = True
                        if line in ("Python 3.11 PASS", "Python 3.14 PASS"):
                            completed_rounds.add(line)
                    if line == f"SWARM_WIN{target}_FAIL":
                        raise RuntimeError(f"Windows {target} guest test failed")
                    if line == f"SWARM_WIN{target}_PASS":
                        if not verified or completed_rounds != required or connected is not None:
                            raise RuntimeError("Missing guest evidence")
                        print(f"PASS Windows {target} guest finished all checks", flush=True)
                        return
            if Path("serial.log").exists() and b"SWARM_BOOT_ERROR" in Path("serial.log").read_bytes():
                raise RuntimeError("Guest bootstrap returned an error")
            if elapsed >= next_progress:
                print("Guest elapsed seconds", elapsed, flush=True)
                if not pos and not login_seen:
                    try:
                        expired = setup_progress()
                        if target == "10" and expired and connected is None and not disconnected and not started_test:
                            # Windows can request its own evaluation activation at
                            # first sign-in. Only connect on an explicit license warning.
                            network(True)
                            connected = elapsed
                            automatic = True
                    except (OSError, subprocess.SubprocessError):
                        print("Guest display unavailable", flush=True)
                next_progress = elapsed + 45
            time.sleep(2)
        raise RuntimeError(f"Guest stopped before verification with code {vm.returncode}")
    finally:
        if vm.poll() is None:
            try:
                monitor("quit")
                vm.wait(timeout=10)
            except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
                vm.terminate()
                vm.wait(timeout=10)


if __name__ == "__main__":
    main(sys.argv[1])
