"""Run offline native tests from the extracted desktop ZIP or a checkout."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--require-write', action='store_true', help='require a real native write and review round trip')
    args = parser.parse_args()
    if sys.version_info < (3, 11):
        sys.exit('Use Python 3.11 or newer.')
    node = next((Path(p) / 'node.exe' for p in os.get_exec_path() if Path(p).is_absolute()
                 and (Path(p) / 'node.exe').is_file()), None) if os.name == 'nt' else 'node'
    if not node or subprocess.check_output([node, '-p', 'process.versions.node.split(".")[0]'],
                                           cwd=ROOT, text=True).strip() != '22':
        sys.exit('Use Node.js 22 on PATH.')
    for script in ('host-files.py', 'portable-install.py', 'portable-flow.py'):
        print('Checking', script, flush=True)
        subprocess.run([sys.executable, '-IB', ROOT / 'tests' / script], cwd=ROOT, check=True)
    status = json.loads(subprocess.check_output(
        [sys.executable, '-IB', ROOT/'scripts/swarm.py', '--check-isolation'], cwd=ROOT))
    env = {**os.environ, 'SWARM_GUARD_PYTHON':sys.executable,
           'CASE_OS_TEST':'1' if status['available'] else '0'}
    subprocess.run([node, 'scripts/test.mjs'], cwd=ROOT, check=True, env=env)
    if not status['available']:
        print('READ-ONLY', sys.platform, json.dumps(status, ensure_ascii=True))
        if args.require_write:
            sys.exit('Write acceptance requires a working native isolation backend')
        return
    for script in ('windows-guard.py', 'linux-guard.py', 'portable-write.py'):
        if script == 'linux-guard.py' and sys.platform != 'linux':
            continue
        print('Checking', script, flush=True)
        subprocess.run([sys.executable, '-IB', ROOT/'tests'/script], cwd=ROOT, check=True)
    print('PASS', sys.platform, 'offline collaboration and isolated write checks. Desktop integration is separate.')


if __name__ == '__main__':
    main()
