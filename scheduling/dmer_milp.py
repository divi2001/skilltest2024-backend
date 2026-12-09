"""Fewest qset recordings for DMER when one qset pair may be used in at most 2 batches (same day).

Integer programme over 16 batches (4 days x 4):
  x[g,b]       single-paper candidates of group g in batch b
  y[g,b1,b2]   two-paper candidates of group g: first subject in b1, second in b2 (same day, different batches)
  u[s,b]       1 if subject s sits in batch b
  k[s,d]       qset pairs subject s needs on day d  (sum of u[s,b] over the day <= 2*k)
Minimise 2 * sum(k) recordings. Prints the plan for each seat limit.
Usage: python dmer_milp.py <seats per batch> [<seats> ...]
"""
import sys
import itertools
import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds
from scipy.sparse import lil_matrix

SUBJECTS = ['E100', 'E120', 'M100', 'M120']
SINGLES = {'E100': 734, 'E120': 80, 'M100': 1168, 'M120': 159}
PAIRS = {'E100+E120': (('E100', 'E120'), 198), 'M100+M120': (('M100', 'M120'), 418),
         'M100+E120': (('M100', 'E120'), 18), 'E100+M120': (('E100', 'M120'), 7)}
DAYS, PER_DAY = 4, 4
BATCHES = list(range(DAYS * PER_DAY))
day_of = lambda b: b // PER_DAY


def solve(cap, time_limit=120):
    idx = {}
    def var(key):
        idx.setdefault(key, len(idx))
        return idx[key]
    for s in SINGLES:
        for b in BATCHES:
            var(('x', s, b))
    for g in PAIRS:
        for b1, b2 in itertools.permutations(BATCHES, 2):
            if day_of(b1) == day_of(b2):
                var(('y', g, b1, b2))
    for s in SUBJECTS:
        for b in BATCHES:
            var(('u', s, b))
        for d in range(DAYS):
            var(('k', s, d))
    n = len(idx)
    rows, lo, hi = [], [], []

    def add(coefs, lb, ub):
        rows.append(coefs); lo.append(lb); hi.append(ub)

    for s, cnt in SINGLES.items():                                   # every single-paper candidate placed
        add({idx[('x', s, b)]: 1 for b in BATCHES}, cnt, cnt)
    for g, (_, cnt) in PAIRS.items():                                 # every two-paper candidate placed
        add({i: 1 for k_, i in idx.items() if k_[0] == 'y' and k_[1] == g}, cnt, cnt)

    def papers_of(s, b):                                              # seats subject s uses in batch b
        c = {idx[('x', s, b)]: 1}
        for k_, i in idx.items():
            if k_[0] == 'y':
                subs = PAIRS[k_[1]][0]
                if (subs[0] == s and k_[2] == b) or (subs[1] == s and k_[3] == b):
                    c[i] = c.get(i, 0) + 1
        return c

    for b in BATCHES:
        tot = {}
        for s in SUBJECTS:
            c = papers_of(s, b)
            for i, v in c.items():
                tot[i] = tot.get(i, 0) + v
            c[idx[('u', s, b)]] = -cap                                # subject present only if u = 1
            add(c, -np.inf, 0)
        add(tot, 0, cap)                                              # batch seats
    for s in SUBJECTS:
        for d in range(DAYS):
            c = {idx[('u', s, b)]: 1 for b in BATCHES if day_of(b) == d}
            c[idx[('k', s, d)]] = -2
            add(c, -np.inf, 0)                                        # a qset pair covers at most 2 batches

    A = lil_matrix((len(rows), n))
    for r, c in enumerate(rows):
        for i, v in c.items():
            A[r, i] = v
    obj = np.zeros(n)
    for k_, i in idx.items():
        if k_[0] == 'k':
            obj[i] = 2
        elif k_[0] == 'u':
            obj[i] = 0.001                                            # tie-break: fewer batch slots per subject
    ub = np.full(n, np.inf)
    for k_, i in idx.items():
        if k_[0] == 'u':
            ub[i] = 1
    res = milp(obj, constraints=LinearConstraint(A.tocsr(), lo, hi), integrality=np.ones(n), bounds=Bounds(0, ub),
               options={'time_limit': time_limit, 'disp': False})
    return res, idx


if __name__ == '__main__':
    for cap in map(int, sys.argv[1:] or ['260']):
        res, idx = solve(cap)
        if res.x is None:
            print(f'{cap} seats/batch: no feasible plan ({res.message})')
            continue
        val = {k_: round(res.x[i]) for k_, i in idx.items()}
        rec = sum(2 * v for k_, v in val.items() if k_[0] == 'k')
        print(f'\n{cap} seats/batch: recordings = {rec}  ({res.message.split(".")[0]}, bound {2 * round(res.mip_dual_bound / 2, 1) if res.mip_dual_bound else "?"})')
        for s in SUBJECTS:
            print(f'   {s}: qset pairs per day {[val[("k", s, d)] for d in range(DAYS)]}')
        for b in BATCHES:
            load = {s: val[('x', s, b)] for s in SUBJECTS}
            for k_, v in val.items():
                if k_[0] == 'y' and v:
                    subs = PAIRS[k_[1]][0]
                    if k_[2] == b: load[subs[0]] += v
                    if k_[3] == b: load[subs[1]] += v
            print(f'   batch {(day_of(b) + 1) * 100 + b % PER_DAY + 1}: ' + ', '.join(f'{s} {v}' for s, v in load.items() if v) + f'  = {sum(load.values())}')
