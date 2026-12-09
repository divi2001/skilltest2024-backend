"""Plan for a seat limit: keep the fewest recordings and fewest batches, then spread students as evenly as possible.
Usage: python dmer_milp_cap.py <seats per batch> <recordings> <batches> <solution.json>"""
import sys, json, itertools
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds
from scipy.sparse import lil_matrix
import dmer_milp as m

cap, rec, nb, out = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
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
for b in m.BATCHES: var(('z', b))
L = var(('L',))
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
    add(dict(tot), 0, cap)
    tot[L] = -1; add(tot, -np.inf, 0)
for s in m.SUBJECTS:
    for d in range(m.DAYS):
        c = {idx[('u', s, b)]: 1 for b in m.BATCHES if m.day_of(b) == d}; c[idx[('k', s, d)]] = -2; add(c, -np.inf, 0)
add({idx[k]: 2 for k in idx if k[0] == 'k'}, 0, rec)
add({idx[k]: 1 for k in idx if k[0] == 'z'}, 0, nb)
A = lil_matrix((len(rows), n))
for r, c in enumerate(rows):
    for i, v in c.items(): A[r, i] = v
obj = np.zeros(n); obj[L] = 1
for k, i in idx.items():
    if k[0] == 'u': obj[i] = 0.01
ub = np.full(n, np.inf)
for k, i in idx.items():
    if k[0] in ('u', 'z'): ub[i] = 1
integ = np.ones(n); integ[L] = 0
res = milp(obj, constraints=LinearConstraint(A.tocsr(), lo, hi), integrality=integ, bounds=Bounds(0, ub),
           options={'time_limit': 600, 'disp': False})
print(res.message)
val = {k: (round(res.x[i]) if k[0] != 'L' else res.x[i]) for k, i in idx.items()}
print(f'fullest batch {val[("L",)]:.0f}, batches used {sum(val[k] for k in val if k[0] == "z")}, recordings {sum(2 * val[k] for k in val if k[0] == "k")}')
json.dump({'x': {f'{s}|{b}': val[('x', s, b)] for s in m.SUBJECTS for b in m.BATCHES},
           'y': {f'{k[1]}|{k[2]}|{k[3]}': v for k, v in val.items() if k[0] == 'y' and v}}, open(out, 'w'))
