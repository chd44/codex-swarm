"""Linux kernel policy for the isolated, single-process Python runner."""
import ctypes
import errno
import fcntl
from importlib import machinery
import os
from pathlib import Path
import stat
import sys


# Linux UAPI syscall numbers are shared by x86_64 and aarch64.
_LANDLOCK_CREATE = 444
_LANDLOCK_ADD = 445
_LANDLOCK_RESTRICT = 446
_READ_FILE = 1 << 2
_READ_DIR = 1 << 3


class _PathRule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]


class _ArgCompare(ctypes.Structure):
    _fields_ = [('arg', ctypes.c_uint), ('op', ctypes.c_uint),
                ('datum_a', ctypes.c_uint64), ('datum_b', ctypes.c_uint64)]


def _checked(result, operation, *, libseccomp=False):
    if result < 0:
        code = -result if libseccomp else ctypes.get_errno()
        raise OSError(code, f'{operation}: {os.strerror(code)}')
    return result


def _allow_path(syscall, ruleset, fd, rights):
    rule = _PathRule(rights, fd)
    _checked(syscall(_LANDLOCK_ADD, ruleset, 1, ctypes.byref(rule), 0), 'landlock_add_rule')


def _allow_snapshot(syscall, ruleset, directory):
    # Landlock permissions are additive. Grant each ordinary file by descriptor,
    # and allow listing only directories without Git metadata below them.
    can_list = True
    for name in os.listdir(directory):
        if name.casefold() == '.git':
            can_list = False
            continue
        fd = os.open(name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
        try:
            info = os.fstat(fd)
            if stat.S_ISDIR(info.st_mode):
                child = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=fd)
                try:
                    if not _allow_snapshot(syscall, ruleset, child):
                        can_list = False
                finally:
                    os.close(child)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                _allow_path(syscall, ruleset, fd, _READ_FILE)
        finally:
            os.close(fd)
    if can_list:
        _allow_path(syscall, ruleset, directory, _READ_DIR)
    return can_list


def _allow_stdlib(syscall, ruleset, stdlib):
    # FileFinder enumerates the standard-library directory. File contents are
    # allowed separately so third-party package trees remain outside the policy.
    directory = os.open(stdlib, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        _allow_path(syscall, ruleset, directory, _READ_DIR)
        for name in os.listdir(directory):
            if name in {'site-packages', 'dist-packages'}:
                continue
            fd = os.open(name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
            try:
                mode = os.fstat(fd).st_mode
                if stat.S_ISDIR(mode):
                    _allow_path(syscall, ruleset, fd, _READ_FILE | _READ_DIR)
                elif stat.S_ISREG(mode):
                    _allow_path(syscall, ruleset, fd, _READ_FILE)
            finally:
                os.close(fd)
    finally:
        os.close(directory)


def _allow_libraries(syscall, ruleset, root):
    # Landlock rules are additive. Grant individual regular shared objects,
    # never a recursive read of /usr/lib or the whole interpreter prefix.
    multiarch = getattr(sys.implementation, '_multiarch', '')
    paths = {Path('/usr/lib'), Path('/lib'), Path('/lib64'), Path('/usr/lib64'),
             Path(sys.base_prefix)/'lib'}
    if multiarch and '/' not in multiarch:
        paths.update(p/multiarch for p in tuple(paths))
    for folder in {p.resolve() for p in paths if p.is_dir()}:
        if folder.is_relative_to(root) or root.is_relative_to(folder):
            continue
        with os.scandir(folder) as entries:
            for item in entries:
                if (not item.name.startswith('lib') or
                        not (item.name.endswith('.so') or '.so.' in item.name)
                        or not item.is_file(follow_symlinks=False)):
                    continue
                fd = os.open(item.path, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC)
                try:
                    if stat.S_ISREG(os.fstat(fd).st_mode):
                        _allow_path(syscall, ruleset, fd, _READ_FILE)
                finally:
                    os.close(fd)


def _function(lib, name, result, *arguments):
    function = getattr(lib, name)
    function.restype = result
    function.argtypes = arguments
    return function


def _restrict_syscalls(lib, machine):
    init = _function(lib, 'seccomp_init', ctypes.c_void_p, ctypes.c_uint32)
    release = _function(lib, 'seccomp_release', None, ctypes.c_void_p)
    resolve = _function(lib, 'seccomp_syscall_resolve_name', ctypes.c_int, ctypes.c_char_p)
    add = _function(lib, 'seccomp_rule_add_exact_array', ctypes.c_int, ctypes.c_void_p,
                    ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(_ArgCompare))
    load = _function(lib, 'seccomp_load', ctypes.c_int, ctypes.c_void_p)

    # SCMP_ACT_ERRNO(EPERM) for every system call not explicitly allowed.
    context = init(0x00050000 | errno.EPERM)
    if not context:
        raise RuntimeError('seccomp_init failed')

    def allow(name, *args):
        number = resolve(name.encode('ascii'))
        if number < 0:
            raise RuntimeError(f'unknown native syscall: {name}')
        comparisons = (_ArgCompare * len(args))(*args)
        _checked(add(context, 0x7fff0000, number, len(args), comparisons),
                 f'seccomp allow {name}', libseccomp=True)

    try:
        for name in (
            'read', 'pread64', 'readv', 'lseek', 'close', 'fstat', 'newfstatat', 'statx',
            'getdents64', 'getcwd', 'readlinkat', 'faccessat', 'faccessat2',
            'brk', 'mprotect', 'munmap', 'mremap', 'madvise',
            'futex', 'sched_yield', 'getrandom',
            'getpid', 'gettid', 'getuid', 'geteuid', 'getgid', 'getegid',
            'clock_gettime', 'clock_getres', 'clock_nanosleep', 'nanosleep', 'gettimeofday',
            'rt_sigaction', 'rt_sigprocmask', 'rt_sigreturn', 'sigaltstack',
            'getrusage', 'exit', 'exit_group',
        ):
            allow(name)
        if machine == 'x86_64':
            for name in ('stat', 'lstat', 'access', 'time', 'readlink'):
                allow(name)
        # Linux MAP_TYPE is the low nibble. Private mappings give the loader
        # copy-on-write pages, and prevent a later mprotect from altering files.
        allow('mmap', _ArgCompare(3, 7, 0x0f, 0x02))
        # O_TMPFILE includes O_DIRECTORY. Only forbid its distinctive bit.
        forbidden = (os.O_ACCMODE | os.O_CREAT | os.O_TRUNC | os.O_APPEND |
                     (os.O_TMPFILE & ~os.O_DIRECTORY))
        allow('openat', _ArgCompare(2, 7, forbidden, 0))
        if machine == 'x86_64':
            allow('open', _ArgCompare(1, 7, forbidden, 0))
        for flag in (fcntl.F_GETFD, fcntl.F_GETFL):
            allow('fcntl', _ArgCompare(1, 4, flag, 0))
        allow('sched_getaffinity', _ArgCompare(0, 4, 0, 0))
        # The only writable channels are stdout, stderr, and the case summary.
        for fd in (1, 2, 3):
            allow('write', _ArgCompare(0, 4, fd, 0))
        _checked(load(context), 'seccomp_load', libseccomp=True)
    finally:
        release(context)


def confine(root: Path):
    machine = os.uname().machine if sys.platform == 'linux' else None
    if (sys.platform != 'linux' or sys.version_info < (3, 11) or
            not (sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode) or
            machine not in {'aarch64', 'x86_64'} or ctypes.sizeof(ctypes.c_void_p) != 8):
        raise RuntimeError('isolated Linux Python 3.11+ on x86_64 or aarch64 required')
    if root != Path.cwd() or root == Path(root.anchor):
        raise RuntimeError('invalid frozen working directory')
    if len(os.listdir('/proc/self/task')) != 1:
        raise RuntimeError('restricted interpreter must be single threaded')
    # Landlock cannot withdraw permissions from inherited descriptors.
    for name in os.listdir('/proc/self/fd'):
        fd = int(name)
        try:
            if fd > 3:
                os.close(fd)
            elif fd == 3:
                mode = os.fstat(fd).st_mode
                if not (stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)):
                    raise RuntimeError('invalid case summary channel')
        except OSError as error:
            if error.errno != errno.EBADF:
                raise

    stdlib = Path(os.__file__).resolve(strict=True).parent
    if stdlib.is_relative_to(root) or root.is_relative_to(stdlib):
        raise RuntimeError('frozen working directory overlaps the Python standard library')
    # Warm only directory entry names for normal imports from the snapshot root.
    # A NUL cannot be a file name, so this lookup cannot load project content.
    finder = machinery.FileFinder(str(root),
        (machinery.ExtensionFileLoader, machinery.EXTENSION_SUFFIXES),
        (machinery.SourceFileLoader, machinery.SOURCE_SUFFIXES),
        (machinery.SourcelessFileLoader, machinery.BYTECODE_SUFFIXES))
    finder.find_spec('\0')
    sys.path_importer_cache[str(root)] = finder

    libc = ctypes.CDLL(None, use_errno=True)
    syscall = _function(libc, 'syscall', ctypes.c_long, ctypes.c_long)
    prctl = _function(libc, 'prctl', ctypes.c_int, ctypes.c_int, *([ctypes.c_ulong] * 4))
    abi = _checked(syscall(_LANDLOCK_CREATE, None, ctypes.c_size_t(0), 1), 'Landlock ABI')
    if abi < 3:
        raise RuntimeError('Landlock ABI 3 or later required')
    # Handle all filesystem permissions through TRUNCATE (ABI 3) and IOCTL_DEV (ABI 5).
    rights = ctypes.c_uint64((1 << (16 if abi >= 5 else 15)) - 1)
    ruleset = _checked(syscall(_LANDLOCK_CREATE, ctypes.byref(rights), ctypes.sizeof(rights), 0),
                       'landlock_create_ruleset')
    try:
        _allow_stdlib(syscall, ruleset, stdlib)
        _allow_libraries(syscall, ruleset, root)
        directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            _allow_snapshot(syscall, ruleset, directory)
        finally:
            os.close(directory)
        _checked(prctl(38, 1, 0, 0, 0), 'PR_SET_NO_NEW_PRIVS')
        # Load libseccomp before Landlock closes access to the system linker
        # directories. No project code runs until both policies are active.
        seccomp_library = ctypes.CDLL('libseccomp.so.2', use_errno=True)
        _checked(syscall(_LANDLOCK_RESTRICT, ruleset, 0), 'landlock_restrict_self')
        _restrict_syscalls(seccomp_library, machine)
    finally:
        os.close(ruleset)
