// Short-lived CI diagnostic for loading the standard CPython runtime.
// Built statically with no external runtime, inside the disposable runner.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#if PYVER == 311
#define PYLIB L"python311.dll"
#else
#define PYLIB L"python314.dll"
#endif
static void file_check(const wchar_t* name) {
    HANDLE file = CreateFileW(name, GENERIC_READ | GENERIC_EXECUTE, FILE_SHARE_READ | FILE_SHARE_DELETE,
                              NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    printf("Read and execute %ls: %lu\n", name, file == INVALID_HANDLE_VALUE ? GetLastError() : 0);
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
}
static void load(const wchar_t* name) {
    HMODULE dll = LoadLibraryW(name);
    printf("Load %ls: %lu\n", name, dll ? 0 : GetLastError());
}
int main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    puts("Entered native LPAC runtime diagnostic");
    file_check(L"python.exe");
    file_check(PYLIB);
    file_check(L"vcruntime140.dll");
    file_check(L"..\\worker.py");
    file_check(L"Lib\\os.py");
    load(L"ucrtbase.dll");
    load(L"vcruntime140.dll");
    load(L"vcruntime140_1.dll");
    load(L"bcrypt.dll");
    load(L"ws2_32.dll");
    load(PYLIB);
    load(L"user32.dll");
    return 0;
}
