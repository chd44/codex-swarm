// Same selector on PowerShell, CMD, Linux and macOS. Do not rely on shell globs.
import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../',import.meta.url));
const tests=readdirSync(new URL('../tests/',import.meta.url)).filter(x=>x.endsWith('.test.mjs')).sort();
// These fixtures use POSIX symlinks, chmod and python3. Windows equivalents
// exercise actual NTFS permissions and the same viewer in tests/portable-*.py.
const posix=['recovery.test.mjs','sidebar.test.mjs','install.test.mjs','codex-ui.test.mjs'];
const files=tests.filter(x=>process.platform!=='win32'||!posix.includes(x));
const result=spawnSync(process.execPath,['--test',...files.map(x=>'tests/'+x)],{cwd,stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
