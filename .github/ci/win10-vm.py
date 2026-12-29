"""Boot only our transient test disk. Keep the offline guest away from the host."""
from pathlib import Path
import grp
import os
import pwd
import re
import signal
import socket
import subprocess
import sys
import time


def monitor(command):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(3)
        client.connect("vm.sock")
        client.recv(4096)
        client.sendall((command + "\n").encode("ascii"))
        time.sleep(.2)


def setup_progress():
    # If unattended setup stalls, expose a few installation status words only.
    Path("screen.ppm").unlink(missing_ok=True)
    monitor("screendump screen.ppm")
    if Path("screen.ppm").is_file():
        read = subprocess.run(["tesseract", "screen.ppm", "stdout"], capture_output=True,
                              timeout=10, text=True, errors="replace")
        lines = [line.strip() for line in read.stdout.splitlines() if re.search(
            r"windows|error|unattend|cannot|install|setup|starting|getting|preparing|disk|"
            r"select|region|network|keyboard|ready|restarting|language|copying|boot|0x[0-9a-f]{4,}|[0-9]%",
            line, re.I) and not re.search(r"password|account|@|[a-zA-Z0-9]{24}", line, re.I)]
        print("Guest display", " | ".join(lines)[:380] or "booting", flush=True)


def main():
    if (os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or
            Path.cwd().parent != Path(os.environ["RUNNER_TEMP"]).resolve() or
            not Path.cwd().name.startswith("swarm-win10.")):
        raise RuntimeError("Disposable runner directory required")
    prefix = []
    if not os.access("/dev/kvm", os.R_OK | os.W_OK):
        group = grp.getgrgid(os.stat("/dev/kvm").st_gid).gr_name
        if group != "kvm":
            raise RuntimeError("Unexpected /dev/kvm group")
        prefix = ["sudo", "-n", "-u", pwd.getpwuid(os.getuid()).pw_name, "-g", group, "--"]
    args = prefix + [
        "qemu-system-x86_64", "-machine", "pc,accel=kvm", "-cpu", "host",
        "-smp", "4", "-m", "6656", "-nic", "none", "-display", "none", "-vga", "std",
        "-smbios", "type=1,manufacturer=QEMU,product=SwarmWin10Test",
        "-drive", "file=system.qcow2,index=0,if=ide,format=qcow2,cache=writeback",
        "-drive", "file=windows.iso,index=2,if=ide,media=cdrom,format=raw,readonly=on",
        "-drive", "file=tools.iso,index=3,if=ide,media=cdrom,format=raw,readonly=on",
        "-boot", "order=c,once=d", "-monitor", "unix:vm.sock,server=on,wait=off",
        "-serial", "file:serial.log",
    ]
    started = time.monotonic()
    next_progress = 40
    def stop(*_):
        raise SystemExit("Guest run interrupted")
    signal.signal(signal.SIGTERM, stop)
    print("Guest booting from verified installation media with KVM, no NIC", flush=True)
    vm = subprocess.Popen(args, stdin=subprocess.DEVNULL, env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
    try:
        pos = 0
        while vm.poll() is None:
            elapsed = int(time.monotonic() - started)
            if elapsed > 1800 or (elapsed > 850 and not pos):
                raise TimeoutError("Guest setup or test did not finish")
            if Path("serial.log").exists():
                with open("serial.log", "rb") as stream:
                    stream.seek(pos)
                    for raw in stream:
                        if not raw.endswith(b"\n"):
                            break
                        pos += len(raw)
                        line = raw.decode("ascii", "replace").strip()
                        if not line:
                            continue
                        print("Guest", line[:600], flush=True)
                        if line == "SWARM_WIN10_FAIL":
                            raise RuntimeError("Windows 10 guest test failed")
                        if line == "SWARM_WIN10_PASS":
                            print("PASS Windows 10 guest finished all checks", flush=True)
                            return
            if elapsed >= next_progress:
                print("Guest elapsed seconds", elapsed, flush=True)
                if not pos:
                    try:
                        setup_progress()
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
            except (OSError, subprocess.TimeoutExpired):
                vm.terminate()
                vm.wait(timeout=10)


if __name__ == "__main__":
    main()
