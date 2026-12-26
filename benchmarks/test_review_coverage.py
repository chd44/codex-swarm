from unittest import TestCase
from copy import deepcopy
from review_coverage import covered_requirements


class Registration(TestCase):
    def sample(self, quotes=('Amount', 'and tag')):
        tasks = {'w': {'turn': 'one', 'result': '34|GX'}}
        expected = {('w', 'r7'): ('p', 'Amount and tag', '34|GX', ['34', 'GX'])}
        questions = [dict(member='w', ref='r7', quote=q) for q in quotes]
        values = ['34|GX'] if len(quotes) == 1 else ['34', 'GX']
        rows = [dict(key=str(i), claim=i, requirement=i, member='w', contractId='p',
                     question=q, turn='one', kind='pass', evidence=v)
                for i, (q, v) in enumerate(zip(quotes, values), 1)]
        votes = {x['key']: deepcopy(x) for x in rows}
        review = dict(turn='two', dependencies=['w'],
                      checkEvidence=dict(discovery=dict(questions=questions, turn='two'),
                                         sources=[dict(id='w', turn='one')]),
                      verdict=dict(turn='two', items=rows, submission=dict(items=votes),
                                   coverage={'r7': dict(kind='pass')}))
        return review, tasks, expected

    def test_score_originals_not_excerpt_count(self):
        for parts in [('Amount and tag',), ('Amount', 'and tag'), ('Amount and', 'tag')]:
            self.assertEqual(covered_requirements(*self.sample(parts)), 1)

    def test_reject_incomplete_or_unbound(self):
        for change in [lambda q, r: q.pop(), lambda q, r: q.reverse(),
                       lambda q, r: q[0].update(quote='Amoun'), lambda q, r: q[0].update(ref='r2'),
                       lambda q, r: r[0].update(turn='other'), lambda q, r: r[1].update(requirement=1),
                       lambda q, r: r[0].update(member='other'), lambda q, r: r.pop()]:
            review, tasks, targets = self.sample()
            change(review['checkEvidence']['discovery']['questions'], review['verdict']['items'])
            with self.assertRaises(ValueError):
                covered_requirements(review, tasks, targets)

    def test_votes_cannot_supply_the_answer_key(self):
        for value in ('3', 'GX', '34|GX'):
            review, tasks, targets = self.sample()
            verdict = review['verdict']
            verdict['items'][0]['evidence'] = verdict['submission']['items']['1']['evidence'] = value
            with self.assertRaises(ValueError):
                covered_requirements(review, tasks, targets)

    def test_even_an_unsplit_vote_must_match_the_external_answer(self):
        review, tasks, targets = self.sample(('Amount and tag',))
        tasks['w']['result'] = '35|GX'
        review['verdict']['items'][0]['evidence'] = '35|GX'
        review['verdict']['submission']['items']['1']['evidence'] = '35|GX'
        with self.assertRaisesRegex(ValueError, 'incorrect original'):
            covered_requirements(review, tasks, targets)

    def test_exact_adjacent_separator_and_nonoverlap(self):
        for left, right, ok in [('34', '|GX', True), ('34|', 'GX', True),
                                ('34|', '|GX', False), ('34', '#GX', False),
                                ('34', '|G', False), ('4|', 'GX', False),
                                ('|GX', '34', False), ('34', '|', False)]:
            review, tasks, targets = self.sample()
            v = review['verdict']
            for item, quote in zip(v['items'], [left, right]):
                v['submission']['items'][item['key']]['evidence'] = item['evidence'] = quote
            if ok:
                self.assertEqual(covered_requirements(review, tasks, targets), 1)
            else:
                with self.assertRaises(ValueError):
                    covered_requirements(review, tasks, targets)
