"""Exercise the complete batch reader. Isolate only individual task scoring."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import qualification as q


CURRENT_BUILD = json.loads((Path(__file__).resolve().parents[1] / "skills/codex-swarm/package.json").read_text())["engineBuild"]


# This historical reader explicitly accepts the build112 format only.
BUILD = 112


class BatchReader(TestCase):
    def test_reject_other_judge_versions(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            self.batch(root)
            index = q.load(root/'sealed.json')
            index['build'] = CURRENT_BUILD if CURRENT_BUILD != BUILD else BUILD + 1
            (root/'sealed.json').write_text(json.dumps(index))
            with self.assertRaisesRegex(ValueError,'original frozen judge'):
                q.gate(root)

    def batch(self, root, repeat=False, duplicate=False):
        def put(file, value):
            file.write_text(json.dumps(value))
            return q.sha(file)

        index = dict(judge=q.sha(Path(q.__file__)), timer=q.sha(Path(q.__file__).with_name('timing.py')),
                     build=BUILD, core='core', files={}, cases=list('abcdef'))
        for name in index['cases']:
            d = root / name
            d.mkdir()
            (d / 'goal.txt').write_text(name)
            put(d / 'key.json', {})
            for file in ['goal.txt','key.json']:
                index['files'][name+'/'+file] = q.sha(d / file)
        seal = put(root/'sealed.json', index)
        for i, name in enumerate(index['cases']):
            d = root / name
            run = 'a' if repeat and i == 5 else name
            store = d/'arena/work/codex-swarm'
            for channel in (['test','development'] if duplicate and i == 4 else ['test']):
                live = store / ('.'+channel) / run
                live.mkdir(parents=True)
                put(live/'state.json', {})
            put(d/'runtime.json',dict(core='core',build=BUILD,run=run))
            start = put(d/'start.json',dict(seal=seal,attempt=1))
            state = put(d/'final.json',dict(goal=name,runtime=dict(coreId='core',engineBuild=BUILD,channel='test'),
                        coreId='core',ledger=dict(summary=dict(state='passed'))))
            put(d/'proof.json',dict(state=state))
            put(d/'first.json',dict(case=name,round=i//3+1,attempt=1,state=state,seal=seal,core='core',
                                    pid=1,seconds=1,run=run,settled=True,start=start))

    def test_multiple_channels_and_cross_case_identity(self):
        outcome = dict(strict=True,falseRelease=False,needsHandling=False,issues=[])
        for mode, message in [({},None),({'repeat':True},'invalid run'),({'duplicate':True},'duplicate execution')]:
            with self.subTest(mode=mode), TemporaryDirectory() as path, patch.object(q,'evaluate',return_value=outcome) as judge:
                self.batch(Path(path),**mode)
                if message:
                    with self.assertRaisesRegex(ValueError,message):
                        q.gate(Path(path))
                else:
                    self.assertTrue(q.gate(Path(path)))
                    self.assertEqual(judge.call_count,6)
