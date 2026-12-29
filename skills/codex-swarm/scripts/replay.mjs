// Offline rendering has no write access to the run. The launcher publishes
// the finished bytes privately after checking the owner and state again.
import {replayPage} from './sidebar.mjs';
const [root,id,version]=process.argv.slice(2);
process.stdout.write(replayPage(root,process.env.CODEX_THREAD_ID,id,Number(version)));
