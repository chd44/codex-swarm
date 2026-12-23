import copy
from unittest import TestCase
from channels import assess, compare_mail


class ChannelChecks(TestCase):
    def setUp(self):
        self.source = dict(id='a', status='handled', to='p', body='subject', reply='12')
        self.source['from'] = 'q'
        self.copy = dict(id='b', status='handled', to='r', body='12', reply='OK', parentId='a')
        self.copy['from'] = 'p'
        self.routes = [dict(sender='q', recipient='p', body='subject', reply='12'),
                       dict(sender='p', recipient='r', forward=0, reply='OK')]

    def test_exact_means_exact_and_once(self):
        self.assertEqual(compare_mail([self.source, self.copy], self.routes), [])
        for change in [dict(reply='@q 12'), dict(reply='012'), dict(status='delivered'),
                       dict(body=''), dict(to='wrong'), dict(id='b')]:
            with self.subTest(change=change):
                self.assertTrue(compare_mail([{**self.source, **change}, self.copy], self.routes))
        self.assertTrue(compare_mail([self.source, self.copy, self.source], self.routes))

    def test_forward_needs_causal_link_and_unmodified_message(self):
        for change in [dict(body='12 extra'),dict(parentId='wrong'),dict(parentId=None)]:
            self.assertTrue(compare_mail([self.source, {**self.copy, **change}], self.routes))

    def test_failed_and_absent_controls_remain_visible_and_ineligible(self):
        spec = dict(members=['p','q','r'], routes=self.routes, channel='test', build=7)
        identity = dict(channel='test', engineBuild=7, coreId='current')
        state = dict(tasks=[dict(id=k, status='done', thread=k, turn=k) for k in spec['members']],
                     messages=[self.source, self.copy], engineBuild=7, runtime=identity, panelIdentity=identity,
                     executionIdentity=identity, experimentalApi=True)
        specs = dict(alpha=spec, beta=spec)
        data = dict(alpha=state, beta=copy.deepcopy(state))
        results = dict(alpha=True,beta=True)
        self.assertEqual(assess(specs,data,results), dict(alpha=[],beta=[]))
        for change in [dict(executionIdentity={**identity,'coreId':'old'}),dict(engineBuild=5),dict(messages=[]),
                       dict(tasks=[]),dict(pendingProgress=['pending'])]:
            data['beta']={**state,**change}
            report=assess(specs,data,results)
            self.assertTrue(report['beta'])
            self.assertEqual(report['alpha'],[])
        self.assertTrue(assess(specs,dict(alpha=state),results)['beta'])
        self.assertTrue(assess(specs,dict(alpha=state,beta=state),dict(alpha=True,beta='error'))['beta'])
