"""Finish every subject as early as possible: minimise the sum over subjects of the batch where its last paper is written.
Batches are used from the start with no gaps; a subject's batches inside a day are consecutive; one qset pair per 2 batches.
Usage: python dmer_milp_early.py <cap> <max batches> <max recordings or 0 for no limit> <solution.json>"""
import sys, json, itertools
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds
from scipy.sparse import lil_matrix
import dmer_milp as m

cap, max_b, max_rec, out = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
idx = {}
var = lambda k: idx.setdefault(k, len(idx))
for s in m.SINGLES:
    for b in m.BATCHES: var(('x', s, b))
for g in m.PAIRS:
    for b1, b2 in itertools.permutations(m.BATCHES, 2):
        if m.day_of(b1) == m.day_of(b2): var(('y', g, b1, b2))
for s in m.SUBJECTS:
    for b in m.BATCHES: var(('u', s, b))
    for d in range(m.DAYS): var(('k', s, d))
    var(('last', s))
for b in m.BATCHES: var(('z', b))
n = len(idx); rows, lo, hi = [], [], []
add = lambda c, a, b_: (rows.append(c), lo.append(a), hi.append(b_))
for s, cnt in m.SINGLES.items(): add({idx[('x', s, b)]: 1 for b in m.BATCHES}, cnt, cnt)
for g, (_, cnt) in m.PAIRS.items(): add({i: 1 for k, i in idx.items() if k[0] == 'y' and k[1] == g}, cnt, cnt)
for b in m.BATCHES:
    tot = {}
    for s in m.SUBJECTS:
        c = {idx[('x', s, b)]: 1}
        for k, i in idx.items():
            if k[0] == 'y':
                subs = m.PAIRS[k[1]][0]
                if (subs[0] == s and k[2] == b) or (subs[1] == s and k[3] == b): c[i] = c.get(i, 0) + 1
        for i, v in c.items(): tot[i] = tot.get(i, 0) + v
        c[idx[('u', s, b)]] = -cap; add(c, -np.inf, 0)
        add({idx[('u', s, b)]: 1, idx[('z', b)]: -1}, -np.inf, 0)
        add({idx[('last', s)]: 1, idx[('u', s, b)]: -b}, 0, np.inf)        # last >= b when s sits in b
    add(tot, 0, cap)
    if b + 1 in m.BATCHES:
        add({idx[('z', b + 1)]: 1, idx[('z', b)]: -1}, -np.inf, 0)       # batches used from the start, no gaps
for s in m.SUBJECTS:
    for d in range(m.DAYS):
        day_bs = [b for b in m.BATCHES if m.day_of(b) == d]
        c = {idx[('u', s, b)]: 1 for b in day_bs}; c[idx[('k', s, d)]] = -2; add(c, -np.inf, 0)
        for p, q, r in itertools.combinations(day_bs, 3):                   # a subject's batches in a day are consecutive
            add({idx[('u', s, p)]: 1, idx[('u', s, r)]: 1, idx[('u', s, q)]: -1}, -np.inf, 1)
add({idx[('z', b)]: 1 for b in m.BATCHES}, 0, max_b)
if max_rec:
    add({idx[k]: 2 for k in idx if k[0] == 'k'}, 0, max_rec)
A = lil_matrix((len(rows), n))
for r, c in enumerate(rows):
    for i, v in c.items(): A[r, i] = v
obj = np.zeros(n)
for k, i in idx.items():
    if k[0] == 'last': obj[i] = 1
    if k[0] == 'k': obj[i] = 0.01            # then fewer recordings
    if k[0] == 'u': obj[i] = 0.001
ub = np.full(n, np.inf)
for k, i in idx.items():
    if k[0] in ('u', 'z'): ub[i] = 1
res = milp(obj, constraints=LinearConstraint(A.tocsr(), lo, hi), integrality=np.ones(n), bounds=Bounds(0, ub),
           options={'time_limit': 600, 'disp': False})
print(res.message)
if res.x is None: sys.exit(1)
val = {k: round(res.x[i]) for k, i in idx.items()}
name = lambda b: (m.day_of(b) + 1) * 100 + b % m.PER_DAY + 1
print(f'recordings {sum(2 * val[k] for k in val if k[0] == "k")}, batches used {sum(val[k] for k in val if k[0] == "z")}, '
      + ', '.join(f'{s} ends {name(val[("last", s)])}' for s in m.SUBJECTS))
json.dump({'x': {f'{s}|{b}': val[('x', s, b)] for s in m.SUBJECTS for b in m.BATCHES},
           'y': {f'{k[1]}|{k[2]}|{k[3]}': v for k, v in val.items() if k[0] == 'y' and v}}, open(out, 'w'))
