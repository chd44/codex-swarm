"""CI calibration for the empty trusted probe, never a project script."""
import ctypes as C
from ctypes import wintypes as W
from pathlib import Path
import runpy
import sys
import sysconfig

if sys.argv[1:] != ['--probe'] or sysconfig.get_platform() != 'win-amd64':
    raise RuntimeError('x64 probe only')
broker = runpy.run_path(str(Path('skills/codex-swarm/scripts/windows_guard.py').resolve()))
launch = broker['launch']
query = broker['bind'](C.WinDLL('kernel32', use_last_error=True), 'QueryInformationJobObject',
                       W.BOOL, W.HANDLE, C.c_int, C.c_void_p, W.DWORD, C.c_void_p)
machine = broker['bind'](C.WinDLL('kernel32', use_last_error=True), 'IsWow64Process2',
                         W.BOOL, W.HANDLE, C.c_void_p, C.c_void_p)

def measure(api, *args):
    seen, kernel = W.WORD(), W.WORD()
    assert machine(api.current_process(), C.byref(seen), C.byref(kernel))
    print('Host machine', hex(kernel.value), 'process', hex(seen.value), flush=True)
    assert kernel.value == 0xaa64
    original, close = api.set_job, api.close
    cls = broker['JobLimits']
    current = None
    def setup(job, kind, data, size):
        nonlocal current
        current = job
        C.cast(data, C.POINTER(cls)).contents.ProcessMemoryLimit = mib << 20
        return original(job, kind, data, size)
    def report(handle):
        if handle == current:
            peak = cls()
            if query(handle, 9, C.byref(peak), C.sizeof(peak), None):
                print('Guest memory cap', mib, 'peak', peak.PeakProcessMemoryUsed, flush=True)
        return close(handle)
    api.set_job, api.close = setup, report
    try:
        for mib in (256, 512, 1024, 2048):
            result = launch(api, *args)
            print('Guest launch', mib, hex(result[0]), result[2][-300:], flush=True)
            if result[0] == 0 or result[0] != 0xc0000017:
                break
        return result
    finally:
        api.set_job, api.close = original, close

broker['run'].__globals__['launch'] = measure
broker['main']()
