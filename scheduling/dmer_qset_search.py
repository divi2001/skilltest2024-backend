"""Exhaustive search for the fewest qset recordings in the DMER schedule.

Rule: a subject uses one qset pair per day it sits (2 recordings per subject-day).
Each subject is given a set of days (any non-empty subset of the 4 days); a layout is feasible when every candidate
group can be seated: a two-paper candidate needs both subjects on the same day, and a day holds at most 4 batches x seats.
"""
import itertools
import sys
from scipy.optimize import linprog

DAYS = range(4)
SUBJECTS = ['E100', 'E120', 'M100', 'M120']
# candidate groups: (subjects they sit, number of candidates) - counts from the DMER sheet
GROUPS = [(('E100',), 734), (('E120',), 80), (('M100',), 1168), (('M120',), 159),
          (('E100', 'E120'), 198), (('M100', 'M120'), 418), (('E120', 'M100'), 18), (('E100', 'M120'), 7)]

def feasible(day_sets, day_cap):
    # variable x[g, d] = candidates of group g placed on day d (only days where all of g's subjects sit)
    var = [(g, d) for g, (subs, _) in enumerate(GROUPS) for d in DAYS if all(d in day_sets[s] for s in subs)]
    if any(not any(v[0] == g for v in var) for g in range(len(GROUPS))):
        return False
    a_eq = [[1 if v[0] == g else 0 for v in var] for g in range(len(GROUPS))]
    b_eq = [n for _, n in GROUPS]
    a_ub = [[len(GROUPS[v[0]][0]) if v[1] == d else 0 for v in var] for d in DAYS]   # seats used per day
    b_ub = [day_cap] * len(DAYS)
    # every subject must actually sit on each of its days (otherwise the day set is not really used)
    for s in SUBJECTS:
        for d in day_sets[s]:
            a_ub.append([-1 if (v[1] == d and s in GROUPS[v[0]][0]) else 0 for v in var])
            b_ub.append(-1)
    res = linprog([0] * len(var), A_ub=a_ub, b_ub=b_ub, A_eq=a_eq, b_eq=b_eq, bounds=(0, None), method='highs')
    return res.status == 0

subsets = [frozenset(c) for r in range(1, 5) for c in itertools.combinations(DAYS, r)]
for seats_per_batch in (260, 240, 220):
    day_cap = 4 * seats_per_batch
    best, layouts = None, []
    for combo in itertools.product(subsets, repeat=len(SUBJECTS)):
        cost = 2 * sum(len(s) for s in combo)
        if best is not None and cost > best:
            continue
        day_sets = dict(zip(SUBJECTS, combo))
        if feasible(day_sets, day_cap):
            if best is None or cost < best:
                best, layouts = cost, []
            layouts.append(day_sets)
    by_subject = sorted({tuple(2 * len(l[s]) for s in SUBJECTS) for l in layouts})
    print(f'{seats_per_batch} seats/batch: fewest recordings = {best} | per subject (E100, E120, M100, M120): {by_subject}')
    sys.stdout.flush()

# what the 25 English + Marathi candidates cost
GROUPS = [g for g in GROUPS if set(g[0]) not in ({'E120', 'M100'}, {'E100', 'M120'})] + [(('E120',), 18), (('M100',), 18), (('E100',), 7), (('M120',), 7)]
best = None
for combo in itertools.product(subsets, repeat=len(SUBJECTS)):
    cost = 2 * sum(len(s) for s in combo)
    if (best is None or cost < best) and feasible(dict(zip(SUBJECTS, combo)), 4 * 260):
        best = cost
print(f'if the 25 English + Marathi candidates could sit their papers on different days: fewest recordings = {best}')
