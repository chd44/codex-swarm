"""Verify Node without relying on shell quoting or terminal redirection."""
from pathlib import Path
import subprocess
import sys

node = Path(sys.argv[1])
assert node.is_absolute() and node.is_file(), node
print("Runtime Node executable bytes", node.stat().st_size, flush=True)
result = subprocess.run(
    [node, "-p", "process.version+' '+process.arch"], stdin=subprocess.DEVNULL,
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=False,
)
print("Runtime Node", result.stdout.decode("utf-8", "replace").strip(), "exit",
      hex(result.returncode & 0xffffffff), flush=True)
if result.stderr:
    print("Runtime Node stderr", result.stderr[:350].decode("utf-8", "replace"), flush=True)
assert not result.returncode and result.stdout.strip().startswith(b"v22.")
assert result.stdout.split()[-1].decode("ascii") == sys.argv[2]
