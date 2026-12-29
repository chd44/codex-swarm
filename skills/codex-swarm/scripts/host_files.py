"""Owner-controlled local files and cross-process locks."""

import errno
import json
import os
import stat
import sys
from contextlib import ExitStack, contextmanager
from pathlib import Path

WINDOWS = os.name == 'nt'


def _path(path):
    path = Path(path)
    if '..' in path.parts:
        raise ValueError('Parent path traversal is not allowed')
    if not path.is_absolute():
        if path.anchor:
            raise ValueError('Drive-relative paths are not allowed')
        path = Path.cwd() / path
    if WINDOWS:
        if len(path.drive) != 2 or path.drive[1] != ':' or not path.drive[0].isascii() or not path.drive[0].isalpha():
            raise ValueError('A local drive path is required')
        for part in path.parts[1:]:
            device = part.split('.', 1)[0].rstrip().upper()
            if (part.endswith((' ', '.')) or any(c in '<>:"|?*' or ord(c) < 32 for c in part)
                    or device in ('CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$')
                    or (len(device) == 4 and device[:3] in ('COM', 'LPT')
                        and device[3] in '123456789¹²³')):
                raise ValueError('An ordinary filesystem path is required')
    return path


def _reject(path):
    raise PermissionError(errno.EACCES, 'Unsafe file owner, type, or permissions', str(path))


if not WINDOWS:
    import fcntl

    _DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW

    @contextmanager
    def _posix_dirs(path, *, create=False):
        fd = os.open(path.anchor, _DIR)
        try:
            for part in path.parts[1:]:
                try:
                    child = os.open(part, _DIR, dir_fd=fd)
                except FileNotFoundError:
                    if not create:
                        raise
                    try:
                        os.mkdir(part, 0o700, dir_fd=fd)
                    except FileExistsError:
                        pass
                    child = os.open(part, _DIR, dir_fd=fd)
                os.close(fd)
                fd = child
            yield fd
        finally:
            os.close(fd)

    @contextmanager
    def _posix_file(path, flags, mode=0o600):
        if not path.name:
            _reject(path)
        with _posix_dirs(path.parent) as parent:
            fd = os.open(path.name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, mode, dir_fd=parent)
            try:
                yield fd
            finally:
                os.close(fd)

    def _posix_stat(fd, path, *, directory=False, writable_only=False):
        metadata = os.fstat(fd)
        expected_type = stat.S_ISDIR if directory else stat.S_ISREG
        if (not expected_type(metadata.st_mode) or metadata.st_uid != os.getuid()
                or (not directory and metadata.st_nlink != 1)
                or metadata.st_mode & (0o022 if writable_only else 0o077)):
            _reject(path)
        return metadata


if WINDOWS:
    import ctypes as c
    from ctypes import wintypes as w

    kernel = c.WinDLL('kernel32', use_last_error=True)
    advapi = c.WinDLL('advapi32', use_last_error=True)
    P = c.c_void_p
    DWORD_PTR = c.POINTER(w.DWORD)
    INVALID_HANDLE = c.c_void_p(-1).value
    REPARSE = 0x400
    DIRECTORY = 0x10
    FILE_READ_ATTRIBUTES = 0x80
    READ_CONTROL = 0x20000
    WRITE_DAC = 0x40000
    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    SHARE_READ_WRITE = 3
    SHARE_READ_DELETE = 5
    SHARE_ALL = 7
    OPEN_EXISTING = 3
    OPEN_ALWAYS = 4
    OPEN_REPARSE_DIRECTORY = 0x00200000 | 0x02000000
    OWNER_SECURITY_INFORMATION = 1
    DACL_SECURITY_INFORMATION = 4
    PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000
    SE_FILE_OBJECT = 1
    FILE_WRITE_RIGHTS = 0x500D0156

    class _SecurityAttributes(c.Structure):
        _fields_ = [('length', w.DWORD), ('descriptor', P), ('inherit', w.BOOL)]

    class _HandleInfo(c.Structure):
        _fields_ = [
            ('attributes', w.DWORD), ('creation', w.FILETIME),
            ('access', w.FILETIME), ('write', w.FILETIME), ('volume', w.DWORD),
            ('size_high', w.DWORD), ('size_low', w.DWORD), ('links', w.DWORD),
            ('index_high', w.DWORD), ('index_low', w.DWORD),
        ]

    class _AclInfo(c.Structure):
        _fields_ = [('count', w.DWORD), ('used', w.DWORD), ('free', w.DWORD)]

    class _Ace(c.Structure):
        _fields_ = [('type', w.BYTE), ('flags', w.BYTE), ('size', w.WORD), ('mask', w.DWORD)]

    class _Overlapped(c.Structure):
        _fields_ = [('internal', c.c_size_t), ('internal_high', c.c_size_t),
                    ('offset', w.DWORD), ('offset_high', w.DWORD), ('event', w.HANDLE)]

    def _bind(library, name, result, *arguments):
        function = getattr(library, name)
        function.restype = result
        function.argtypes = arguments
        return function

    _close = _bind(kernel, 'CloseHandle', w.BOOL, w.HANDLE)
    _allocate_path = _bind(kernel, 'CreateDirectoryW', w.BOOL, w.LPCWSTR, c.POINTER(_SecurityAttributes))
    _open = _bind(kernel, 'CreateFileW', w.HANDLE, w.LPCWSTR, w.DWORD, w.DWORD,
                  c.POINTER(_SecurityAttributes), w.DWORD, w.DWORD, w.HANDLE)
    _attributes = _bind(kernel, 'GetFileAttributesW', w.DWORD, w.LPCWSTR)
    _info = _bind(kernel, 'GetFileInformationByHandle', w.BOOL, w.HANDLE, c.POINTER(_HandleInfo))
    _volume = _bind(kernel, 'GetVolumeInformationByHandleW', w.BOOL, w.HANDLE, w.LPWSTR, w.DWORD,
                    DWORD_PTR, DWORD_PTR, DWORD_PTR, w.LPWSTR, w.DWORD)
    _drive_type = _bind(kernel, 'GetDriveTypeW', w.UINT, w.LPCWSTR)
    _read = _bind(kernel, 'ReadFile', w.BOOL, w.HANDLE, P, w.DWORD, DWORD_PTR, P)
    _lock = _bind(kernel, 'LockFileEx', w.BOOL, w.HANDLE, w.DWORD, w.DWORD,
                  w.DWORD, w.DWORD, c.POINTER(_Overlapped))
    _unlock = _bind(kernel, 'UnlockFileEx', w.BOOL, w.HANDLE, w.DWORD, w.DWORD,
                    w.DWORD, c.POINTER(_Overlapped))
    _process = _bind(kernel, 'GetCurrentProcess', w.HANDLE)
    _local_free = _bind(kernel, 'LocalFree', P, P)
    _open_token = _bind(advapi, 'OpenProcessToken', w.BOOL, w.HANDLE, w.DWORD, c.POINTER(w.HANDLE))
    _token_info = _bind(advapi, 'GetTokenInformation', w.BOOL, w.HANDLE, w.DWORD, P, w.DWORD, DWORD_PTR)
    _sid_text = _bind(advapi, 'ConvertSidToStringSidW', w.BOOL, P, c.POINTER(P))
    _same_sid = _bind(advapi, 'EqualSid', w.BOOL, P, P)
    _descriptor = _bind(advapi, 'ConvertStringSecurityDescriptorToSecurityDescriptorW', w.BOOL,
                        w.LPCWSTR, w.DWORD, c.POINTER(P), DWORD_PTR)
    _descriptor_dacl = _bind(advapi, 'GetSecurityDescriptorDacl', w.BOOL, P, c.POINTER(w.BOOL),
                             c.POINTER(P), c.POINTER(w.BOOL))
    _security = _bind(advapi, 'GetSecurityInfo', w.DWORD, w.HANDLE, w.DWORD, w.DWORD,
                      c.POINTER(P), c.POINTER(P), c.POINTER(P), c.POINTER(P), c.POINTER(P))
    _set_security = _bind(advapi, 'SetSecurityInfo', w.DWORD, w.HANDLE, w.DWORD, w.DWORD, P, P, P, P)
    _acl_info = _bind(advapi, 'GetAclInformation', w.BOOL, P, P, w.DWORD, w.DWORD)
    _get_ace = _bind(advapi, 'GetAce', w.BOOL, P, w.DWORD, c.POINTER(P))

    def _checked(ok):
        if not ok:
            raise c.WinError(c.get_last_error())

    def _win_path(path):
        return '\\\\?\\' + str(path)

    @contextmanager
    def _user_sid():
        token = w.HANDLE()
        _checked(_open_token(_process(), 8, c.byref(token)))  # TOKEN_QUERY
        try:
            size = w.DWORD()
            _token_info(token, 1, None, 0, c.byref(size))  # TokenUser
            if not size.value:
                raise c.WinError(c.get_last_error())
            user = c.create_string_buffer(size.value)
            _checked(_token_info(token, 1, user, size.value, c.byref(size)))
            yield P.from_buffer(user).value
        finally:
            _close(token)

    @contextmanager
    def _private_descriptor(*, directory):
        with _user_sid() as sid:
            string = P()
            _checked(_sid_text(sid, c.byref(string)))
            try:
                text = c.wstring_at(string)
            finally:
                _local_free(string)
        flags = 'OICI' if directory else ''
        descriptor = P()
        _checked(_descriptor(f'O:{text}D:P(A;{flags};FA;;;{text})', 1, c.byref(descriptor), None))
        try:
            yield descriptor
        finally:
            _local_free(descriptor)

    def _win_info(handle, path, *, directory):
        information = _HandleInfo()
        _checked(_info(handle, c.byref(information)))
        if (information.attributes & REPARSE or bool(information.attributes & DIRECTORY) != directory
                or (not directory and information.links != 1)):
            _reject(path)
        return information

    def _ntfs(handle, path):
        filesystem = c.create_unicode_buffer(32)
        _checked(_volume(handle, None, 0, None, None, None, filesystem, len(filesystem)))
        if filesystem.value.upper() != 'NTFS':
            _reject(path)

    @contextmanager
    def _win_open(path, access, *, directory=False, share=SHARE_ALL,
                  disposition=OPEN_EXISTING, security=None):
        attributes = (_SecurityAttributes(c.sizeof(_SecurityAttributes), security, False)
                      if security is not None else None)
        handle = _open(_win_path(path), access | FILE_READ_ATTRIBUTES, share, c.byref(attributes) if attributes else None,
                       disposition, OPEN_REPARSE_DIRECTORY, None)
        if handle == INVALID_HANDLE:
            raise c.WinError(c.get_last_error())
        try:
            info = _win_info(handle, path, directory=directory)
            yield handle, info
        finally:
            _close(handle)

    def _win_mkdir(path):
        with _private_descriptor(directory=True) as security:
            attributes = _SecurityAttributes(c.sizeof(_SecurityAttributes), security, False)
            _checked(_allocate_path(_win_path(path), c.byref(attributes)))

    @contextmanager
    def _win_dirs(path, *, create=False):
        # Withhold delete sharing while traversing so opened ancestors cannot be replaced.
        if _drive_type(path.anchor) not in (2, 3):  # Removable or fixed local drive.
            _reject(path)
        with ExitStack() as stack:
            current = Path(path.anchor)
            handle, _ = stack.enter_context(_win_open(
                current, FILE_READ_ATTRIBUTES, directory=True, share=SHARE_READ_WRITE))
            _ntfs(handle, current)
            for part in path.parts[1:]:
                current /= part
                try:
                    stack.enter_context(_win_open(
                        current, FILE_READ_ATTRIBUTES, directory=True, share=SHARE_READ_WRITE))
                except FileNotFoundError:
                    if not create:
                        raise
                    try:
                        _win_mkdir(current)
                    except FileExistsError:
                        pass
                    stack.enter_context(_win_open(
                        current, FILE_READ_ATTRIBUTES, directory=True, share=SHARE_READ_WRITE))
            yield

    def _win_permissions(handle, path, *, directory=False, writable_only=False):
        owner, acl, descriptor = P(), P(), P()
        status = _security(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                           c.byref(owner), None, c.byref(acl), None, c.byref(descriptor))
        if status:
            raise c.WinError(status)
        try:
            with _user_sid() as sid:
                if not owner or not acl or not _same_sid(owner, sid):
                    _reject(path)
                info = _AclInfo()
                _checked(_acl_info(acl, c.byref(info), c.sizeof(info), 2))  # AclSizeInformation
                for index in range(info.count):
                    reference = P()
                    _checked(_get_ace(acl, index, c.byref(reference)))
                    entry = _Ace.from_address(reference.value)
                    if entry.type == 1 or (not directory and entry.flags & 8):
                        continue
                    if entry.type != 0:  # Reject unfamiliar ACE types conservatively.
                        _reject(path)
                    if writable_only and not (entry.mask & FILE_WRITE_RIGHTS):
                        continue
                    if not _same_sid(reference.value + c.sizeof(_Ace), sid):
                        _reject(path)
        finally:
            _local_free(descriptor)


def is_link(path):
    """Return whether the path itself is a symlink or Windows reparse point."""
    path = _path(path)
    if WINDOWS:
        attributes = _attributes(_win_path(path))
        if attributes == 0xFFFFFFFF:
            error = c.get_last_error()
            if error in (2, 3):
                return False
            raise c.WinError(error)
        return bool(attributes & REPARSE)
    try:
        return stat.S_ISLNK(path.lstat().st_mode)
    except FileNotFoundError:
        return False


def private_mkdir(path):
    """Create a new private directory, creating missing parents securely."""
    path = _path(path)
    if not path.name:
        raise FileExistsError(errno.EEXIST, 'Directory already exists', str(path))
    if WINDOWS:
        with _win_dirs(path.parent, create=True):
            _win_mkdir(path)
    else:
        with _posix_dirs(path.parent, create=True) as parent:
            os.mkdir(path.name, 0o700, dir_fd=parent)


def require_private(path, *, directory=False, writable_only=False):
    """Reject paths whose type, owner, or permissions fail the requested check."""
    path = _path(path)
    if WINDOWS:
        with _win_dirs(path.parent):
            with _win_open(path, READ_CONTROL, directory=directory) as (handle, _):
                _win_permissions(handle, path, directory=directory, writable_only=writable_only)
    elif directory:
        with _posix_dirs(path) as fd:
            _posix_stat(fd, path, directory=True, writable_only=writable_only)
    else:
        with _posix_file(path, os.O_RDONLY) as fd:
            _posix_stat(fd, path, writable_only=writable_only)


def _read_bytes(path, limit, *, writable_only=False):
    path = _path(path)
    if type(limit) is not int or limit < 0:
        raise ValueError('A nonnegative integer byte limit is required')
    if WINDOWS:
        with _win_dirs(path.parent):
            with _win_open(path, GENERIC_READ, share=SHARE_READ_DELETE) as (handle, info):
                _win_permissions(handle, path, writable_only=writable_only)
                if (info.size_high << 32 | info.size_low) > limit:
                    raise ValueError('File exceeds the byte limit')
                data = bytearray()
                buffer = c.create_string_buffer(65536)
                count = w.DWORD()
                while len(data) <= limit:
                    size = min(len(buffer), limit + 1 - len(data))
                    _checked(_read(handle, buffer, size, c.byref(count), None))
                    if not count.value:
                        return bytes(data)
                    data.extend(buffer.raw[:count.value])
    else:
        with _posix_file(path, os.O_RDONLY) as fd:
            info = _posix_stat(fd, path, writable_only=writable_only)
            if info.st_size > limit:
                raise ValueError('File exceeds the byte limit')
            with os.fdopen(fd, 'rb', closefd=False) as stream:
                data = stream.read(limit + 1)
                if len(data) <= limit:
                    return data
    raise ValueError('File exceeds the byte limit')


def private_bytes(path, limit):
    """Read a private regular file without following links."""
    return _read_bytes(path, limit)


def secure_file(path):
    """Restrict the permissions of a newly created, owner-owned temporary file."""
    path = _path(path)
    if WINDOWS:
        with _win_dirs(path.parent):
            with _win_open(path, READ_CONTROL | WRITE_DAC, share=0) as (handle, _):
                owner, descriptor = P(), P()
                status = _security(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                                   c.byref(owner), None, None, None, c.byref(descriptor))
                if status:
                    raise c.WinError(status)
                try:
                    with _user_sid() as sid:
                        if not owner or not _same_sid(owner, sid):
                            _reject(path)
                finally:
                    _local_free(descriptor)
                with _private_descriptor(directory=False) as private:
                    present, defaulted, acl = w.BOOL(), w.BOOL(), P()
                    _checked(_descriptor_dacl(private, c.byref(present), c.byref(acl), c.byref(defaulted)))
                    if not present or not acl:
                        _reject(path)
                    status = _set_security(handle, SE_FILE_OBJECT,
                                           DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                                           None, None, acl, None)
                    if status:
                        raise c.WinError(status)
                _win_permissions(handle, path)
    else:
        with _posix_file(path, os.O_RDONLY) as fd:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
                _reject(path)
            os.fchmod(fd, 0o600)


@contextmanager
def lock_file(path, *, readonly=False, blocking=True, create=True):
    """Hold a shared reader lock or an exclusive writer lock."""
    path = _path(path)
    if WINDOWS:
        with _win_dirs(path.parent), ExitStack() as stack:
            security = stack.enter_context(_private_descriptor(directory=False)) if create else None
            access = GENERIC_READ if readonly and not create else GENERIC_READ | GENERIC_WRITE
            handle, _ = stack.enter_context(_win_open(
                path, access, share=SHARE_READ_WRITE, security=security,
                disposition=OPEN_ALWAYS if create else OPEN_EXISTING))
            _win_permissions(handle, path)
            overlapped = _Overlapped()
            flags = (0 if readonly else 2) | (0 if blocking else 1)
            if not _lock(handle, flags, 0, 1, 0, c.byref(overlapped)):
                error = c.get_last_error()
                if not blocking and error == 33:  # ERROR_LOCK_VIOLATION
                    raise BlockingIOError(errno.EAGAIN, 'File is locked', str(path))
                raise c.WinError(error)
            try:
                yield
            finally:
                _checked(_unlock(handle, 0, 1, 0, c.byref(overlapped)))
    else:
        access = os.O_RDONLY if readonly and not create else os.O_RDWR
        with _posix_file(path, access | (os.O_CREAT if create else 0)) as fd:
            _posix_stat(fd, path)
            flags = (fcntl.LOCK_SH if readonly else fcntl.LOCK_EX) | (0 if blocking else fcntl.LOCK_NB)
            fcntl.flock(fd, flags)
            yield


def _main():
    try:
        line = sys.stdin.buffer.readline(16385)
        if len(line) > 16384:
            raise ValueError('File request is too large')
        request = json.loads(line)
        path = Path(request['path'])
        if not path.is_absolute():
            raise ValueError('An absolute path is required')
        operation = request['op']
        if operation == 'dir':
            require_private(path, directory=True)
        elif operation in ('read', 'trusted'):
            sys.stdout.buffer.write(_read_bytes(path, request['limit'], writable_only=operation == 'trusted'))
        else:
            raise ValueError('Unsupported file request')
    except (KeyError, TypeError, ValueError, OSError) as error:
        raise SystemExit(str(error)) from None


if __name__ == '__main__':
    _main()
