#!/usr/bin/env python3
"""Install this checkout as a standalone Codex skill."""
import argparse
import os
from pathlib import Path
import subprocess
import sys


def is_directory_link(path):
    if path.is_symlink():
        return True
    if os.name != 'nt' or not os.path.lexists(path):
        return False
    import stat
    return path.lstat().st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT


def link_directory(target, source):
    if os.name == 'nt':
        node = next((Path(folder) / 'node.exe' for folder in os.get_exec_path()
                     if Path(folder).is_absolute() and (Path(folder) / 'node.exe').is_file()), None)
        if node is None:
            raise OSError('Install Node.js and add its absolute directory to PATH before installing the skill.')
        result = subprocess.run([node, '-e', "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
                                 source, target], cwd=node.parent, capture_output=True, encoding="utf-8", timeout=15)
        if result.returncode:
            raise OSError(f'Could not create a directory junction at {target}. Use local NTFS directories.\n'
                          + result.stderr.strip())
    else:
        target.symlink_to(source, target_is_directory=True)


def main():
    if os.name == 'nt':
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('host', choices=('codex',))
    parser.add_argument('--skills-dir', type=Path, help='Override the discovery directory')
    args = parser.parse_args()
    source = Path(__file__).resolve().parent / 'skills' / 'codex-swarm'
    defaults = {'codex': '.agents/skills'}
    parent = (args.skills_dir or Path.home() / defaults[args.host]).expanduser().resolve()
    target = parent / source.name
    if not (source / 'scripts' / 'swarm.py').is_file():
        parser.exit(1, 'Missing launcher. Extract the complete repository before installing.\n')
    parent.mkdir(parents=True, exist_ok=True)
    try:
        if os.path.lexists(target):
            if is_directory_link(target) and target.resolve() == source:
                print(f'Already installed: {target}')
                return
            raise FileExistsError(f'{target} already exists. Inspect it before changing the installation.')
        link_directory(target, source)
        if not is_directory_link(target) or target.resolve(strict=True) != source:
            raise OSError(f'Could not verify the installed skill at {target}.')
    except (OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')
    print(f'Installed: {target} -> {source}')


if __name__ == '__main__':
    main()
