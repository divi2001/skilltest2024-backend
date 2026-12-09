"""Stage 2: keep the minimum recordings (18) and make batches as even as possible (minimise the fullest batch)."""
import sys, json
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds
from scipy.sparse import lil_matrix, vstack, hstack, csr_matrix
import dmer_milp as m

def solve_balanced(cap, recordings, time_limit=300):
    # rebuild stage-1 model, then add L (max load) and the recordings limit
    idx = {}
    def var(key):
        idx.setdefault(key, len(idx)); return idx[key]
    import itertools
    for s in m.SINGLES:
        for b in m.BATCHES: var(('x', s, b))
    for g in m.PAIRS:
        for b1, b2 in itertools.permutations(m.BATCHES, 2):
            if m.day_of(b1) == m.day_of(b2): var(('y', g, b1, b2))
    for s in m.SUBJECTS:
        for b in m.BATCHES: var(('u', s, b))
        for d in range(m.DAYS): var(('k', s, d))
    L = var(('L',))
    n = len(idx); rows, lo, hi = [], [], []
    add = lambda c, a, b: (rows.append(c), lo.append(a), hi.append(b))
    for s, cnt in m.SINGLES.items(): add({idx[('x', s, b)]: 1 for b in m.BATCHES}, cnt, cnt)
    for g, (_, cnt) in m.PAIRS.items(): add({i: 1 for k_, i in idx.items() if k_[0] == 'y' and k_[1] == g}, cnt, cnt)
    def papers_of(s, b):
        c = {idx[('x', s, b)]: 1}
        for k_, i in idx.items():
            if k_[0] == 'y':
                subs = m.PAIRS[k_[1]][0]
                if (subs[0] == s and k_[2] == b) or (subs[1] == s and k_[3] == b): c[i] = c.get(i, 0) + 1
        return c
    for b in m.BATCHES:
        tot = {}
        for s in m.SUBJECTS:
            c = papers_of(s, b)
            for i, v in c.items(): tot[i] = tot.get(i, 0) + v
            c[idx[('u', s, b)]] = -cap; add(c, -np.inf, 0)
        add(dict(tot), 0, cap)
        tot[L] = -1; add(tot, -np.inf, 0)                             # every batch <= L
    for s in m.SUBJECTS:
        for d in range(m.DAYS):
            c = {idx[('u', s, b)]: 1 for b in m.BATCHES if m.day_of(b) == d}; c[idx[('k', s, d)]] = -2; add(c, -np.inf, 0)
    add({idx[k_]: 2 for k_ in idx if k_[0] == 'k'}, 0, recordings)   # keep the minimum recordings
    A = lil_matrix((len(rows), n))
    for r, c in enumerate(rows):
        for i, v in c.items(): A[r, i] = v
    obj = np.zeros(n); obj[L] = 1
    for k_, i in idx.items():
        if k_[0] == 'u': obj[i] = 0.01
    ub = np.full(n, np.inf)
    for k_, i in idx.items():
        if k_[0] == 'u': ub[i] = 1
    integ = np.ones(n); integ[L] = 0
    res = milp(obj, constraints=LinearConstraint(A.tocsr(), lo, hi), integrality=integ, bounds=Bounds(0, ub),
               options={'time_limit': time_limit, 'disp': False})
    return res, idx

cap = int(sys.argv[1]); rec = int(sys.argv[2])
res, idx = solve_balanced(cap, rec)
print(res.message)
val = {k_: (round(res.x[i]) if k_[0] != 'L' else res.x[i]) for k_, i in idx.items()}
print(f'fullest batch = {val[("L",)]:.1f}')
plan = {}
for b in m.BATCHES:
    load = {s: val[('x', s, b)] for s in m.SUBJECTS}
    pairs = {}
    for k_, v in val.items():
        if k_[0] == 'y' and v:
            subs = m.PAIRS[k_[1]][0]
            if k_[2] == b: load[subs[0]] += v
            if k_[3] == b: load[subs[1]] += v
    plan[b] = load
    print(f'   batch {(m.day_of(b) + 1) * 100 + b % m.PER_DAY + 1}: ' + ', '.join(f'{s} {v}' for s, v in load.items() if v) + f'  = {sum(load.values())}')
for s in m.SUBJECTS:
    print(f'   {s}: qset pairs per day {[val[("k", s, d)] for d in range(m.DAYS)]}')
sol = {'x': {f'{s}|{b}': val[('x', s, b)] for s in m.SUBJECTS for b in m.BATCHES},
       'y': {f'{k_[1]}|{k_[2]}|{k_[3]}': v for k_, v in val.items() if k_[0] == 'y' and v}}
json.dump(sol, open('dmer_milp_solution.json', 'w'))
