#!/usr/bin/env python3
"""Link this checkout as a Codex or Google Antigravity skill."""
import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('host', choices=('codex', 'antigravity'))
    parser.add_argument('--skills-dir', type=Path, help='Override the discovery directory')
    args = parser.parse_args()
    source = Path(__file__).resolve().parent / 'skills' / 'codex-swarm'
    defaults = {'codex': '.agents/skills', 'antigravity': '.gemini/config/skills'}
    parent = (args.skills_dir or Path.home() / defaults[args.host]).expanduser()
    target = parent / source.name
    if not (source / 'scripts' / 'swarm.py').is_file():
        parser.exit(1, 'Missing launcher. Extract the complete repository before installing.\n')
    parent.mkdir(parents=True, exist_ok=True)
    if target.is_symlink() and target.resolve() == source:
        print(f'Already installed: {target}')
        return
    try:
        target.symlink_to(source, target_is_directory=True)
    except FileExistsError:
        parser.exit(1, f'{target} already exists. Inspect it before changing the installation.\n')
    print(f'Installed: {target} -> {source}')


if __name__ == '__main__':
    main()
