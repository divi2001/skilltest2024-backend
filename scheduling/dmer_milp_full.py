"""Days 1-3 completely full (every batch exactly <cap> seats), the rest on day 4 in as few batches as possible;
fewest recordings with one qset pair per 2 batches of a day. Usage: python dmer_milp_full.py <cap> <solution.json>"""
import sys, json, itertools
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds
from scipy.sparse import lil_matrix
import dmer_milp as m

cap, out = int(sys.argv[1]), sys.argv[2]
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
    if m.day_of(b) < 3:
        add(tot, cap, cap)                                   # days 1-3: every batch exactly full
    else:
        add(tot, 0, cap)
for s in m.SUBJECTS:
    for d in range(m.DAYS):
        c = {idx[('u', s, b)]: 1 for b in m.BATCHES if m.day_of(b) == d}; c[idx[('k', s, d)]] = -2; add(c, -np.inf, 0)
rest = sum(m.SINGLES.values()) + 2 * sum(c for _, c in m.PAIRS.values()) - 12 * cap
add({idx[('z', b)]: 1 for b in m.BATCHES if m.day_of(b) == 3}, 0, -(-rest // cap))   # day 4: as few batches as possible
A = lil_matrix((len(rows), n))
for r, c in enumerate(rows):
    for i, v in c.items(): A[r, i] = v
obj = np.zeros(n)
for k, i in idx.items():
    if k[0] == 'k': obj[i] = 2
    if k[0] == 'u': obj[i] = 0.001
ub = np.full(n, np.inf)
for k, i in idx.items():
    if k[0] in ('u', 'z'): ub[i] = 1
res = milp(obj, constraints=LinearConstraint(A.tocsr(), lo, hi), integrality=np.ones(n), bounds=Bounds(0, ub),
           options={'time_limit': 600, 'disp': False})
print(res.message)
if res.x is None: sys.exit(1)
val = {k: round(res.x[i]) for k, i in idx.items()}
print(f'recordings {sum(2 * val[k] for k in val if k[0] == "k")}, day-4 papers {rest}, batches used {sum(val[k] for k in val if k[0] == "z")}')
json.dump({'x': {f'{s}|{b}': val[('x', s, b)] for s in m.SUBJECTS for b in m.BATCHES},
           'y': {f'{k[1]}|{k[2]}|{k[3]}': v for k, v in val.items() if k[0] == 'y' and v}}, open(out, 'w'))
