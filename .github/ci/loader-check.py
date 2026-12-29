"""Diagnose a failed isolated CPython bootstrap without running project code."""
from pathlib import Path
import runpy
import sys
import subprocess
import time

root = Path(__file__).resolve().parents[2]
guard = runpy.run_path(str(root / 'skills/codex-swarm/scripts/windows_guard.py'))
launch = guard['launch']


def inspect(api, sid, exe, *args):
    diagnostic = exe.with_name('loader-check.exe')
    guard['copy_file'](root.parent/'loader-check.exe', diagnostic, 1024 * 1024)
    for path in (exe, exe.parent/f'python3{sys.version_info.minor}.dll'):
        subprocess.run(['icacls.exe', str(path)], check=True)
    def attempt(label, binary):
        start = time.monotonic()
        result = launch(api, sid, binary, *args)
        print(label, 'status', hex(result[0]), 'seconds', round(time.monotonic()-start, 2),
              result[1].decode('ascii', 'replace')[:900], result[2][:600], flush=True)
        return result
    result = attempt('standard python', exe)
    if result[0] != 0:
        attempt('native loader', diagnostic)
        # Read/execute only on this fresh container's own profile, never the host profile.
        original = guard['worker_profile']
        def profile(api, name, sid, host):
            location, folder = original(api, name, sid, host)
            api.protect(location, host, api.sid_string(sid), inherited=True)
            return location, folder
        launch.__globals__['worker_profile'] = profile
        attempt('read-only container profile', exe)
    return result


assert sys.argv[1:] == ['--probe']
guard['run'].__globals__['launch'] = inspect
guard['main']()
