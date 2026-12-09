"""Count the candidate groups the optimiser needs (paste the output into SINGLES / PAIRS in dmer_milp.py).

A candidate is one Registration Number; a candidate with two rows (two posts) has two papers.
Usage: python count_groups.py <candidate sheet.xlsx> [sheet name, default Combined] [subject column, default Subject]
"""
import sys
import collections
import openpyxl

path = sys.argv[1]
sheet_name = sys.argv[2] if len(sys.argv) > 2 else 'Combined'
subject_col = sys.argv[3] if len(sys.argv) > 3 else 'Subject'

ws = openpyxl.load_workbook(path, read_only=True)[sheet_name]
rows = list(ws.iter_rows(values_only=True))
H = {str(h).strip(): i for i, h in enumerate(rows[0]) if h is not None}
papers = collections.defaultdict(list)
for r in rows[1:]:
    if r[H['Registration Number']]:
        papers[str(r[H['Registration Number']]).strip()].append(str(r[H[subject_col]]).strip())

singles, pairs = collections.Counter(), collections.Counter()
for subs in papers.values():
    if len(subs) == 1:
        singles[subs[0]] += 1
    elif len(subs) == 2:
        pairs[tuple(sorted(subs, key=lambda s: (s[1:], s)))] += 1   # 100 wpm paper first
    else:
        print('more than two papers:', subs)

print(f'papers {sum(len(v) for v in papers.values())}, candidates {len(papers)}')
print('SINGLES =', dict(sorted(singles.items())))
print('PAIRS = {' + ', '.join(f"'{a}+{b}': (('{a}', '{b}'), {n})" for (a, b), n in sorted(pairs.items())) + '}')
