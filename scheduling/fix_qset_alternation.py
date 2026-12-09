"""Reassign question sets so neighbouring students never get the same set, writing the result into the same workbook.

Order: center, then batch, then seat number. Each batch + subject keeps its own allowed pair of sets (taken from the sheet,
e.g. 1-2, 3-4, 5-6) and students alternate through it: 1, 2, 1, 2 ...
Only the qset cells of the students sheet are rewritten, directly in the file's XML, so every other cell, formula and
cached formula result stays exactly as it was (the file is marked for a full recalculation when Excel opens it).

Usage: python fix_qset_alternation.py <workbook.xlsx> <report.xlsx>
"""
import sys
import re
import shutil
import zipfile
import collections
import openpyxl
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

SRC, REPORT = sys.argv[1], sys.argv[2]
SHEET = 'students'

# ---------- read current values (cached formula results) ----------
wbv = openpyxl.load_workbook(SRC, read_only=True, data_only=True)
rows = list(wbv[SHEET].iter_rows(values_only=True))
H = {}
for i, k in enumerate(rows[0]):
    if k is not None and k not in H:
        H[k] = i
QCOL = get_column_letter(H['qset'] + 1)
students = []
for n, r in enumerate(rows[1:], start=2):
    if not r[H['APPLICATION_NUMBER']]:
        continue
    students.append({'row': n, 'center': int(r[H['center']]), 'batch': int(r[H['batchNo']]), 'seat': str(r[H['seat_no']]),
                     'subject': r[H['Subject']], 'subjectsId': r[H['subjectsId']], 'name': r[H['fullname']],
                     'old': int(str(r[H['qset']]).strip())})

# allowed pair per batch + subject (same at every center)
allowed = collections.defaultdict(set)
for s in students:
    allowed[(s['batch'], s['subject'])].add(s['old'])
for k, v in allowed.items():
    if len(v) != 2:
        raise SystemExit(f'batch {k[0]} {k[1]}: expected 2 sets, found {sorted(v)}')

def adjacent_same(seq, key):
    """neighbours (same center + batch + subject) with the same set, in center > batch > seat order"""
    return sum(1 for a, b in zip(seq, seq[1:])
               if (a['center'], a['batch'], a['subject']) == (b['center'], b['batch'], b['subject']) and a[key] == b[key])

order = sorted(students, key=lambda s: (s['center'], s['batch'], s['seat']))
pos = collections.Counter()
for s in order:
    pair = sorted(allowed[(s['batch'], s['subject'])])
    g = (s['center'], s['batch'], s['subject'])
    s['new'] = pair[pos[g] % 2]
    pos[g] += 1
before, after = adjacent_same(order, 'old'), adjacent_same(order, 'new')
if after:
    raise SystemExit(f'{after} neighbours still share a set')

# ---------- rewrite only the qset cells inside the file ----------
backup = SRC.replace('.xlsx', '_backup_before_qset_fix.xlsx')
shutil.copyfile(SRC, backup)
new_of_row = {s['row']: s['new'] for s in students}

zin = zipfile.ZipFile(backup)
wbxml = zin.read('xl/workbook.xml').decode('utf-8')
rels = zin.read('xl/_rels/workbook.xml.rels').decode('utf-8')
rid = re.search(r'<sheet [^>]*name="%s"[^>]*r:id="([^"]+)"' % SHEET, wbxml).group(1)
target = re.search(r'<Relationship [^>]*Id="%s"[^>]*Target="([^"]+)"' % rid, rels) or \
         re.search(r'<Relationship [^>]*Target="([^"]+)"[^>]*Id="%s"' % rid, rels)
sheet_path = 'xl/' + target.group(1).lstrip('/').replace('xl/', '')

cell_re = re.compile(r'<c r="%s(\d+)"([^>]*?)(?:/>|>.*?</c>)' % QCOL, re.S)
changed = 0
def repl(m):
    global changed
    n = int(m.group(1))
    if n not in new_of_row:
        return m.group(0)
    style = re.search(r'\ss="(\d+)"', m.group(2))
    changed += 1
    return f'<c r="{QCOL}{n}"{" s=" + chr(34) + style.group(1) + chr(34) if style else ""}><v>{new_of_row[n]}</v></c>'

sheet_xml = cell_re.sub(repl, zin.read(sheet_path).decode('utf-8'))
if changed != len(new_of_row):
    raise SystemExit(f'only {changed} of {len(new_of_row)} qset cells found in {sheet_path}')

# calcChain lists the old qset formulas: drop it (Excel rebuilds it) and ask Excel to recalculate on open
if re.search(r'<calcPr[^>]*/>', wbxml):
    wbxml = re.sub(r'<calcPr([^>]*?)\s*/>', lambda m: '<calcPr' + re.sub(r'\sfullCalcOnLoad="[^"]*"', '', m.group(1)) + ' fullCalcOnLoad="1"/>', wbxml, count=1)
else:
    wbxml = wbxml.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>')
rels = re.sub(r'<Relationship [^>]*Target="calcChain.xml"[^>]*/>', '', rels)
types = re.sub(r'<Override [^>]*PartName="/xl/calcChain.xml"[^>]*/>', '', zin.read('[Content_Types].xml').decode('utf-8'))

with zipfile.ZipFile(SRC, 'w', zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        if item.filename == 'xl/calcChain.xml':
            continue
        data = zin.read(item.filename)
        if item.filename == sheet_path:
            data = sheet_xml.encode('utf-8')
        elif item.filename == 'xl/workbook.xml':
            data = wbxml.encode('utf-8')
        elif item.filename == 'xl/_rels/workbook.xml.rels':
            data = rels.encode('utf-8')
        elif item.filename == '[Content_Types].xml':
            data = types.encode('utf-8')
        zout.writestr(item, data)

# ---------- verify the saved file ----------
check = list(openpyxl.load_workbook(SRC, read_only=True, data_only=True)[SHEET].iter_rows(values_only=True))
for s in students:
    r = check[s['row'] - 1]
    assert int(r[H['qset']]) == s['new'], f"row {s['row']} not written"
    assert str(r[H['student_id']]) == s['seat'] or r[H['student_id']] is not None, f"row {s['row']} lost its student_id value"
ids_kept = sum(1 for s in students if check[s['row'] - 1][H['student_id']] not in (None, ''))

# ---------- report ----------
rep = openpyxl.Workbook()
bold, fill = Font(bold=True), PatternFill('solid', fgColor='DDEBF7')
def sheet(title, header, data, widths):
    ws = rep.create_sheet(title)
    ws.append(header)
    for row in data:
        ws.append(row)
    for c in ws[1]:
        c.font, c.fill = bold, fill
    ws.freeze_panes = 'A2'
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
rep.remove(rep.active)
groups = collections.OrderedDict()
for s in order:
    groups.setdefault((s['center'], s['batch'], s['subject']), []).append(s)
summary = []
for (c, b, subj), ss in groups.items():
    pair = sorted(allowed[(b, subj)])
    cnt = collections.Counter(s['new'] for s in ss)
    summary.append([c, b, subj, f'{pair[0]}-{pair[1]}', len(ss), cnt[pair[0]], cnt[pair[1]],
                    adjacent_same(ss, 'old'), adjacent_same(ss, 'new'), sum(1 for s in ss if s['old'] != s['new'])])
summary.append(['TOTAL', '', '', '', len(students), '', '', before, after, sum(1 for s in students if s['old'] != s['new'])])
sheet('summary', ['center', 'batch', 'subject', 'allowed sets', 'students', 'first set', 'second set',
                  'neighbours same set (before)', 'neighbours same set (after)', 'students whose set changed'], summary,
      [9, 7, 8, 12, 9, 9, 10, 26, 25, 24])
sheet('students in seat order', ['center', 'batch', 'seat no / student_id', 'name', 'subject', 'subjectsId', 'old qset', 'new qset', 'changed'],
      [[s['center'], s['batch'], s['seat'], s['name'], s['subject'], s['subjectsId'], s['old'], s['new'], 'yes' if s['old'] != s['new'] else '']
       for s in order], [9, 7, 18, 32, 8, 9, 8, 8, 8])
bp = collections.defaultdict(collections.Counter)
for s in students:
    bp[(s['batch'], s['subject'])][s['new']] += 1
sheet('batch x subject x set', ['batch', 'subject', 'set', 'students'],
      [[b, subj, q, n] for (b, subj), cnt in sorted(bp.items()) for q, n in sorted(cnt.items())], [7, 8, 6, 9])
rep.save(REPORT)

print(f'students {len(students)} | qset cells rewritten {changed} | changed sets {sum(1 for s in students if s["old"] != s["new"])}')
print(f'neighbours with the same set: before {before}, after {after}')
print(f'student_id values still present after save: {ids_kept}/{len(students)}')
print(f'backup: {backup}\nreport: {REPORT}')
