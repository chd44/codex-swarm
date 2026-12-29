#!/usr/bin/env python3
"""Keep the original checkout CLI while the installable skill owns its runtime."""
from pathlib import Path
from runpy import run_path

if __name__ == '__main__':
    entry = Path(__file__).resolve().parents[1] / 'skills' / 'codex-swarm' / 'scripts' / 'swarm.py'
    run_path(str(entry), run_name='__main__')
