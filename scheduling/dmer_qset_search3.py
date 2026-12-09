"""Same search as dmer_qset_search.py, plus: one qset pair (a subject on a day) may fill at most 3 batches."""
import itertools
from scipy.optimize import linprog

DAYS = range(4)
SUBJECTS = ['E100', 'E120', 'M100', 'M120']
GROUPS = [(('E100',), 734), (('E120',), 80), (('M100',), 1168), (('M120',), 159),
          (('E100', 'E120'), 198), (('M100', 'M120'), 418), (('E120', 'M100'), 18), (('E100', 'M120'), 7)]

def feasible(day_sets, seats, max_batches=3):
    var = [(g, d) for g, (subs, _) in enumerate(GROUPS) for d in DAYS if all(d in day_sets[s] for s in subs)]
    if any(not any(v[0] == g for v in var) for g in range(len(GROUPS))):
        return None
    a_eq = [[1 if v[0] == g else 0 for v in var] for g in range(len(GROUPS))]
    b_eq = [n for _, n in GROUPS]
    a_ub = [[len(GROUPS[v[0]][0]) if v[1] == d else 0 for v in var] for d in DAYS]
    b_ub = [4 * seats] * len(DAYS)
    for s in SUBJECTS:
        for d in day_sets[s]:
            row = [1 if (v[1] == d and s in GROUPS[v[0]][0]) else 0 for v in var]
            a_ub.append(row); b_ub.append(max_batches * seats)         # pair fills at most 3 batches
            a_ub.append([-x for x in row]); b_ub.append(-1)             # and the subject really sits that day
    res = linprog([0] * len(var), A_ub=a_ub, b_ub=b_ub, A_eq=a_eq, b_eq=b_eq, bounds=(0, None), method='highs')
    return res if res.status == 0 else None

subsets = [frozenset(c) for r in range(1, 5) for c in itertools.combinations(DAYS, r)]
for seats in (260, 240, 230):
    best, found = None, []
    for combo in itertools.product(subsets, repeat=4):
        cost = 2 * sum(len(s) for s in combo)
        if best is not None and cost > best:
            continue
        ds = dict(zip(SUBJECTS, combo))
        if feasible(ds, seats):
            if best is None or cost < best:
                best, found = cost, []
            found.append(ds)
    splits = sorted({tuple(2 * len(f[s]) for s in SUBJECTS) for f in found})
    print(f'{seats} seats/batch, pair <= 3 batches: fewest recordings = {best} | splits (E100,E120,M100,M120): {splits} | layouts: {len(found)}')
    if seats == 240:
        for f in found[:6]:
            print('   ', {s: sorted(d + 1 for d in f[s]) for s in SUBJECTS})
