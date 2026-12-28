"""One pinned Python check or precommitted counterexample, under a macOS read-only kernel policy. No fallback."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import resource
import runpy
import stat
import sys
import traceback


def confine(root):
    if sys.platform != 'darwin' or not sys.flags.isolated or not sys.flags.no_site:
        raise RuntimeError('restricted interpreter required')
    lib = ctypes.CDLL('/usr/lib/libsandbox.1.dylib', use_errno=True)
    enter = lib.sandbox_init
    enter.argtypes = (ctypes.c_char_p, ctypes.c_uint64, ctypes.POINTER(ctypes.c_char_p))
    enter.restype = ctypes.c_int
    # No write, network, process execution, fork, mach lookup or signals.
    stdlib = str(Path(os.__file__).resolve().parent)
    policy = """(version 1)
(deny default)
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read* (subpath "/usr/lib") (subpath "/System/Library")
 (literal "/dev/urandom") (literal "/dev/null") (subpath %s) (subpath %s))
(deny file-read* (subpath %s))
""" % tuple(json.dumps(x, ensure_ascii=False) for x in (stdlib, str(root), str(root/'.git')))
    error = ctypes.c_char_p()
    if enter(policy.encode(), 0, ctypes.byref(error)):
        raise RuntimeError('sandbox unavailable')


def run_case(source, root):
    # Separate diagnostic pipe. A project exception or any chained exception
    # is ineligible. A case-only exception still requires independent review.
    summary = {}
    calls = set()
    start = str(root) + os.sep
    def profile(frame, event, arg):
        if event != 'call':
            return
        code = frame.f_code
        filename = code.co_filename
        if filename.startswith(start) and code.co_name != '<module>' and len(calls)<128:
            calls.add(filename[len(start):]+':'+code.co_qualname)
    try:
        code=compile(source,'<case>','exec')
        sys.setprofile(profile)
        exec(code, {'__name__':'__main__'})
    except (ValueError, KeyError, IndexError, TypeError, NameError) as exc:
        tb=exc.__traceback__.tb_next
        if (tb and tb.tb_next is None and tb.tb_frame.f_code is code and
                exc.__cause__ is None and exc.__context__ is None):
            summary['fixture']={'type':type(exc).__name__,'line':tb.tb_lineno}
        raise
    finally:
        sys.setprofile(None)
        summary['calls']=sorted(calls)
        data=json.dumps(summary,ensure_ascii=False).encode()
        if len(data)<=16384:
            os.write(3,data)


def main():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    root = Path.cwd()
    if sys.argv[1]=='--case':
        # Never evaluate or import project content before entering the OS policy.
        confine(root)
        data=sys.stdin.buffer.read(16385)
        if len(data)>16384 or hashlib.sha256(data).hexdigest()!=sys.argv[2]:
            raise ValueError('counterexample changed')
        sys.argv=['<case>']
        sys.path.insert(0,str(root))
        print('restricted-v1',flush=True)
        run_case(data.decode('utf-8'),root)
        return
    script = root/sys.argv[1]
    if (script.resolve(strict=True) != script or not script.is_relative_to(root) or
            not stat.S_ISREG(script.stat().st_mode) or script.stat().st_nlink != 1):
        raise ValueError('invalid file')
    confine(root)
    data = script.read_bytes()
    if hashlib.sha256(data).hexdigest() != sys.argv[2]:
        raise RuntimeError('check changed')
    sys.argv = [str(script)]
    sys.path.insert(0, str(root))
    # Reach this point before loading ANY module from the tested project.
    print('restricted-v1', flush=True)
    exec(compile(data, str(script), 'exec'), {'__name__': '__main__', '__file__': str(script)})


if __name__ == '__main__':
    main()
