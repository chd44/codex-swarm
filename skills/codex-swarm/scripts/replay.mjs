// Offline rendering has no write access to the run. The launcher publishes
// the finished bytes privately after checking the owner and state again.
import {replayPage} from './sidebar.mjs';
const [root,id,version,release,core]=process.argv.slice(2);
const cores=new Map(release?[[release,core]]:[]);
process.stdout.write(replayPage(root,process.env.CODEX_THREAD_ID,id,Number(version),cores));
