"""Independent scoring for fixed, single-record answers. No runtime imports.

The caller supplies sealed (member, ref) -> (contract ID, original text,
expected answer, ordered fields). Resolve cross-member constraints independently
before passing the expected answer. Never infer a key from a vote.
"""

import re


def covered_requirements(reviewer, tasks, expected):
    def check(ok, why):
        if not ok:
            raise ValueError(why)

    ev = reviewer['checkEvidence']
    locked = ev['discovery']
    verdict = reviewer['verdict']
    check(reviewer['turn'] and reviewer['turn'] == locked['turn'] == verdict['turn'], 'review turn')
    owners = {member for member, ref in expected}
    check(owners and owners == set(reviewer['dependencies']), 'review owners')
    check(len(ev['sources']) == len(owners) and
          {x['id']: x['turn'] for x in ev['sources']} == {m: tasks[m]['turn'] for m in owners},
          'source turns')
    parts = {k: [] for k in expected}
    for index, q in enumerate(locked['questions'], 1):
        key = (q['member'], q['ref'])
        check(key in parts and q['quote'].strip(), 'unknown or empty excerpt')
        parts[key].append((index, q['quote']))

    rows = verdict['items']
    votes = verdict['submission']['items']
    by_index = {x['requirement']: x for x in rows}
    check(len(rows) == len(by_index) == len(votes) == len(locked['questions']) and
          {x['key'] for x in rows} == set(votes), 'duplicate or missing evidence')
    for key, entries in parts.items():
        member, ref = key
        contract, original, answer, fields = expected[key]
        source = tasks[member]
        check(entries and fields and source['turn'], 'missing owner or answer')
        check(source['result'] == answer, 'incorrect original answer')
        # Anchor the sealed values independently of the submitted quotes.
        # Surrounding delimiters may belong to either excerpt, never both.
        bounds = []
        cursor = 0
        for i, field in enumerate(fields):
            if i:
                gap = re.match(r'\s*[#＃|｜;；]\s*|\s+/\s+', answer[cursor:])
                check(gap, 'missing separator')
                cursor += gap.end()
            check(field and answer.startswith(field, cursor), 'missing or reordered field')
            bounds.append((cursor, cursor + len(field)))
            cursor += len(field)
        check(cursor == len(answer), 'unbound answer suffix')
        check(verdict['coverage'][ref]['kind'] == 'pass', 'unverified passage')
        rest = original
        # Ignore only whitespace at an actual split, never punctuation or gaps.
        for _, quote in entries:
            check(rest.startswith(quote), 'gap, overlap or reordered excerpt')
            rest = rest[len(quote):].lstrip()
        check(not rest, 'incomplete passage')
        values = [answer] if len(entries) == 1 else fields
        check(len(entries) == len(values), 'unbound answer field')
        last_end = 0
        for pos, (index, quote) in enumerate(entries):
            row = by_index.get(index)
            check(row and row['member'] == member and row['contractId'] == contract and
                  row['turn'] == source['turn'], 'wrong original or turn')
            if len(entries) > 1:
                check(row['claim'] == index and row['question'] == quote, 'wrong subquestion')
            vote = votes[row['key']]
            citation = vote['evidence']
            check(isinstance(citation, str) and citation, 'empty citation')
            start = answer.find(citation)
            check(start >= 0 and start == answer.rfind(citation), 'absent or ambiguous citation')
            end = start + len(citation)
            lo, hi = bounds[pos] if len(entries) > 1 else (0, len(answer))
            limit = bounds[pos + 1][0] if pos + 1 < len(entries) else len(answer)
            check(vote['requirement'] == index and vote['kind'] == row['kind'] == 'pass' and
                  citation == row['evidence'] and last_end <= start <= lo < hi <= end <= limit,
                  'missing, partial or misplaced evidence')
            last_end = end
    return len(parts)
