"""Boot only our transient test disk. Keep the offline guest away from the host."""
from pathlib import Path
import json
import os
import re
import signal
import socket
import subprocess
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


def main():
    if (os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or
            Path.cwd().parent != Path(os.environ["RUNNER_TEMP"]).resolve() or
            not Path.cwd().name.startswith("swarm-win10.")):
        raise RuntimeError("Disposable runner directory required")
    print("KVM access", os.geteuid(), os.getegid(), oct(os.stat("/dev/kvm").st_mode), flush=True)
    if os.geteuid() == 0:
        raise RuntimeError("Run QEMU as the regular runner with KVM access")
    args = [
        "qemu-system-x86_64", "-machine", "pc,accel=kvm", "-cpu", "host",
        "-smp", "4", "-m", "6656", "-S", "-netdev", "user,id=private,ipv6=off",
        "-device", "e1000,id=guestnic,netdev=private", "-display", "none", "-vga", "std",
        "-smbios", "type=1,manufacturer=QEMU,product=SwarmWin10Test",
        "-drive", "file=system.qcow2,index=0,if=ide,format=qcow2,cache=writeback",
        "-drive", "file=status.raw,index=1,if=ide,format=raw,cache=writethrough",
        "-drive", "file=windows.iso,index=2,if=ide,media=cdrom,format=raw,readonly=on",
        "-drive", "file=tools.iso,index=3,if=ide,media=cdrom,format=raw,readonly=on",
        "-boot", "order=c,once=d", "-qmp", "unix:vm.sock,server=on,wait=off",
        "-serial", "file:serial.log",
    ]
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
        marker = b"SWARM-RESULT-DISK-1\n"
        assert len(marker) == 20
        with open("status.raw", "rb") as disk:
            initial = disk.read()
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
        while vm.poll() is None:
            elapsed = int(time.monotonic() - started)
            if connected is not None and elapsed - connected > 200:
                network(False)
                raise TimeoutError("Official activation exceeded its time window")
            if elapsed > 1800 or (elapsed > 850 and not pos) or (elapsed > 950 and not verified):
                raise TimeoutError("Guest setup or test did not finish")
            if not login_seen and Path("serial.log").exists():
                if not specialize and b"SWARM_SPECIALIZE" in Path("serial.log").read_bytes():
                    specialize = True
                    print("Guest specialize command started", flush=True)
                if b"SWARM_BOOT_CMD" in Path("serial.log").read_bytes():
                    print("Guest login command started", flush=True)
                    login_seen = True
            with open("status.raw", "rb") as stream:
                stream.seek(offset + pos)
                lines = stream.read(65536 - len(marker) - pos).split(b"\0", 1)[0]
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
                    if line == "SWARM_WIN10_FAIL":
                        raise RuntimeError("Windows 10 guest test failed")
                    if line == "SWARM_WIN10_PASS":
                        if not verified or not started_test or connected is not None:
                            raise RuntimeError("Missing guest evidence")
                        print("PASS Windows 10 guest finished all checks", flush=True)
                        return
            if Path("serial.log").exists() and b"SWARM_BOOT_ERROR" in Path("serial.log").read_bytes():
                raise RuntimeError("Guest bootstrap returned an error")
            if elapsed >= next_progress:
                print("Guest elapsed seconds", elapsed, flush=True)
                if not pos:
                    try:
                        expired = setup_progress()
                        if expired and connected is None and not disconnected and not started_test:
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
    main()
