"""Exercise private files, path traversal and process locks without running Swarm."""

import errno
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
SOURCE = Path(__file__).resolve().parents[1] / 'skills' / 'codex-swarm' / 'scripts'
sys.path.insert(0, str(SOURCE))
from host_files import is_link, lock_file, private_bytes, private_mkdir, require_private, secure_file


class HostFilesTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix='host-files-test-')
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.private = self.root / 'nested' / 'private'
        private_mkdir(self.private)
        self.data = self.private / 'test.json'
        self.payload = b'{"text":"A"}\r\n\x00\xff'
        self.data.write_bytes(self.payload)
        secure_file(self.data)

    def cli(self, operation, path, limit=256):
        return subprocess.run(
            [sys.executable, '-IBS', str(SOURCE / 'host_files.py')],
            input=json.dumps(dict(op=operation, path=str(path), limit=limit)).encode(),
            capture_output=True, check=False, timeout=5)

    def test_new_directory_is_private_and_cannot_be_recreated(self):
        require_private(self.private, directory=True)
        require_private(self.private.parent, directory=True)
        with self.assertRaises(FileExistsError):
            private_mkdir(self.private)

    @unittest.skipUnless(os.name == 'nt', 'Windows private directory ACL inheritance')
    def test_windows_new_child_inherits_private_acl(self):
        child = self.private / 'child'
        child.mkdir()
        require_private(child, directory=True)
        inherited = child / 'inherited'
        inherited.write_bytes(self.payload)
        self.assertEqual(private_bytes(inherited, len(self.payload)), self.payload)

    def test_private_read_and_limits(self):
        require_private(self.data)
        self.assertEqual(private_bytes(self.data, len(self.payload)), self.payload)
        with self.assertRaises(ValueError):
            private_bytes(self.data, len(self.payload) - 1)
        with self.assertRaises(ValueError):
            private_bytes(self.data, -1)
        with self.assertRaises(OSError):
            require_private(self.private)
        with self.assertRaises(OSError):
            require_private(self.data, directory=True)

    def test_cli_round_trip_and_failures(self):
        for operation in ('read', 'trusted'):
            result = self.cli(operation, self.data)
            self.assertEqual((result.returncode, result.stdout), (0, self.payload), result.stderr)
        result = self.cli('dir', self.private)
        self.assertEqual((result.returncode, result.stdout), (0, b''), result.stderr)
        for operation, path, limit in (
            ('read', self.data, len(self.payload) - 1),
            ('dir', self.data, 256), ('read', self.data.name, 256),
            ('read', self.private / '..' / 'private' / self.data.name, 256),
            ('execute', self.data, 256),
        ):
            result = self.cli(operation, path, limit)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b'')

    def test_unsafe_permissions(self):
        if os.name == 'nt':
            def grant(permissions):
                subprocess.run(
                    ['icacls', str(self.data), '/grant:r', f'*S-1-1-0:({permissions})'],
                    check=True, capture_output=True, timeout=5)
            grant('R')
        else:
            self.data.chmod(0o644)
        require_private(self.data, writable_only=True)
        with self.assertRaises(PermissionError):
            private_bytes(self.data, 256)
        result = self.cli('trusted', self.data)
        self.assertEqual((result.returncode, result.stdout), (0, self.payload), result.stderr)
        if os.name == 'nt':
            grant('M')
        else:
            self.data.chmod(0o664)
        with self.assertRaises(PermissionError):
            require_private(self.data, writable_only=True)
        secure_file(self.data)
        self.assertEqual(private_bytes(self.data, 256), self.payload)

    def test_hard_link_is_rejected(self):
        link = self.private / 'hard-link'
        os.link(self.data, link)
        self.assertFalse(is_link(link))
        for path in (link, self.data):
            with self.assertRaises(PermissionError):
                private_bytes(path, 256)
            with self.assertRaises(PermissionError):
                secure_file(path)
            with self.assertRaises(PermissionError), lock_file(path):
                self.fail('Acquired a hard-linked file')

    def test_symlink_or_junction_cannot_be_traversed(self):
        link = self.root / 'redirect'
        if os.name == 'nt':
            subprocess.run(['node', '-e', "require('node:fs').symlinkSync(process.argv[1],process.argv[2],'junction')",
                            str(self.private), str(link)], check=True, capture_output=True, timeout=5)
            self.addCleanup(link.rmdir)
        else:
            link.symlink_to(self.private, target_is_directory=True)
            alias = self.private / 'alias'
            alias.symlink_to(self.data)
            self.assertTrue(is_link(alias))
            with self.assertRaises(OSError):
                private_bytes(alias, 256)
            with self.assertRaises(OSError), lock_file(alias):
                self.fail('Acquired a symlinked file')
        self.assertTrue(is_link(link))
        self.assertFalse(is_link(self.private / 'missing'))
        with self.assertRaises(OSError):
            require_private(link, directory=True)
        with self.assertRaises(OSError):
            private_bytes(link / self.data.name, 256)
        with self.assertRaises(OSError):
            private_mkdir(link / 'escaped')
        self.assertFalse((self.private / 'escaped').exists())

    @unittest.skipIf(os.name == 'nt', 'POSIX named pipe')
    def test_fifo_never_blocks_a_private_read(self):
        fifo = self.private / 'fifo'
        os.mkfifo(fifo, 0o600)
        self.assertNotEqual(self.cli('read', fifo).returncode, 0)

    def test_cross_process_locks(self):
        path = self.private / 'lock'
        with self.assertRaises(FileNotFoundError), lock_file(path, create=False):
            self.fail('Acquired a missing lock')
        script = """
import sys
sys.path.insert(0, sys.argv[1])
from host_files import lock_file
try:
    with lock_file(sys.argv[2], readonly=sys.argv[3] == 'reader', create=False, blocking=False):
        print('acquired')
except BlockingIOError as error:
    print('busy', error.errno)
"""
        def probe(mode):
            return subprocess.check_output(
                [sys.executable, '-IBS', '-c', script, str(SOURCE), str(path), mode],
                timeout=5, text=True).strip()

        busy = f'busy {errno.EAGAIN}'
        with lock_file(path):
            self.assertEqual(probe('writer'), busy)
            self.assertEqual(probe('reader'), busy)
        with lock_file(path, readonly=True, create=False):
            self.assertEqual(probe('reader'), 'acquired')
            self.assertEqual(probe('writer'), busy)
        self.assertEqual(probe('writer'), 'acquired')


if __name__ == '__main__':
    unittest.main()
