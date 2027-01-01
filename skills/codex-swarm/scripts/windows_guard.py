"""Windows broker for a pinned Python script, case or isolation probe."""
from contextlib import ExitStack
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import select
import socket
import stat
import subprocess
import sys
import tempfile
import time
import uuid


PTR = C.c_void_p
SIZE = C.c_size_t
DWORD = W.DWORD
HANDLE = W.HANDLE
DWORD_PTR = C.POINTER(DWORD)
CASE_LIMIT = 16 * 1024
CHECK_LIMIT = 1024 * 1024
# Script stdout, script stderr, private receipt, interpreter bootstrap stderr.
OUTPUT_LIMITS = (64 * 1024, 64 * 1024, 256 * 1024, 8192)
PREPARE_SECONDS = 24
EXECUTE_SECONDS = 8
EMPTY_PROBE_SECONDS = 90
READY = b'restricted-worker-ready\n'
REPARSE = 0x400

# PROC_THREAD_ATTRIBUTE values from Windows SDK: input attribute bit | number.
HANDLE_LIST = 0x20002
SECURITY_CAPABILITIES = 0x20009
JOB_LIST = 0x2000D
CHILD_PROCESS_POLICY = 0x2000E
ALL_APPLICATION_PACKAGES_POLICY = 0x2000F


class SecurityAttributes(C.Structure):
    _fields_ = [('nLength', DWORD), ('lpSecurityDescriptor', PTR),
                ('bInheritHandle', W.BOOL)]


class StartupInfo(C.Structure):
    _fields_ = [('cb', DWORD), ('lpReserved', W.LPWSTR), ('lpDesktop', W.LPWSTR),
                ('lpTitle', W.LPWSTR), ('dwX', DWORD), ('dwY', DWORD),
                ('dwXSize', DWORD), ('dwYSize', DWORD), ('dwXCountChars', DWORD),
                ('dwYCountChars', DWORD), ('dwFillAttribute', DWORD),
                ('dwFlags', DWORD), ('wShowWindow', W.WORD),
                ('cbReserved2', W.WORD), ('lpReserved2', PTR),
                ('hStdInput', HANDLE), ('hStdOutput', HANDLE), ('hStdError', HANDLE)]


class StartupInfoEx(C.Structure):
    _fields_ = [('StartupInfo', StartupInfo), ('lpAttributeList', PTR)]


class ProcessInformation(C.Structure):
    _fields_ = [('hProcess', HANDLE), ('hThread', HANDLE),
                ('dwProcessId', DWORD), ('dwThreadId', DWORD)]


class SecurityCapabilities(C.Structure):
    _fields_ = [('AppContainerSid', PTR), ('Capabilities', PTR),
                ('CapabilityCount', DWORD), ('Reserved', DWORD)]


class BasicJobLimits(C.Structure):
    _fields_ = [('PerProcessUserTimeLimit', C.c_longlong),
                ('PerJobUserTimeLimit', C.c_longlong), ('LimitFlags', DWORD),
                ('MinimumWorkingSetSize', SIZE), ('MaximumWorkingSetSize', SIZE),
                ('ActiveProcessLimit', DWORD), ('Affinity', SIZE),
                ('PriorityClass', DWORD), ('SchedulingClass', DWORD)]


class JobLimits(C.Structure):
    _fields_ = [('BasicLimitInformation', BasicJobLimits),
                ('IoInfo', C.c_ulonglong * 6),
                ('ProcessMemoryLimit', SIZE), ('JobMemoryLimit', SIZE),
                ('PeakProcessMemoryUsed', SIZE), ('PeakJobMemoryUsed', SIZE)]


def bind(library, name, result, *arguments):
    fn = getattr(library, name)
    fn.restype = result
    fn.argtypes = arguments
    return fn


def require(value, operation):
    if not value:
        raise OSError(f'{operation}: {C.WinError(C.get_last_error())}')
    return value


def utf16_buffer(value):
    return C.create_unicode_buffer(value, len(value.encode('utf-16-le')) // 2 + 1)


def hresult(value, operation):
    if value != 0:
        raise OSError(f'{operation}: 0x{value & 0xffffffff:08x}')


class Windows:
    def __init__(self):
        kernel = C.WinDLL('kernel32', use_last_error=True)
        security = C.WinDLL('advapi32', use_last_error=True)
        userenv = C.WinDLL('userenv', use_last_error=True)
        ole = C.WinDLL('ole32', use_last_error=True)
        shell = C.WinDLL('shell32', use_last_error=True)
        pcwstr = W.LPCWSTR
        bool_ = W.BOOL
        self.error_mode = bind(kernel, 'GetErrorMode', W.UINT)
        self.set_error_mode = bind(kernel, 'SetErrorMode', W.UINT, W.UINT)
        self.close = bind(kernel, 'CloseHandle', bool_, HANDLE)
        self.local_free = bind(kernel, 'LocalFree', PTR, PTR)
        self.free_sid = bind(security, 'FreeSid', PTR, PTR)
        self.current_process = bind(kernel, 'GetCurrentProcess', HANDLE)
        self.machine = bind(kernel, 'IsWow64Process2', W.BOOL, HANDLE, PTR, PTR)
        self.open_token = bind(security, 'OpenProcessToken', bool_, HANDLE, DWORD, PTR)
        self.token_info = bind(security, 'GetTokenInformation', bool_,
                               HANDLE, C.c_int, PTR, DWORD, DWORD_PTR)
        self.duplicate_token = bind(security, 'DuplicateToken', bool_, HANDLE, C.c_int, PTR)
        self.access_check = bind(security, 'AccessCheck', bool_, PTR, HANDLE, DWORD,
                                 PTR, PTR, DWORD_PTR, DWORD_PTR, PTR)
        self.equal_sid = bind(security, 'EqualSid', bool_, PTR, PTR)
        self.sid_to_string = bind(security, 'ConvertSidToStringSidW', bool_, PTR, PTR)
        self.create_profile = bind(userenv, 'CreateAppContainerProfile', C.c_long,
                                   pcwstr, pcwstr, pcwstr, PTR, DWORD, PTR)
        self.profile_folder = bind(userenv, 'GetAppContainerFolderPath', C.c_long, pcwstr, PTR)
        self.delete_profile = bind(userenv, 'DeleteAppContainerProfile', C.c_long, pcwstr)
        self.free_task_mem = bind(ole, 'CoTaskMemFree', None, PTR)
        self.known_folder = bind(shell, 'SHGetKnownFolderPath', C.c_long, PTR, DWORD, HANDLE, PTR)
        self.parse_descriptor = bind(security, 'ConvertStringSecurityDescriptorToSecurityDescriptorW',
                                     bool_, pcwstr, DWORD, PTR, PTR)
        self.descriptor_dacl = bind(security, 'GetSecurityDescriptorDacl', bool_, PTR, PTR, PTR, PTR)
        self.set_security = bind(security, 'SetNamedSecurityInfoW', DWORD,
                                 pcwstr, DWORD, DWORD, PTR, PTR, PTR, PTR)
        self.volume_path = bind(kernel, 'GetVolumePathNameW', bool_, pcwstr, W.LPWSTR, DWORD)
        self.drive_type = bind(kernel, 'GetDriveTypeW', DWORD, pcwstr)
        self.volume_info = bind(kernel, 'GetVolumeInformationW', bool_, pcwstr, PTR,
                                DWORD, PTR, PTR, PTR, W.LPWSTR, DWORD)
        self.windows_dir = bind(kernel, 'GetWindowsDirectoryW', DWORD, W.LPWSTR, DWORD)
        self.create_job = bind(kernel, 'CreateJobObjectW', HANDLE, PTR, pcwstr)
        self.set_job = bind(kernel, 'SetInformationJobObject', bool_, HANDLE, C.c_int, PTR, DWORD)
        self.in_job = bind(kernel, 'IsProcessInJob', bool_, HANDLE, HANDLE, PTR)
        self.terminate_job = bind(kernel, 'TerminateJobObject', bool_, HANDLE, W.UINT)
        self.create_pipe = bind(kernel, 'CreatePipe', bool_, PTR, PTR, PTR, DWORD)
        self.handle_info = bind(kernel, 'SetHandleInformation', bool_, HANDLE, DWORD, DWORD)
        self.attributes_init = bind(kernel, 'InitializeProcThreadAttributeList', bool_, PTR,
                                    DWORD, DWORD, C.POINTER(SIZE))
        self.attribute = bind(kernel, 'UpdateProcThreadAttribute', bool_, PTR, DWORD,
                              SIZE, PTR, SIZE, PTR, PTR)
        self.attributes_free = bind(kernel, 'DeleteProcThreadAttributeList', None, PTR)
        self.create_process = bind(kernel, 'CreateProcessW', bool_, pcwstr, W.LPWSTR,
                                   PTR, PTR, bool_, DWORD, PTR, pcwstr, PTR, PTR)
        self.mitigation = bind(kernel, 'GetProcessMitigationPolicy', bool_,
                               HANDLE, C.c_int, PTR, SIZE)
        self.resume = bind(kernel, 'ResumeThread', DWORD, HANDLE)
        self.wait = bind(kernel, 'WaitForSingleObject', DWORD, HANDLE, DWORD)
        self.peek = bind(kernel, 'PeekNamedPipe', bool_, HANDLE, PTR, DWORD, PTR, PTR, PTR)
        self.read = bind(kernel, 'ReadFile', bool_, HANDLE, PTR, DWORD, PTR, PTR)
        self.exit_code = bind(kernel, 'GetExitCodeProcess', bool_, HANDLE, PTR)
        self.terminate_process = bind(kernel, 'TerminateProcess', bool_, HANDLE, W.UINT)

    def ntfs(self, path):
        volume, filesystem = C.create_unicode_buffer(32768), C.create_unicode_buffer(32)
        require(self.volume_path(str(path), volume, len(volume)), 'GetVolumePathNameW')
        if self.drive_type(volume) != 3:
            raise RuntimeError('Windows isolated runs require a local fixed volume')
        require(self.volume_info(volume, None, 0, None, None, None, filesystem, len(filesystem)),
                'GetVolumeInformationW')
        if filesystem.value != 'NTFS':
            raise RuntimeError('Windows isolated runs require NTFS')

    def user_temp(self):
        # FOLDERID_LocalAppData. Resolve it independently of inherited TEMP
        # and Python's fallback to cwd, which can be the frozen project.
        local_app_data = uuid.UUID('f1b32785-6fba-4fcf-9d55-7b8e7f157091')
        folder_id = C.create_string_buffer(local_app_data.bytes_le)
        path = PTR()
        hresult(self.known_folder(folder_id, 0, None, C.byref(path)), 'SHGetKnownFolderPath')
        try:
            if not path:
                raise RuntimeError('Windows LocalAppData path unavailable')
            return (Path(C.wstring_at(path)) / 'Temp').resolve(strict=True)
        finally:
            self.free_task_mem(path)

    def system_root(self):
        buffer = C.create_unicode_buffer(32768)
        count = self.windows_dir(buffer, len(buffer))
        if not 0 < count < len(buffer):
            raise RuntimeError('Windows directory unavailable')
        return Path(buffer.value)

    def token(self, process, stack, *, duplicate=False):
        token = HANDLE()
        access = 0x0008 | (0x0002 if duplicate else 0)  # QUERY, optionally DUPLICATE.
        require(self.open_token(process, access, C.byref(token)), 'OpenProcessToken')
        stack.callback(self.close, token)
        return token

    def token_data(self, token, kind):
        # TOKEN_ELEVATION and Boolean token properties are fixed-size
        # DWORDs. Query those directly, without a NULL-buffer length probe.
        fixed = kind in (20, 29)
        size = DWORD()
        result = C.create_string_buffer(C.sizeof(DWORD) if fixed else 256)
        if not self.token_info(token, kind, result, len(result), C.byref(size)):
            error = C.get_last_error()
            if fixed or error != 122 or not len(result) < size.value <= 65536:
                raise OSError(f'GetTokenInformation class {kind}: {C.WinError(error)}')
            result = C.create_string_buffer(size.value)
            require(self.token_info(token, kind, result, len(result), C.byref(size)),
                    f'GetTokenInformation class {kind}')
        minimum = C.sizeof(PTR) if kind in (1, 31) else C.sizeof(DWORD)
        if not minimum <= size.value <= len(result):
            raise RuntimeError(f'Invalid GetTokenInformation class {kind} result length {size.value}')
        return result

    def sid_string(self, sid):
        buffer = PTR()
        require(self.sid_to_string(sid, C.byref(buffer)), 'ConvertSidToStringSidW')
        try:
            return C.wstring_at(buffer)
        finally:
            self.local_free(buffer)

    def protect(self, path, host, package=None, inherited=False):
        inheritance = 'OICI' if inherited else ''
        descriptor = 'D:P'
        if package:
            # Deny mutation explicitly, including DELETE, WRITE_DAC, and WRITE_OWNER.
            descriptor += f'(D;{inheritance};0x000d0156;;;{package})'
        descriptor += f'(A;{inheritance};FA;;;SY)(A;{inheritance};FA;;;{host})'
        # An OWNER RIGHTS ACE removes the owner's implicit WRITE_DAC.
        descriptor += f'(A;{inheritance};RC;;;OW)'
        if package:
            descriptor += f'(A;{inheritance};0x001200a9;;;{package})'
        data = PTR()
        require(self.parse_descriptor(descriptor, 1, C.byref(data), None), 'parse isolation DACL')
        try:
            present, defaulted, dacl = W.BOOL(), W.BOOL(), PTR()
            require(self.descriptor_dacl(data, C.byref(present), C.byref(dacl),
                                         C.byref(defaulted)), 'get isolation DACL')
            if not present.value or not dacl:
                raise RuntimeError('missing isolation DACL')
            status = self.set_security(str(path), 1, 0x80000004, None, None, dacl, None)
            if status:
                raise OSError(f'apply isolation DACL: {C.WinError(status)}')
        finally:
            self.local_free(data)


def checked_stat(path):
    result = path.lstat()
    if getattr(result, 'st_file_attributes', 0) & REPARSE or stat.S_ISLNK(result.st_mode):
        raise RuntimeError('reparse points and symlinks are unavailable in isolated input')
    return result


def regular_file(result):
    return stat.S_ISREG(result.st_mode) and result.st_nlink == 1


def identity(result):
    return result.st_dev, result.st_ino, result.st_size, result.st_mtime_ns


def copy_file(source, dest, limit, *, before=None):
    if before is None:
        before = checked_stat(source)
    if not regular_file(before) or before.st_size > limit:
        raise RuntimeError('unsupported file or oversized isolated input')
    with source.open('rb') as incoming, dest.open('xb') as outgoing:
        opened = os.fstat(incoming.fileno())
        if not regular_file(opened) or identity(before) != identity(opened):
            raise RuntimeError('file changed while isolating input')
        written = 0
        while chunk := incoming.read(65536):
            written += len(chunk)
            if written > before.st_size:
                raise RuntimeError('file grew while isolating input')
            outgoing.write(chunk)
        if written != before.st_size or identity(checked_stat(source)) != identity(before):
            raise RuntimeError('file changed while isolating input')
    return written


def directory_key(info):
    # Only use byte counts for files. Compare the actual directory entries
    # and stable file identities before and after staging.
    return info.st_dev, info.st_ino, info.st_mode


def inventory(folder, excluded):
    entries = {}
    for child in folder.iterdir():
        if child.name.casefold() in excluded:
            continue
        reserved = (os.path.isreserved(child.name) if hasattr(os.path, 'isreserved')
                    else child.is_reserved())
        if child.name.endswith(('.', ' ')) or ':' in child.name or reserved:
            raise RuntimeError('unsupported Windows path in isolated input')
        info = checked_stat(child)
        entries[child.name] = directory_key(info) if stat.S_ISDIR(info.st_mode) else identity(info)
    return entries


class IsolationDeadline(RuntimeError):
    """Name the phase that exhausted the wall clock."""


class CopyBudget:
    def __init__(self, byte_limit, item_limit, deadline):
        self.remaining = byte_limit
        self.items = item_limit
        self.deadline = deadline

    def copy(self, source, dest, excluded):
        self.items -= 1
        if self.items < 0:
            raise RuntimeError('isolated copy exceeded item limit')
        if time.monotonic() > self.deadline:
            raise IsolationDeadline('preparation')
        if source.resolve(strict=True) != source:
            raise RuntimeError('isolated input traversed a reparse point')
        state = checked_stat(source)
        if not stat.S_ISDIR(state.st_mode):
            self.remaining -= copy_file(source, dest, self.remaining, before=state)
            return
        dest.mkdir()
        entries = inventory(source, excluded)
        for name in entries:
            self.copy(source / name, dest / name, excluded)
        if (directory_key(checked_stat(source)) != directory_key(state) or
                inventory(source, excluded) != entries):
            raise RuntimeError('directory changed while isolating input')


def stage_runtime_manifest(runtime, version):
    # Only the new, private staging copy is touched. The original interpreter
    # and its application manifest stay intact. CPython duplicates its
    # application manifest on the core DLL, where a second static SxS
    # activation can fail inside the zero-capability container.
    kernel = C.WinDLL('kernel32', use_last_error=True)
    load = bind(kernel, 'LoadLibraryExW', HANDLE, W.LPCWSTR, HANDLE, DWORD)
    free = bind(kernel, 'FreeLibrary', W.BOOL, HANDLE)
    find = bind(kernel, 'FindResourceW', HANDLE, HANDLE, PTR, PTR)
    load_resource = bind(kernel, 'LoadResource', HANDLE, HANDLE, HANDLE)
    lock = bind(kernel, 'LockResource', PTR, HANDLE)
    size = bind(kernel, 'SizeofResource', DWORD, HANDLE, HANDLE)
    callback = C.WINFUNCTYPE(W.BOOL, HANDLE, PTR, PTR, W.WORD, SIZE)
    languages = bind(kernel, 'EnumResourceLanguagesW', W.BOOL, HANDLE, PTR, PTR, callback, SIZE)
    begin = bind(kernel, 'BeginUpdateResourceW', HANDLE, W.LPCWSTR, W.BOOL)
    update = bind(kernel, 'UpdateResourceW', W.BOOL, HANDLE, PTR, PTR, W.WORD, PTR, DWORD)
    end = bind(kernel, 'EndUpdateResourceW', W.BOOL, HANDLE, W.BOOL)

    def read(path, resource):
        module = require(load(str(path), None, 0x40), 'open staged manifest as data')
        try:
            entry = find(module, resource, 24)
            if not entry:
                if C.get_last_error() in (1813, 1814):
                    return None, []
                require(False, 'find staged manifest')
            length = require(size(module, entry), 'manifest length')
            if length > 65536:
                raise RuntimeError('unexpectedly large runtime manifest')
            pointer = require(lock(require(load_resource(module, entry), 'read manifest')), 'manifest')
            langs = []
            def collect(_, typ, name, language, arg):
                langs.append(language)
                return True
            require(languages(module, 24, resource, callback(collect), 0), 'manifest languages')
            return C.string_at(pointer, length), langs
        finally:
            free(module)

    primary, _ = read(runtime / 'python.exe', 1)
    core = runtime / (version + '.dll')
    for dll in (core, *runtime.glob('*.pyd'), *(runtime / 'DLLs').glob('*.pyd')):
        manifest, langs = read(dll, 2)
        if manifest is None:
            continue
        if not primary or manifest != primary or len(langs) != 1 or read(dll, 3)[0] is not None:
            if dll == core:
                raise RuntimeError('unrecognized CPython runtime manifests')
            continue
        handle = require(begin(str(dll), False), 'prepare private runtime resources')
        try:
            require(update(handle, 24, 3, langs[0], manifest, len(manifest)), 'preserve optional manifest')
            require(update(handle, 24, 2, langs[0], None, 0), 'use process manifest for static imports')
        except BaseException:
            end(handle, True)
            raise
        require(end(handle, False), 'finish private runtime resources')
        if read(dll, 2)[0] is not None or read(dll, 3) != (manifest, langs):
            raise RuntimeError('unexpected staged manifest data')


def emulated_x64(api):
    import sysconfig
    if sysconfig.get_platform() != 'win-amd64':
        return False
    process, native = W.WORD(), W.WORD()
    require(api.machine(api.current_process(), C.byref(process), C.byref(native)), 'IsWow64Process2')
    # The emulated AMD64 process can report IMAGE_FILE_MACHINE_UNKNOWN.
    return native.value == 0xaa64


def worker_base(api, original, emulated):
    # Never search PATH, a registry handler, the project or the current
    # directory for another interpreter. Only stage an explicitly chosen
    # installation, and only when the host is running x64 on ARM64.
    supplied = os.environ.get('SWARM_ARM64_PYTHON') if emulated else None
    if supplied:
        exe = Path(supplied)
        if (not exe.is_absolute() or len(exe.drive) != 2 or exe.drive[1] != ':' or
                exe.name.casefold() != 'python.exe' or '..' in exe.parts or
                exe.is_relative_to(original) or exe.resolve(strict=True) != exe):
            raise RuntimeError('invalid ARM64 interpreter location')
        base = exe.parent
    else:
        base = Path(sys.base_prefix).resolve(strict=True)
        if Path(sys._base_executable).resolve(strict=True) != base / 'python.exe':
            raise RuntimeError('a standard local CPython python.exe installation is required')
    api.ntfs(base)
    return base, bool(supplied)


def assert_arm64_image(file):
    # Check the staged PE header as data, without loading the executable.
    with file.open('rb') as stream:
        if stream.read(2) != b'MZ':
            raise RuntimeError('expected an ARM64 CPython image')
        stream.seek(60)
        offset = int.from_bytes(stream.read(4), 'little')
        stream.seek(offset)
        if stream.read(6) != b'PE\0\0\x64\xaa':
            raise RuntimeError('expected an ARM64 CPython image')


def copy_runtime(destination, deadline, base, pinned_arm64):
    if sys.implementation.name != 'cpython' or sys.version_info < (3, 11):
        raise RuntimeError('a local CPython 3.11 or newer installation is required')
    version = f'python{sys.version_info.major}{sys.version_info.minor}'
    budget = CopyBudget(128 * 1024 * 1024, 16000, deadline)
    destination.mkdir()
    for name in ('python.exe', 'python3.dll', version + '.dll'):
        budget.copy(base / name, destination / name, set())
    if pinned_arm64:
        assert_arm64_image(destination / 'python.exe')
        assert_arm64_image(destination / (version + '.dll'))
    for item in base.glob('vcruntime*.dll'):
        budget.copy(item, destination / item.name, set())
    library = base / 'Lib'
    archive = base / (version + '.zip')
    paths = []
    if library.is_dir():
        budget.copy(library, destination / 'Lib', {'site-packages', '__pycache__', '.git'})
        paths.append('Lib')
    elif archive.is_file():
        budget.copy(archive, destination / archive.name, set())
        paths.extend((archive.name, '.'))
        for item in base.glob('*.pyd'):
            budget.copy(item, destination / item.name, set())
        for item in base.glob('*.dll'):
            if not (destination / item.name).exists():
                budget.copy(item, destination / item.name, set())
    else:
        raise RuntimeError('standard library unavailable for isolated Python')
    if (base / 'DLLs').is_dir():
        budget.copy(base / 'DLLs', destination / 'DLLs', {'__pycache__', '.git'})
        paths.append('DLLs')
    (destination / (version + '._pth')).write_text('\n'.join(paths) + '\n', encoding='ascii')
    stage_runtime_manifest(destination, version)
    return destination / 'python.exe'


def validate_request(argv):
    if argv == ['--probe']:
        return '--probe', '', None
    if len(argv) != 2 or not re.fullmatch(r'[a-f0-9]{64}', argv[1]):
        raise RuntimeError('invalid pinned Windows isolation request')
    mode, digest = argv
    if mode == '--case':
        data = sys.stdin.buffer.read(CASE_LIMIT + 1)
        if len(data) > CASE_LIMIT or hashlib.sha256(data).hexdigest() != digest:
            raise RuntimeError('counterexample changed')
        return mode, digest, data
    if not re.fullmatch(r'[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*\.py', mode):
        raise RuntimeError('invalid pinned check path')
    return mode, digest, None


def pipe(api, stack, child_reads=False):
    attributes = SecurityAttributes(C.sizeof(SecurityAttributes), None, True)
    read_end, write_end = HANDLE(), HANDLE()
    require(api.create_pipe(C.byref(read_end), C.byref(write_end), C.byref(attributes), 4096),
            'CreatePipe')

    def close(handle):
        if handle.value:
            api.close(handle)
            handle.value = None

    stack.callback(close, read_end)
    stack.callback(close, write_end)
    child, parent = (read_end, write_end) if child_reads else (write_end, read_end)
    require(api.handle_info(parent, 1, 0), 'disable unrelated handle inheritance')
    return child, parent, close


def run_deadline(start, mode):
    # Only the built-in empty probe can spend longer starting up. It never
    # copies a project, loads a pinned script or accepts a case.
    return start + (EMPTY_PROBE_SECONDS if mode == '--probe' else PREPARE_SECONDS + EXECUTE_SECONDS)


def read_output(api, process, streams, deadline):
    phase = 'startup'
    outputs = [bytearray() for _ in streams]
    while True:
        state = api.wait(process, 0)
        if state not in (0, 258):
            raise OSError('wait for isolated process failed')
        # The trusted worker signals before running any project code.
        # Drain its pipe first. A later marker cannot restart either clock.
        for index in (2, 0, 1, 3):
            handle, output, limit = streams[index], outputs[index], OUTPUT_LIMITS[index]
            while True:
                now = time.monotonic()
                if now > deadline:
                    raise IsolationDeadline(phase)
                available = DWORD()
                if not api.peek(handle, None, 0, None, C.byref(available), None):
                    if C.get_last_error() in (109, 232):  # Closed pipe.
                        break
                    require(False, 'PeekNamedPipe')
                if not available.value:
                    break
                size = min(available.value, 4096)
                block, count = C.create_string_buffer(size), DWORD()
                require(api.read(handle, block, size, C.byref(count), None), 'ReadFile')
                output.extend(block.raw[:count.value])
                if index == 2 and phase == 'startup' and output.startswith(READY):
                    phase = 'execution'
                    deadline = min(deadline, now + EXECUTE_SECONDS)
                if len(output) > limit:
                    raise RuntimeError('isolated process exceeded its output limit')
        if state == 0:
            status = DWORD()
            require(api.exit_code(process, C.byref(status)), 'GetExitCodeProcess')
            return status.value, *(bytes(out) for out in outputs)
        time.sleep(0.01)


def worker_profile(api, name, sid, host):
    result = PTR()
    hresult(api.profile_folder(api.sid_string(sid), C.byref(result)), 'GetAppContainerFolderPath')
    try:
        if not result:
            raise RuntimeError('temporary AppContainer folder path unavailable')
        app_data = Path(C.wstring_at(result))
    finally:
        api.free_task_mem(result)
    # Protect the profile belonging to this random, newly created identity.
    root = next((p for p in (app_data, *app_data.parents) if p.name.casefold() == name), None)
    if root is None or root.resolve(strict=True) != root:
        raise RuntimeError('unexpected location for temporary AppContainer profile')
    api.ntfs(root)

    def protect_tree(path):
        info = checked_stat(path)
        api.protect(path, host, inherited=stat.S_ISDIR(info.st_mode))
        if stat.S_ISDIR(info.st_mode):
            for child in path.iterdir():
                protect_tree(child)
        elif not regular_file(info):
            raise RuntimeError('unexpected object in temporary AppContainer profile')

    protect_tree(root)
    return root, app_data


def verify_package_access(api, token):
    # Win32 rejects GetTokenInformation class 46 on some supported builds.
    # Ask the kernel which object-specific rights the suspended child has.
    # The normal user pass allows both bits. The package pass must allow
    # ALL RESTRICTED APPLICATION PACKAGES (2), never ALL APPLICATION PACKAGES (1).
    descriptor = ('O:SYG:SYD:P(A;;0x3;;;WD)'
                  '(A;;0x1;;;S-1-15-2-1)(A;;0x2;;;S-1-15-2-2)')
    with ExitStack() as stack:
        security, client = PTR(), HANDLE()
        require(api.parse_descriptor(descriptor, 1, C.byref(security), None), 'parse LPAC test DACL')
        stack.callback(api.local_free, security)
        require(api.duplicate_token(token, 2, C.byref(client)), 'DuplicateToken')
        stack.callback(api.close, client)
        mapping = (DWORD * 4)(1, 2, 0, 3)
        privileges = C.create_string_buffer(1024)
        length, granted, allowed = DWORD(len(privileges)), DWORD(), W.BOOL()
        require(api.access_check(security, client, 0x02000000, mapping, privileges,
                                 C.byref(length), C.byref(granted), C.byref(allowed)),
                'AccessCheck MAXIMUM_ALLOWED')
        if not allowed.value or granted.value != 2:
            raise RuntimeError(f'unexpected package access mask 0x{granted.value:x}')


def verify_loopback_policy(api, sid):
    # The new package must not be exempt from Windows loopback isolation.
    class Entry(C.Structure):
        _fields_ = [('sid', PTR), ('attributes', DWORD)]

    firewall = C.WinDLL('FirewallAPI', use_last_error=True)
    kernel = C.WinDLL('kernel32', use_last_error=True)
    query = bind(firewall, 'NetworkIsolationGetAppContainerConfig', DWORD, DWORD_PTR, PTR)
    heap = bind(kernel, 'GetProcessHeap', HANDLE)()
    release = bind(kernel, 'HeapFree', W.BOOL, HANDLE, DWORD, PTR)
    count, entries = DWORD(), C.POINTER(Entry)()
    status = query(C.byref(count), C.byref(entries))
    if status:
        raise OSError(f'query Windows loopback exemptions: {C.WinError(status)}')
    if count.value and not entries:
        raise RuntimeError('missing Windows loopback exemptions')
    try:
        for index in range(count.value):
            item = entries[index]
            if not item.sid or api.equal_sid(sid, item.sid):
                raise RuntimeError('could not exclude Windows loopback exemption')
    finally:
        if entries:
            for index in range(count.value):
                release(heap, 0, entries[index].sid)
            release(heap, 0, entries)


def verify_process(api, stack, process, sid, job):
    token = api.token(process, stack, duplicate=True)
    for kind, expected in ((29, 1), (30, 0)):
        value = api.token_data(token, kind)
        if DWORD.from_buffer(value).value != expected:
            raise RuntimeError(f'Unexpected LPAC token class {kind}, expected {expected}')
    sid_info = api.token_data(token, 31)
    actual_sid = PTR.from_buffer(sid_info)
    require(api.equal_sid(sid, actual_sid), 'verify isolated package SID')
    verify_package_access(api, token)
    verify_loopback_policy(api, sid)
    membership = W.BOOL()
    require(api.in_job(process, job, C.byref(membership)), 'IsProcessInJob')
    if not membership.value:
        raise RuntimeError('isolated process is outside its job')
    policy = DWORD()
    require(api.mitigation(process, 13, C.byref(policy), C.sizeof(policy)),
            'query child process policy')
    if not policy.value & 1 or policy.value & 4:
        raise RuntimeError('child process creation is not disabled')


def launch(api, sid, executable, worker, config, root, host, name, deadline):
    with ExitStack() as stack:
        stdin, input_parent, close_input = pipe(api, stack, child_reads=True)
        stdout, output_parent, close_output = pipe(api, stack)
        stderr, error_parent, close_error = pipe(api, stack)
        diagnostic, diagnostic_parent, close_diagnostic = pipe(api, stack)
        bootstrap, bootstrap_parent, close_bootstrap = pipe(api, stack)
        close_input(input_parent)

        job = require(api.create_job(None, None), 'CreateJobObjectW')
        stack.callback(api.close, job)
        limits = JobLimits()
        limits.BasicLimitInformation.PerProcessUserTimeLimit = EXECUTE_SECONDS * 10_000_000
        # PROCESS_TIME | ACTIVE_PROCESS | PROCESS_MEMORY | KILL_ON_JOB_CLOSE.
        limits.BasicLimitInformation.LimitFlags = 2 | 8 | 0x100 | 0x2000
        limits.BasicLimitInformation.ActiveProcessLimit = 1
        limits.ProcessMemoryLimit = 256 * 1024 * 1024
        require(api.set_job(job, 9, C.byref(limits), C.sizeof(limits)), 'SetInformationJobObject')

        attributes = (
            (HANDLE_LIST, (HANDLE * 5)(stdin.value, stdout.value, stderr.value, diagnostic.value, bootstrap.value)),
            (SECURITY_CAPABILITIES, SecurityCapabilities(sid, None, 0, 0)),
            (JOB_LIST, (HANDLE * 1)(job)),
            (CHILD_PROCESS_POLICY, DWORD(1)),  # PROCESS_CREATION_CHILD_PROCESS_RESTRICTED.
            (ALL_APPLICATION_PACKAGES_POLICY, DWORD(1)),  # Opt out of ALL APPLICATION PACKAGES.
        )
        length = SIZE()
        api.attributes_init(None, len(attributes), 0, C.byref(length))
        if C.get_last_error() != 122 or not 0 < length.value <= 65536:
            raise RuntimeError('Windows process attributes unavailable')
        values = C.create_string_buffer(length.value)
        require(api.attributes_init(values, len(attributes), 0, C.byref(length)),
                'InitializeProcThreadAttributeList')
        stack.callback(api.attributes_free, values)
        for key, value in attributes:
            require(api.attribute(values, 0, key, C.byref(value), C.sizeof(value), None, None),
                    f'UpdateProcThreadAttribute 0x{key:x}')

        startup = StartupInfoEx()
        startup.StartupInfo.cb = C.sizeof(startup)
        startup.StartupInfo.dwFlags = 0x100  # STARTF_USESTDHANDLES.
        startup.StartupInfo.hStdInput = stdin
        startup.StartupInfo.hStdOutput = stdout
        startup.StartupInfo.hStdError = bootstrap
        startup.lpAttributeList = C.cast(values, PTR)
        system_root = api.system_root()
        # Windows needs the launching account's LocalAppData to resolve
        # the fresh container profile. Do not inherit the host environment.
        environment = {
            'LOCALAPPDATA': str(api.user_temp().parent),
            'SystemRoot': str(system_root),
            'WINDIR': str(system_root),
            'PATH': str(executable.parent) + ';' + str(system_root / 'System32'),
            'TEMP': str(root),
            'TMP': str(root),
        }
        env_block = utf16_buffer('\0'.join(
            f'{key}={value}' for key, value in sorted(environment.items(), key=lambda p: p[0].upper())
        ) + '\0\0')
        command = utf16_buffer(subprocess.list2cmdline([
            str(executable), '-IBSu', '-X', 'utf8', str(worker), str(config), str(diagnostic.value), str(stderr.value)
        ]))
        # A background process has no interactive desktop to dismiss a
        # loader error. Inherit fail-fast error handling in the child.
        old_mode = api.error_mode()
        api.set_error_mode(old_mode | 0x8003)
        stack.callback(api.set_error_mode, old_mode)
        process = ProcessInformation()
        # SUSPENDED | UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | DETACHED_PROCESS
        # All I/O uses the explicit pipe handles. A hidden console would need
        # another process in the single-process job on some Windows hosts.
        require(api.create_process(str(executable), command, None, None, True,
                                   0x0008040C, env_block, str(executable.parent),
                                   C.byref(startup), C.byref(process)), 'CreateProcessW LPAC')
        stack.callback(api.close, process.hProcess)
        stack.callback(api.close, process.hThread)
        def stop_process():
            if api.wait(process.hProcess, 0) != 0:
                api.terminate_job(job, 1)
                if api.wait(process.hProcess, 2000) != 0:
                    api.terminate_process(process.hProcess, 1)
                    if api.wait(process.hProcess, 2000) != 0:
                        raise RuntimeError('could not stop the isolated process')

        stack.callback(stop_process)
        for handle, close in ((stdin, close_input), (stdout, close_output), (stderr, close_error),
                              (diagnostic, close_diagnostic), (bootstrap, close_bootstrap)):
            close(handle)

        verify_process(api, stack, process.hProcess, sid, job)
        # The freshly created profile can have writable default folders.
        profile, app_data = worker_profile(api, name, sid, host)
        request = json.loads(config.read_bytes())
        request['profile'] = [str(profile), str(app_data)]
        config.write_text(json.dumps(request, ensure_ascii=True), encoding='ascii')
        if api.resume(process.hThread) != 1:
            raise RuntimeError('isolated process was not suspended as expected')
        streams = (output_parent, error_parent, diagnostic_parent, bootstrap_parent)
        return read_output(api, process.hProcess, streams, deadline)


def run():
    if (sys.platform != 'win32' or not sys.flags.isolated or not sys.flags.no_site or
            not sys.flags.dont_write_bytecode):
        raise RuntimeError('Windows isolated interpreter required')
    version = sys.getwindowsversion()
    if version.major < 10 or version.build < 16299:
        raise RuntimeError('Windows 10 1709 or newer required for isolated execution')
    mode, digest, case = validate_request(sys.argv[1:])
    original = Path.cwd().resolve(strict=True)
    api = Windows()
    api.ntfs(original)
    start = time.monotonic()
    deadline = start + PREPARE_SECONDS
    with ExitStack() as stack:
        host_token = api.token(api.current_process(), stack)
        info = api.token_data(host_token, 1)  # TokenUser.
        host = api.sid_string(PTR.from_buffer(info))
        elevated = api.token_data(host_token, 20)  # TokenElevation.
        if DWORD.from_buffer(elevated).value:
            raise RuntimeError('run Windows isolation from a non-elevated account')
        temp_root = api.user_temp()
        if temp_root.is_relative_to(original):
            raise RuntimeError('temporary directory may not be inside the original snapshot')
        api.ntfs(temp_root)
        scratch = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='swarm-guard-', dir=temp_root)))
        if scratch.resolve(strict=True) != scratch:
            raise RuntimeError('temporary directory may not resolve through a reparse point')
        api.ntfs(scratch)
        api.protect(scratch, host, inherited=True)
        name = 'swarm-guard-' + uuid.uuid4().hex
        sid = PTR()
        hresult(api.create_profile(name, name, name, None, 0, C.byref(sid)),
                'CreateAppContainerProfile')
        stack.callback(api.free_sid, sid)
        stack.callback(lambda: hresult(api.delete_profile(name), 'DeleteAppContainerProfile'))
        package = api.sid_string(sid)
        outside = scratch / 'outside'
        outside.mkdir()
        external = outside / 'unshared.txt'
        external.write_text('outside', encoding='ascii')
        stage = scratch / 'stage'
        stage.mkdir()
        api.protect(stage, host, package, inherited=True)
        root = stage / 'project'
        if mode == '--probe':
            root.mkdir()
        else:
            CopyBudget(512 * 1024 * 1024, 20000, deadline).copy(original, root, {'.git'})
        if mode not in ('--case', '--probe'):
            script = root / Path(mode)
            if (not regular_file(checked_stat(script)) or script.stat().st_size > CHECK_LIMIT or
                    hashlib.sha256(script.read_bytes()).hexdigest() != digest):
                raise RuntimeError('pinned check changed')
        emulated = emulated_x64(api)
        base, pinned = worker_base(api, original, emulated)
        runtime = copy_runtime(stage / 'runtime', deadline, base, pinned)
        worker = stage / 'worker.py'
        copy_file(Path(__file__).with_name('windows_guard_worker.py'), worker, 256 * 1024)
        if mode == '--case':
            copy_file(Path(__file__).with_name('case_worker.py'), stage / 'case_worker.py', 256 * 1024)
        case_file = stage / 'case.txt'
        if case is not None:
            case_file.write_bytes(case)
        witness = stage / 'read-only.txt'
        witness.write_bytes(b'swarm read-only')
        import winreg
        catalog = r'SYSTEM\CurrentControlSet\Services\WinSock2\Parameters\Protocol_Catalog9'
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, catalog, 0, winreg.KEY_QUERY_VALUE):
            pass
        listener = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        with socket.create_connection(listener.getsockname(), timeout=1):
            accepted, _ = listener.accept()
            accepted.close()
        config = stage / 'request.json'
        config.write_text(json.dumps({
            'mode': mode, 'sha256': digest, 'case': str(case_file),
            'root': str(root), 'original': str(original), 'has_git': (original / '.git').exists(),
            'external': str(external), 'witness': str(witness),
            'catalog': catalog, 'port': listener.getsockname()[1], 'write_test': '.' + name,
        }, ensure_ascii=True), encoding='ascii')
        if time.monotonic() > deadline:
            raise IsolationDeadline('preparation')

        # Scripts and cases share the same 24 + 8 second total as before.
        status, out, err, diagnostic, bootstrap = launch(
            api, sid, runtime, worker, config, root, host, name, run_deadline(start, mode))
        if select.select([listener], [], [], 0)[0]:
            raise RuntimeError('isolated process reached the loopback listener')
        if not diagnostic.startswith(READY) and status == 0xc0000017 and emulated and not pinned:
            raise RuntimeError('x64 emulation failed; use native ARM64 CPython')
        if not diagnostic.startswith(READY):
            raise RuntimeError(f'Windows isolation self-test failed (exit 0x{status:08x}): ' + (bootstrap + err).decode('utf-8', 'replace')[-1300:])
        payload = diagnostic[len(READY):]
        if mode == '--case':
            # The receiver is never staged or imported in the AppContainer.
            receiver = runpy.run_path(str(Path(__file__).with_name('case_monitor.py')))
            meta = receiver['collect'](payload)
        else:
            meta = json.loads(payload)
        if not isinstance(meta, dict) or not (mode == '--case' and meta.get('error') or
                isinstance(meta.get('calls'), list) and all(isinstance(x, str) for x in meta['calls'])):
            raise RuntimeError('invalid isolated execution metadata')
        if mode == '--probe' and pinned and meta.get('runtime') != 'win-arm64':
            raise RuntimeError('expected an ARM64 CPython worker')
        if mode == '--probe' and meta.get('network') not in ('loopback-connect-denied', 'winsock-startup-blocked'):
            raise RuntimeError('missing isolated network probe result')
        if mode == '--probe' and (status != 0 or out != b'ok\n'):
            raise RuntimeError('Windows isolation probe did not pass')
        return {
            'restricted': True, 'exit': status, 'stdout': out.decode('utf-8', 'replace'),
            'stderr': err.decode('utf-8', 'replace'), 'meta': meta,
        }


def main():
    result = run()
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=True).encode('ascii') + b'\n')


if __name__ == '__main__':
    main()
