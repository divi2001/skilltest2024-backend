"""
Audio Speed / Subject / QSet verification for dept 17, batches 101-104.
=======================================================================
Batches 101-104 -> English Shorthand subjects 50-55 (60/80/100/120/130/140 wpm),
qsets 1 & 2. The .NET frontend plays these audios at NATIVE speed, so the real
dictation speed = (words dictated) / (audio duration in minutes).

Word counts come from the existing transcription report; this script adds the
missing piece — audio DURATION — by downloading each audio and measuring it,
then computes actual wpm and compares it to the labeled wpm.
"""
import os, re, io, sys, requests, tempfile, warnings
warnings.filterwarnings("ignore")
from pydub import AudioSegment
import openpyxl

os.chdir(os.path.dirname(os.path.abspath(__file__)))
REPORT = "audio_transcription_report_dept17.xlsx"
SUBJECTS = {50, 51, 52, 53, 54, 55}   # English Shorthand 60..140 wpm (batches 101-104)

# ---- load the transcription report ----
wb = openpyxl.load_workbook(REPORT)
ws = wb.active
H = {c.value: i for i, c in enumerate(ws[1])}

def wc(s):
    return len(s.split()) if s and str(s).strip() else 0

def declared_wpm(name):
    m = re.search(r"(\d+)\s*wpm", str(name or ""), re.I)
    return int(m.group(1)) if m else None

def duration_sec(url):
    if not url or not str(url).strip():
        return None
    try:
        r = requests.get(url.strip(), timeout=90); r.raise_for_status()
        fmt = "mp3" if ".mp3" in url.lower() else ("wav" if ".wav" in url.lower() else None)
        seg = AudioSegment.from_file(io.BytesIO(r.content), format=fmt) if fmt else AudioSegment.from_file(io.BytesIO(r.content))
        return len(seg) / 1000.0
    except Exception as e:
        print(f"    ! duration failed: {str(e)[:60]}")
        return None

rows = []
for row in ws.iter_rows(min_row=2, values_only=True):
    rec = {k: row[i] for k, i in H.items()}
    if rec.get("subjectId") not in SUBJECTS:
        continue
    rows.append(rec)

rows.sort(key=lambda r: (r["subjectId"], r["qset"]))
print(f"Report: {REPORT}")
print(f"Combos to check (subjects {sorted(SUBJECTS)}): {len(rows)}\n")

results = []
for rec in rows:
    subj = rec.get("subject_name")
    dwpm = declared_wpm(subj)
    sid, qs = rec["subjectId"], rec["qset"]
    print(f"[subj {sid} qset {qs}] {subj}  (declared {dwpm} wpm)")

    # audio_field -> (identifier, transcription col, reference-text col)
    parts = [
        ("passage1", "Passage A", "passage1_transcription", "textPassageA"),
        ("passage2", "Passage B", "passage2_transcription", "textPassageB"),
        ("testaudio", "Trial",    "testaudio_transcription", None),
    ]
    for url_col, label, trans_col, text_col in parts:
        url = rec.get(url_col)
        dur = duration_sec(url)
        twords = wc(rec.get(trans_col))
        rwords = wc(rec.get(text_col)) if text_col else 0
        wpm_t = (twords / (dur / 60.0)) if dur else None
        wpm_r = (rwords / (dur / 60.0)) if (dur and rwords) else None

        verdict = ""
        if label != "Trial" and dwpm and wpm_t:
            ratio = wpm_t / dwpm
            verdict = "OK" if 0.80 <= ratio <= 1.20 else f"CHECK ({ratio:.2f}x)"
        dstr = f"{dur:6.1f}s" if dur else "  n/a "
        wtstr = f"{wpm_t:5.1f}" if wpm_t else "  n/a"
        wrstr = f"{wpm_r:5.1f}" if wpm_r else "  n/a"
        print(f"    {label:<10} dur={dstr}  transWords={twords:<4} refWords={rwords:<4}  wpm(trans)={wtstr}  wpm(ref)={wrstr}  {verdict}")

        results.append(dict(subjectId=sid, qset=qs, subject=subj, declared_wpm=dwpm,
                            audio=label, url=url, duration_s=round(dur, 1) if dur else None,
                            trans_words=twords, ref_words=rwords,
                            wpm_trans=round(wpm_t, 1) if wpm_t else None,
                            wpm_ref=round(wpm_r, 1) if wpm_r else None,
                            verdict=verdict))
    print()

# ---- duplicate-passage detection across qsets (same subject) ----
print("Duplicate-passage check (same transcription text reused across qsets):")
from collections import defaultdict
seen = defaultdict(list)
for rec in rows:
    for col, label in [("passage1_transcription", "PassageA"), ("passage2_transcription", "PassageB")]:
        t = (rec.get(col) or "").strip()
        if t:
            seen[t[:120]].append(f"subj{rec['subjectId']}/qset{rec['qset']}/{label}")
dupes = {k: v for k, v in seen.items() if len(v) > 1}
if dupes:
    for k, v in dupes.items():
        print(f"  DUPLICATE across: {', '.join(v)}")
else:
    print("  none — every qset/passage has distinct dictation text")

# ---- write xlsx ----
out = openpyxl.Workbook(); o = out.active; o.title = "AudioSpeed 101-104"
cols = ["subjectId","qset","subject","declared_wpm","audio","duration_s","trans_words","ref_words","wpm_trans","wpm_ref","verdict","url"]
o.append(cols)
for r in results:
    o.append([r.get(c) for c in cols])
from openpyxl.styles import Font, PatternFill
for c in o[1]:
    c.font = Font(bold=True, color="FFFFFF"); c.fill = PatternFill("solid", fgColor="4472C4")
o.freeze_panes = "A2"
outpath = "audio_speed_check_dept17_batch101-104.xlsx"
out.save(outpath)
print(f"\nSaved: {outpath}")
