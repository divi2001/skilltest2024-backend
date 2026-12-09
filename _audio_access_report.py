"""Can every student of a department get the proper audio? Follows the exam's own lookup (controllers/student_exam.js getaudios):
student -> subjectsdb (department's examType) -> audiodb (subject + qset + department, first row), then downloads every linked
file, decodes it, and checks its length and the spoken speed announcement (from the AI transcription report, when present).
Read-only. Usage: python _audio_access_report.py <departmentId>
Report: C:/Users/Tanuj/Downloads/reports/dept<id>_audio_access_report.xlsx
"""
import io
import os
import re
import sys
import json
import collections
import requests
import mysql.connector
import openpyxl
import dotenv
from pydub import AudioSegment
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

HERE = os.path.dirname(os.path.abspath(__file__))
dotenv.load_dotenv(os.path.join(HERE, '.env'))
DEPT = int(sys.argv[1])
OUT = f'C:/Users/Tanuj/Downloads/reports/dept{DEPT}_audio_access_report.xlsx'
TRANSCRIPTS = os.path.join(HERE, f'audio_transcription_report_dept{DEPT}.xlsx')
MOCK_SUBJECTS = (40, 41)   # mock audio is copied from an older department, so its file names do not follow <dept>_<subject>_<qset>
SPOKEN_SPEED = {80: ('80', 'ऐंशी', 'आइशी', 'ऐशी'), 100: ('100', 'शंभर', 'शंबर'), 120: ('120', 'एकशे', 'एक्षे')}

# ---------- database ----------
conn = mysql.connector.connect(host=os.getenv('DB_HOST').strip('"'), port=int(os.getenv('DB_PORT', 3306)), user=os.getenv('DB_USER'),
                               password=os.getenv('DB_PASSWORD'), database=os.getenv('DB_DATABASE'), charset='utf8mb4')
cur = conn.cursor(dictionary=True)
cur.execute('SELECT examType FROM departmentdb WHERE departmentId = %s', (DEPT,))
exam_type = (cur.fetchone() or {}).get('examType') or 'GCC'
cur.execute("""SELECT student_id, fullname, center, batchNo, DATE_FORMAT(batchdate, '%%Y-%%m-%%d') batchdate, start_time, subjectsId, qset
               FROM students WHERE departmentId = %s ORDER BY center, batchNo, student_id""", (DEPT,))
students = cur.fetchall()
cur.execute('SELECT subjectId, subject_name FROM subjectsdb WHERE examType = %s ORDER BY subjectId', (exam_type,))
subject_name = {}
for r in cur.fetchall():
    subject_name.setdefault(r['subjectId'], r['subject_name'])
cur.execute('SELECT * FROM audiodb WHERE departmentId = %s ORDER BY id', (DEPT,))
audio_rows = collections.defaultdict(list)
for r in cur.fetchall():
    audio_rows[(r['subjectId'], r['qset'])].append(r)
conn.close()


def subject_of(s):
    """Same as getaudios: subjectsId may be JSON (first element of a list) or a plain number."""
    try:
        v = json.loads(str(s['subjectsId']))
    except ValueError:
        v = s['subjectsId']
    return int(v[0] if isinstance(v, list) else v)


# ---------- audio files ----------
files = {}
def check_file(url):
    """Download once, decode, return http status / size / length (seconds) / problem."""
    if url not in files:
        f = {'file': url.split('/')[-1], 'http': '', 'size_kb': '', 'length': None, 'problem': ''}
        try:
            r = requests.get(url, timeout=120)
            f['http'] = r.status_code
            if r.status_code != 200:
                f['problem'] = f'HTTP {r.status_code}'
            else:
                f['size_kb'] = round(len(r.content) / 1024)
                f['length'] = len(AudioSegment.from_file(io.BytesIO(r.content), format='mp3')) / 1000
        except Exception as e:
            f['problem'] = f'cannot download/play: {str(e)[:60]}'
        files[url] = f
        print(f"  {f['file']}: {f['problem'] or mmss(f['length'])}")
    return files[url]

def mmss(sec):
    return '' if sec is None else f'{int(round(sec)) // 60}:{int(round(sec)) % 60:02d}'

transcript = {}
if os.path.exists(TRANSCRIPTS):
    ws = openpyxl.load_workbook(TRANSCRIPTS, read_only=True).active
    rows = list(ws.iter_rows(values_only=True))
    h = rows[0]
    for r in rows[1:]:
        d = dict(zip(h, r))
        transcript[(d['subjectId'], d['qset'])] = d.get('passage1_transcription') or ''

def announcement(subj, qset, name):
    """First words of passage A as heard by the AI, and whether they state the subject's speed."""
    text = transcript.get((subj, qset))
    m = re.search(r'(\d+)\s*wpm', name or '')
    if text is None or not m:
        return '', ''
    head = re.sub(r'\s+', ' ', text[:70]).strip()
    tokens = SPOKEN_SPEED.get(int(m.group(1)), ())
    return head, ('yes' if any(t in text[:80] for t in tokens) else 'NO')


# ---------- check every subject + qset the students use ----------
combos = collections.OrderedDict()
for s in students:
    s['subject'] = subject_of(s)
    combos.setdefault((s['subject'], s['qset']), []).append(s)

print(f'department {DEPT} ({exam_type}): {len(students)} students, {len(combos)} subject + qset combinations')
summary = []
status_of = {}
for (subj, qset), group in sorted(combos.items()):
    problems, name = [], subject_name.get(subj)
    a = t = b = None
    if not name:
        problems.append(f'subject {subj} not in subjectsdb for {exam_type} (exam shows "Subject not found")')
    rows = audio_rows.get((subj, qset), [])
    if not rows:
        problems.append('no audiodb row (exam shows "audio not found")')
    else:
        if len(rows) > 1:
            problems.append(f'{len(rows)} audiodb rows, the exam uses the first (id {rows[0]["id"]})')
        row = rows[0]
        for key, label in (('passage1', 'passage A'), ('testaudio', 'trial')):
            if not row[key]:
                problems.append(f'no {label} link')
                continue
            f = check_file(row[key])
            if f['problem']:
                problems.append(f'{label} {f["file"]}: {f["problem"]}')
            if subj not in MOCK_SUBJECTS:
                want = f'{DEPT}_{subj}_{qset}{"A" if key == "passage1" else "T"}.mp3'
                if f['file'] != want:
                    problems.append(f'{label} file is {f["file"]}, expected {want}')
            if key == 'passage1':
                a = f
            else:
                t = f
        if exam_type == 'SKILL' and row['passage2']:
            problems.append('single-passage exam but a passage B link is set')
        elif exam_type != 'SKILL':
            if not row['passage2']:
                problems.append('no passage B link')
            else:
                b = check_file(row['passage2'])
                if b['problem']:
                    problems.append(f'passage B {b["file"]}: {b["problem"]}')
        if a and t and a['length'] and t['length'] and (a['length'] <= t['length'] or a['length'] < 120):
            problems.append(f'passage A only {mmss(a["length"])} (trial {mmss(t["length"])}): wrong file?')
    heard, matches = announcement(subj, qset, name)
    if matches == 'NO':
        problems.append(f'passage A announcement does not state the subject speed: "{heard[:40]}"')
    status = 'OK' if not problems else 'PROBLEM'
    status_of[(subj, qset)] = (status, '; '.join(problems))
    summary.append([subj, name, qset, len(group), ', '.join(str(x) for x in sorted({s['batchNo'] for s in group})),
                    a and a['file'], a and a['size_kb'], a and mmss(a['length']),
                    t and t['file'], t and mmss(t['length']),
                    'not used (single passage)' if exam_type == 'SKILL' else (b and f'{b["file"]} {mmss(b["length"])}'),
                    heard, matches, status, '; '.join(problems)])

# ---------- report ----------
wb = openpyxl.Workbook()
wb.remove(wb.active)
bold, head_fill, bad_fill = Font(bold=True), PatternFill('solid', fgColor='DDEBF7'), PatternFill('solid', fgColor='F8CBAD')

def sheet(title, header, data, widths, status_col=None):
    ws = wb.create_sheet(title)
    ws.append(header)
    for row in data:
        ws.append(row)
        if status_col is not None and row[status_col] != 'OK':
            for c in ws[ws.max_row]:
                c.fill = bad_fill
    for c in ws[1]:
        c.font, c.fill = bold, head_fill
    ws.freeze_panes = 'A2'
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w

sheet('subject x qset', ['subject', 'subject name', 'qset', 'students', 'batches', 'passage A file', 'A size KB', 'A length',
                         'trial file', 'trial length', 'passage B', 'passage A starts with (AI)', 'speed stated', 'status', 'problems'],
      summary, [8, 28, 6, 9, 16, 16, 10, 9, 16, 11, 22, 50, 12, 10, 60], status_col=13)

by_batch = collections.OrderedDict()
for s in students:
    k = (s['batchNo'], s['batchdate'], str(s['start_time']), s['center'])
    st = by_batch.setdefault(k, collections.Counter())
    st['students'] += 1
    st['ok'] += status_of[(s['subject'], s['qset'])][0] == 'OK'
sheet('batch x center', ['batch', 'date', 'start', 'center', 'students', 'audio OK', 'audio problem', 'status'],
      [[b, d, st, c, n['students'], n['ok'], n['students'] - n['ok'], 'OK' if n['ok'] == n['students'] else 'PROBLEM']
       for (b, d, st, c), n in sorted(by_batch.items())], [7, 12, 10, 9, 9, 9, 13, 10], status_col=7)

sheet('students', ['student_id', 'name', 'center', 'batch', 'date', 'start', 'subject', 'qset', 'passage A file', 'trial file', 'status', 'problems'],
      [[str(s['student_id']), s['fullname'], s['center'], s['batchNo'], s['batchdate'], str(s['start_time']), s['subject'], s['qset'],
        audio_rows[(s['subject'], s['qset'])][0]['code_a'] if audio_rows.get((s['subject'], s['qset'])) else '',
        audio_rows[(s['subject'], s['qset'])][0]['code_t'] if audio_rows.get((s['subject'], s['qset'])) else '',
        *status_of[(s['subject'], s['qset'])]] for s in students],
      [15, 32, 9, 7, 12, 10, 8, 6, 16, 16, 10, 60], status_col=10)

os.makedirs(os.path.dirname(OUT), exist_ok=True)
wb.save(OUT)
bad = sum(1 for s in students if status_of[(s['subject'], s['qset'])][0] != 'OK')
print(f'\nstudents with working audio: {len(students) - bad}/{len(students)} | combinations OK: '
      f'{sum(1 for v in status_of.values() if v[0] == "OK")}/{len(status_of)} | files checked: {len(files)}')
for k, (st, p) in status_of.items():
    if st != 'OK':
        print(f'  subject {k[0]} qset {k[1]}: {p}')
print('report ->', OUT)
