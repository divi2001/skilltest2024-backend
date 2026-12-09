"""For a seat limit: fewest recordings (stage 1), then with that many recordings, fewest batches actually used (stage 2)."""
import sys, itertools
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds
from scipy.sparse import lil_matrix
import dmer_milp as m

def build(cap, recordings=None, objective='recordings'):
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
            add({idx[('u', s, b)]: 1, idx[('z', b)]: -1}, -np.inf, 0)      # batch used if any subject sits in it
        add(tot, 0, cap)
    for s in m.SUBJECTS:
        for d in range(m.DAYS):
            c = {idx[('u', s, b)]: 1 for b in m.BATCHES if m.day_of(b) == d}; c[idx[('k', s, d)]] = -2; add(c, -np.inf, 0)
    if recordings is not None:
        add({idx[k]: 2 for k in idx if k[0] == 'k'}, 0, recordings)
    A = lil_matrix((len(rows), n))
    for r, c in enumerate(rows):
        for i, v in c.items(): A[r, i] = v
    obj = np.zeros(n)
    for k, i in idx.items():
        if objective == 'recordings' and k[0] == 'k': obj[i] = 2
        if objective == 'batches' and k[0] == 'z': obj[i] = 1
    ub = np.full(n, np.inf)
    for k, i in idx.items():
        if k[0] in ('u', 'z'): ub[i] = 1
    return milp(obj, constraints=LinearConstraint(A.tocsr(), lo, hi), integrality=np.ones(n), bounds=Bounds(0, ub),
                options={'time_limit': 300, 'disp': False})

for cap in map(int, sys.argv[1:]):
    r1 = build(cap)
    rec = round(r1.fun)
    r2 = build(cap, rec, 'batches')
    print(f'{cap} seats/batch -> fewest recordings {rec} | with {rec} recordings, fewest batches {round(r2.fun)} ({r2.message.split("(")[-1].rstrip(")")})')
    sys.stdout.flush()
