"""Build the DMER student-wise schedule from the optimiser's batch plan (dmer_milp_solution.json).

Rules: one qset pair covers at most 2 consecutive batches of one day, and is never reused on another day.
Two-paper candidates: same day, same center, different batches. 2 centers: 160 + 100 PCs.
Usage: python dmer_schedule_milp.py <input.xlsx> <solution.json> <output.xlsx> [--keep-order] [--swap 203:204 ...]
  --swap A:B   exchange two batches of the same day (e.g. move a small batch to the end of the day); qset pairs and
               the two-paper rule are re-checked afterwards
"""
import sys
import json
import collections
from datetime import datetime, timedelta
import openpyxl
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

SRC, SOL, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
KEEP_ORDER = '--keep-order' in sys.argv   # use the optimiser's day and batch order as is
SWAPS = [tuple(map(int, sys.argv[i + 1].split(':'))) for i, a in enumerate(sys.argv) if a == '--swap']
CENTERS = [('C1', 'Center 1 (160 PCs)', 160), ('C2', 'Center 2 (100 PCs)', 100)]
SUBJECT_ID = {'E100': 52, 'E120': 53, 'M100': 62, 'M120': 63}
PAIR_SUBJECTS = {'E100+E120': ('E100', 'E120'), 'M100+M120': ('M100', 'M120'),
                 'M100+E120': ('M100', 'E120'), 'E100+M120': ('E100', 'M120')}
SLOT_MIN = {100: 105, 120: 120}
DAY_START, GAP_MIN, REPORT_BEFORE_MIN = '09:00', 30, 45
RANK = {'E100': 0, 'M100': 1, 'E120': 2, 'M120': 3}     # order inside a day: 100 wpm English first, 120 wpm last

# ---------- read papers ----------
ws = openpyxl.load_workbook(SRC, read_only=True)['Combined']
papers = []
for r in list(ws.iter_rows(values_only=True))[1:]:
    if not any(v not in (None, '') for v in r):
        continue
    subj = str(r[20]).strip()
    papers.append({'sr': int(r[0]), 'app': str(r[1]).strip(), 'reg': str(r[2]).strip(), 'roll': str(r[3]).strip(),
                   'mother': r[4], 'gender': r[5], 'name': r[6], 'disability': r[7], 'disability_type': r[8],
                   'post': r[9], 'photo': r[18], 'sign': r[19], 'subject': subj, 'speed': int(subj[1:])})
cands = collections.OrderedDict()
for p in papers:
    cands.setdefault(p['reg'], []).append(p)
for ps in cands.values():
    for p in ps:
        p['papers'] = len(ps)
        p['other_subject'] = ', '.join(x['subject'] for x in ps if x is not p)
name_mismatch = sum(1 for ps in cands.values() if len(ps) > 1 and len({str(p['name']).strip().upper() for p in ps}) > 1)

# ---------- optimiser plan -> final batch numbers (English days first, subjects contiguous inside a day) ----------
sol = json.load(open(SOL))
load = collections.defaultdict(collections.Counter)                # optimiser batch -> subject -> seats
for key, v in sol['x'].items():
    s, b = key.split('|')
    load[int(b)][s] += v
for key, v in sol['y'].items():
    g, b1, b2 = key.split('|')
    load[int(b1)][PAIR_SUBJECTS[g][0]] += v
    load[int(b2)][PAIR_SUBJECTS[g][1]] += v
opt_days = collections.defaultdict(list)
for b in range(16):
    if sum(load[b].values()):
        opt_days[b // 4].append(b)
english = lambda d: sum(load[b][s] for b in opt_days[d] for s in ('E100', 'E120')) / sum(sum(load[b].values()) for b in opt_days[d])
day_order = sorted(opt_days, key=lambda d: (-len(opt_days[d]), -english(d), -len({s for b in opt_days[d] for s in load[b] if load[b][s]})))   # full days first, then English first
score = lambda b: sum(RANK[s] * n for s, n in load[b].items()) / sum(load[b].values())

def batch_order(bs):
    # every subject's batches next to each other (so a qset pair sits on consecutive batches), then 100 wpm before 120 wpm
    def gaps(order):
        bad = 0
        for s in RANK:
            pos = [i for i, b in enumerate(order) if load[b][s]]
            bad += bool(pos) and (pos[-1] - pos[0] + 1 != len(pos))
        return bad
    import itertools
    return min(itertools.permutations(bs), key=lambda o: (gaps(o), [score(b) for b in o]))

if KEEP_ORDER:
    day_order = sorted(opt_days)
final_of = {}
for new_day, d in enumerate(day_order, 1):
    for i, b in enumerate(sorted(opt_days[d]) if KEEP_ORDER else batch_order(opt_days[d]), 1):
        final_of[b] = new_day * 100 + i
for a, b in SWAPS:
    assert a // 100 == b // 100, f'--swap {a}:{b}: batches must be on the same day'
    final_of = {k: (b if v == a else a if v == b else v) for k, v in final_of.items()}

# ---------- give real candidates their batches ----------
def kind(reg):
    ps = cands[reg]
    if len(ps) == 1:
        return ps[0]['subject']
    subs = {p['subject'] for p in ps}
    return next(g for g, pair in PAIR_SUBJECTS.items() if set(pair) == subs)

pool = collections.defaultdict(list)
for reg in cands:
    pool[kind(reg)].append(reg)
for k in pool:
    pool[k].sort(key=lambda reg: min(p['sr'] for p in cands[reg]))
for key, v in sorted(sol['x'].items()):
    s, b = key.split('|')
    for reg in [pool[s].pop(0) for _ in range(v)]:
        cands[reg][0]['batch'] = final_of[int(b)]
for key, v in sorted(sol['y'].items()):
    g, b1, b2 = key.split('|')
    first, second = PAIR_SUBJECTS[g]
    for reg in [pool[g].pop(0) for _ in range(v)]:
        for p in cands[reg]:
            p['batch'] = final_of[int(b1)] if p['subject'] == first else final_of[int(b2)]
assert all(not v for v in pool.values()) and all('batch' in p for p in papers)
for p in papers:
    p['day'] = p['batch'] // 100

# ---------- center per candidate, proportional to PCs in every batch ----------
total_pcs = sum(c[2] for c in CENTERS)
batch_total = collections.Counter(p['batch'] for p in papers)
target = {(b, c[0]): batch_total[b] * c[2] / total_pcs for b in batch_total for c in CENTERS}
used = collections.Counter()
center_of = {}
for reg, ps in sorted(cands.items(), key=lambda kv: (len(kv[1]) == 1, min(p['sr'] for p in kv[1]))):
    best = min(CENTERS, key=lambda c: max((used[(p['batch'], c[0])] + 1) / target[(p['batch'], c[0])] for p in ps))
    center_of[reg] = best[0]
    for p in ps:
        used[(p['batch'], best[0])] += 1
for p in papers:
    p['center'] = center_of[p['reg']]

# ---------- qset: per subject, its batches on a day in order, two consecutive batches per pair ----------
subj_batches = collections.defaultdict(list)
for s in SUBJECT_ID:
    subj_batches[s] = sorted({p['batch'] for p in papers if p['subject'] == s})
pair_of = {}
for s, bs in subj_batches.items():
    n_pair = 0
    by_day = collections.defaultdict(list)
    for b in bs:
        by_day[b // 100].append(b)
    for d in sorted(by_day):
        day_bs = by_day[d]
        for i in range(0, len(day_bs), 2):
            group = day_bs[i:i + 2]
            n_pair += 1
            for b in group:
                pair_of[(s, b)] = (2 * n_pair - 1, 2 * n_pair)
seq = collections.Counter()
for p in sorted(papers, key=lambda p: (p['batch'], p['center'], p['subject'], p['sr'])):
    k = (p['batch'], p['center'], p['subject'])
    p['qset'] = pair_of[(p['subject'], p['batch'])][seq[k] % 2]      # alternate seat by seat
    seq[k] += 1

# ---------- batch timings ----------
batch_info = {}
for d in sorted({p['day'] for p in papers}):
    t = datetime.strptime(DAY_START, '%H:%M')
    for b in sorted({p['batch'] for p in papers if p['day'] == d}):
        bp = [p for p in papers if p['batch'] == b]
        length = max(SLOT_MIN[p['speed']] for p in bp)
        start, end = t, t + timedelta(minutes=length)
        subs = sorted({p['subject'] for p in bp}, key=RANK.get)
        batch_info[b] = {'day': d, 'reporting': (start - timedelta(minutes=REPORT_BEFORE_MIN)).strftime('%H:%M'),
                         'start': start.strftime('%H:%M'), 'end': end.strftime('%H:%M'), 'minutes': length,
                         'subjects': ', '.join(subs), 'qsets': '; '.join(f"{s} {'-'.join(map(str, pair_of[(s, b)]))}" for s in subs)}
        t = end + timedelta(minutes=GAP_MIN)
for p in papers:
    bi = batch_info[p['batch']]
    p.update(reporting=bi['reporting'], start=bi['start'], end=bi['end'])

# ---------- checks ----------
problems = []
for reg, ps in cands.items():
    if len({p['center'] for p in ps}) > 1: problems.append(f'{reg}: papers at different centers')
    if len({p['day'] for p in ps}) > 1: problems.append(f'{reg}: papers on different days')
    if len({p['batch'] for p in ps}) < len(ps): problems.append(f'{reg}: two papers in the same batch')
per_bc = collections.Counter((p['batch'], p['center']) for p in papers)
caps = {c[0]: c[2] for c in CENTERS}
problems += [f'batch {b} {cid}: {n} > {caps[cid]} PCs' for (b, cid), n in per_bc.items() if n > caps[cid]]
q_batches = collections.defaultdict(set)
for p in papers:
    q_batches[(p['subject'], p['qset'])].add(p['batch'])
for (s, q), bs in q_batches.items():
    bs = sorted(bs)
    if len(bs) > 2: problems.append(f'{s} qset {q} in {len(bs)} batches')
    if len({b // 100 for b in bs}) > 1: problems.append(f'{s} qset {q} on more than one day')
    if len(bs) == 2 and bs[1] - bs[0] != 1: problems.append(f'{s} qset {q} in non-consecutive batches {bs}')

# ---------- workbook ----------
wb = openpyxl.Workbook()
wb.remove(wb.active)
bold, fill = Font(bold=True), PatternFill('solid', fgColor='DDEBF7')
def sheet(title, header, data, widths=()):
    s = wb.create_sheet(title); s.append(header)
    for row in data: s.append(row)
    for c in s[1]: c.font, c.fill = bold, fill
    s.freeze_panes = 'A2'
    for i, w in enumerate(widths, 1): s.column_dimensions[get_column_letter(i)].width = w

cname = {c[0]: c[1] for c in CENTERS}
sheet('students', ['Sr. No', 'Application No', 'Registration Number', 'Roll No.', 'Name', 'Mother Name', 'GENDER', 'disability',
                   'disability_type', 'name_of_the_post', 'Subject', 'subjectsId', 'papers', 'other paper', 'center', 'day', 'batchNo',
                   'reporting_time', 'start_time', 'end_time', 'qset', 'PHOTO (.JPG)', 'SIGNATURE (.JPG)'],
      [[p['sr'], p['app'], p['reg'], p['roll'], p['name'], p['mother'], p['gender'], p['disability'], p['disability_type'], p['post'],
        p['subject'], SUBJECT_ID[p['subject']], p['papers'], p['other_subject'], cname[p['center']], p['day'], p['batch'],
        p['reporting'], p['start'], p['end'], p['qset'], p['photo'], p['sign']]
       for p in sorted(papers, key=lambda p: (p['batch'], p['center'], p['subject'], p['sr']))],
      [7, 14, 18, 20, 30, 18, 8, 9, 14, 26, 8, 9, 7, 11, 19, 5, 8, 9, 9, 9, 6, 14, 14])
plan = []
for b in sorted(batch_info):
    bi = batch_info[b]
    row = [bi['day'], b, bi['reporting'], bi['start'], bi['end'], bi['minutes'], bi['subjects'], bi['qsets']]
    for cid, _, cap in CENTERS: row += [per_bc[(b, cid)], cap - per_bc[(b, cid)]]
    tot = sum(per_bc[(b, c[0])] for c in CENTERS)
    plan.append(row + [tot, total_pcs - tot])
plan.append(['', 'TOTAL', '', '', '', '', '', ''] + sum([[sum(per_bc[(b, c[0])] for b in batch_info), ''] for c in CENTERS], []) + [len(papers), ''])
sheet('batch plan', ['day', 'batchNo', 'reporting', 'start', 'end', 'minutes', 'subjects', 'qsets', 'C1 seated (160)', 'C1 spare',
                     'C2 seated (100)', 'C2 spare', 'total seated', 'spare'], plan, [5, 8, 10, 8, 8, 8, 18, 30, 14, 9, 14, 9, 12, 7])
rows = []
for b in sorted(batch_info):
    for cid, _, _ in CENTERS:
        c = collections.Counter((p['subject'], p['qset']) for p in papers if p['batch'] == b and p['center'] == cid)
        rows += [[b, cname[cid], s, SUBJECT_ID[s], q, n] for (s, q), n in sorted(c.items())]
sheet('batch x subject x qset', ['batchNo', 'center', 'Subject', 'subjectsId', 'qset', 'students'], rows, [8, 19, 8, 10, 6, 9])
two = []
for reg, ps in cands.items():
    if len(ps) > 1:
        ps = sorted(ps, key=lambda p: p['batch'])
        two.append([reg, ps[0]['name'], cname[ps[0]['center']], ps[0]['day']] +
                   sum([[p['subject'], p['batch'], p['qset'], f"{p['start']}-{p['end']}"] for p in ps], []))
sheet('two-paper candidates', ['Registration Number', 'Name', 'center', 'day', 'paper 1', 'batch 1', 'qset 1', 'time 1',
                               'paper 2', 'batch 2', 'qset 2', 'time 2'], two, [18, 30, 19, 5, 8, 8, 7, 13, 8, 8, 7, 13])
audio = [[s, SUBJECT_ID[s], q, ', '.join(map(str, sorted(bs))), sum(1 for p in papers if p['subject'] == s and p['qset'] == q)]
         for (s, q), bs in sorted(q_batches.items())]
sheet('audio needed', ['Subject', 'subjectsId', 'qset', 'batches', 'students'], audio, [8, 10, 6, 14, 9])
sheet('batchdb', ['batchNo', 'batchdate', 'reporting_time', 'start_time', 'end_time', 'batchstatus', 'day'],
      [[b, f"DAY {bi['day']} (date to fill)", bi['reporting'] + ':00', bi['start'] + ':00', bi['end'] + ':00', 0, bi['day']]
       for b, bi in sorted(batch_info.items())], [8, 22, 14, 11, 11, 11, 5])
sheet('checks', ['check', 'result'], [
    ['papers', len(papers)], ['candidates (Registration Number)', len(cands)],
    ['two-paper candidates', sum(1 for ps in cands.values() if len(ps) > 1)],
    ['two-paper candidates whose names differ between rows', name_mismatch],
    ['problems', len(problems) or 'none'], ['audio recordings needed (subject + qset)', len(audio)],
    ['note', 'Centers are placeholders (Center 1 = 160 PCs, Center 2 = 100 PCs); fill real center codes before loading.'],
    ['note', f'Timings proposed: day starts {DAY_START}, {GAP_MIN} min gap, reporting {REPORT_BEFORE_MIN} min before; '
             f'100 wpm batch {SLOT_MIN[100]} min, 120 wpm or mixed {SLOT_MIN[120]} min.'],
    ['note', 'Qsets: each subject starts at 1-2; one pair covers at most 2 consecutive batches of one day, then the next pair. '
             'No qset is reused in another batch pair or on another day. Within a batch the two qsets alternate seat by seat.'],
], [60, 70])
wb.save(OUT)

print(f'papers {len(papers)} | candidates {len(cands)} | two-paper {sum(1 for ps in cands.values() if len(ps) > 1)} | name mismatches {name_mismatch}')
print('problems:', problems[:10] if problems else 'none')
for row in plan[:-1]:
    print(f'{row[1]:>5} {row[0]:>2} {row[3] + "-" + row[4]:>13} {row[5]:>4} {row[7]:<32} C1 {row[8]:>3} C2 {row[10]:>3} = {row[12]:>3}')
print('audio:', len(audio), {s: sorted(q for (s2, q) in q_batches if s2 == s) for s in SUBJECT_ID})
print('saved', OUT)
