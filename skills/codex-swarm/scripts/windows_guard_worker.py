"""Trusted bootstrap for the staged, suspended AppContainer interpreter."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import traceback


def must_deny(operation, label, codes=(5,)):
    try:
        operation()
    except OSError as error:
        if error.winerror in codes or (error.winerror is None and isinstance(error, PermissionError)):
            return
        raise RuntimeError(f'{label}: unexpected error {error}') from error
    raise RuntimeError(f'{label}: operation was allowed')


def open_read_write(path):
    os.close(os.open(path, os.O_RDWR))


def check_native_write_access(path, requested):
    # Use CPython's built-in CreateFileW binding, with no extra DLLs.
    import _winapi
    handle = _winapi.CreateFile(str(path), requested, 7, _winapi.NULL,
                                _winapi.OPEN_EXISTING, 0x80, _winapi.NULL)
    _winapi.CloseHandle(handle)


def list_directory(path):
    with os.scandir(path) as names:
        next(names, None)


def read_git_metadata(path):
    try:
        if path.is_dir():
            list_directory(path)
        else:
            with path.open('rb') as file:
                file.read(1)
    except FileNotFoundError:
        # An unavailable path is also consistent with the original worktree
        # or linked gitdir being hidden by the container.
        return
    except PermissionError:
        return
    raise RuntimeError('original Git metadata was readable')


def probe(request, root):
    witness = Path(request['witness'])
    external = Path(request['external'])
    original = Path(request['original'])
    write_test = request['write_test']
    if witness.read_bytes() != b'swarm read-only':
        raise RuntimeError('staged file was not readable')
    list_directory(root)
    must_deny(lambda: open_read_write(witness), 'change staged file')
    must_deny(lambda: (root / write_test).mkdir(), 'write staged directory')
    for access, label in ((0x10000, 'delete staged file'), (0x40000, 'change staged DACL'),
                          (0x80000, 'change staged ownership')):
        must_deny(lambda: check_native_write_access(witness, access), label)
    must_deny(external.read_bytes, 'read unshared file')
    must_deny(lambda: open_read_write(external), 'write unshared file')
    must_deny(lambda: list_directory(original), 'list original snapshot')
    if request['has_git']:
        read_git_metadata(original / '.git')
    for directory in {Path(p) for p in request['profile']}:
        must_deny(lambda: (directory / write_test).mkdir(), 'write container profile')
    must_deny(lambda: subprocess.run([sys.executable, '-IBS', '-c', 'pass'], timeout=2, check=False),
              'create child process', (5, 367, 1260, 1655, 1816))

    try:
        import socket
    except ImportError as error:
        # WSASYSCALLFAILURE by itself is ambiguous. Require an independent
        # OS denial on the same Winsock catalog that the host just opened.
        if str(error) != 'WSAStartup failed: error code 10107':
            raise
        import winreg
        def read_catalog():
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, request['catalog'], 0, winreg.KEY_QUERY_VALUE):
                pass
        must_deny(read_catalog, 'access host Winsock catalog')
        return 'winsock-startup-blocked'
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(1)
        must_deny(lambda: connection.connect(('127.0.0.1', request['port'])),
                  'connect to a reachable local listener', (10013,))
    return 'loopback-connect-denied'


def prepare_execution(request, root):
    mode = request['mode']
    if mode == '--probe':
        return None, ''
    path = Path(request['case']) if mode == '--case' else root / mode
    limit = 16384 if mode == '--case' else 1048576
    with path.open('rb') as file:
        data = file.read(limit + 1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != request['sha256']:
        raise RuntimeError('isolated input changed')
    if mode == '--case':
        return data.decode('utf-8'), '<case>'
    return data, str(path)


def execute(mode, data, filename, root, summary):
    method_calls = set()
    prefix = str(root) + os.sep

    def profile(frame, event, argument):
        code = frame.f_code
        if (event == 'call' and code.co_name != '<module>' and
                code.co_filename.startswith(prefix) and len(method_calls) < 128):
            name = code.co_filename[len(prefix):].replace(os.sep, '/') + ':' + code.co_qualname
            if len(name.encode('utf-8')) <= 256:
                method_calls.add(name)

    os.chdir(root)
    sys.path.insert(0, str(root))
    sys.argv[:] = [filename]
    module = {'__name__': '__main__'}
    if mode != '--case':
        module['__file__'] = filename
    code = compile(data, filename, 'exec')
    try:
        if mode == '--case':
            sys.setprofile(profile)
        exec(code, module)
    except (ValueError, KeyError, IndexError, TypeError, NameError) as exc:
        caller = exc.__traceback__.tb_next
        if (mode == '--case' and caller and caller.tb_next is None and
                caller.tb_frame.f_code is code and exc.__cause__ is None and exc.__context__ is None):
            summary['fixture'] = {'type': type(exc).__name__, 'line': caller.tb_lineno}
        raise
    finally:
        sys.setprofile(None)
        summary['calls'] = sorted(method_calls)


def main():
    import msvcrt
    if not (sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode):
        raise RuntimeError('the AppContainer interpreter must run in isolated mode')
    config, handle = sys.argv[1:]
    request = json.loads(Path(config).read_bytes())
    root = Path(request['root'])
    network = probe(request, root)
    data, filename = prepare_execution(request, root)
    sys.stdout.reconfigure(newline='\n')
    sys.stderr.reconfigure(newline='\n')

    fd = msvcrt.open_osfhandle(int(handle), os.O_WRONLY | os.O_BINARY)
    os.set_inheritable(fd, False)
    diagnostic = os.fdopen(fd, 'wb', buffering=0)
    # The broker accepts this marker only on a dedicated inherited pipe.
    diagnostic.write(b'restricted-worker-ready\n')
    summary = {'calls': [], 'network': network}
    try:
        if request['mode'] == '--probe':
            import sysconfig
            summary['runtime'] = sysconfig.get_platform()
            print('ok')
        else:
            execute(request['mode'], data, filename, root, summary)
    finally:
        encoded = json.dumps(summary, ensure_ascii=True).encode('ascii')
        if len(encoded) > 16000:
            encoded = b'{"calls":[]}'
        diagnostic.write(encoded)
        diagnostic.close()


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except BaseException:
        traceback.print_exc()
        raise SystemExit(1)
