# Batch scheduling and qset optimisation (recruitment skill tests)

How the DMER 2026 skill-test schedule was built, so the next exam can be scheduled the same way.
It covers the rules, the optimiser, the commands to rerun it, and how the students table is generated.

All scripts are in this folder (`skilltest2024-backend/scheduling/`). The loader is `skilltest2024-backend/_load_dmer.js`.

---

## 1. Inputs

| Input | DMER 2026 example | Notes |
|---|---|---|
| Candidate sheet | `TENO_SKILL_TEST_DATA_FORMAT_V2_15_04_2025 (2) (002).xlsx`, tab **Combined** | One row per **paper**. Needed columns: `Sr. No`, `Application No`, `Registration Number`, `Roll No.`, `Name`, `Mother Name`, `GENDER`, `disability`, `name_of_the_post`, `Subject` (E100 / E120 / M100 / M120) |
| Photos and signatures | `dept18-19data/processed/DMER/photos/<Application No>.jpg` and `.../signs/` | Cropped and cleaned beforehand; base64 must stay under 32,000 characters (Excel cell limit) |
| Centers | 2 centers: **160 PCs** and **100 PCs** | `pc_count` = PCs; `max_pc` = PCs + 10% (registration allowance) |
| Days | 4 days, at most **4 batches a day** | |

A **candidate** is one `Registration Number`. A candidate who applied for two posts has two rows, so **two papers** (DMER: Higher Grade 120 wpm + Lower Grade 100 wpm).

Subject codes (`subjectsdb`, examType `SKILL`): **E100 = 52, E120 = 53, M100 = 62, M120 = 63**.

DMER 2026 counts (run `count_groups.py` to get them for a new sheet):

| Group | Candidates | Papers |
|---|---|---|
| E100 only | 734 | 734 |
| E120 only | 80 | 80 |
| M100 only | 1,168 | 1,168 |
| M120 only | 159 | 159 |
| E100 + E120 | 198 | 396 |
| M100 + M120 | 418 | 836 |
| M100 + E120 | 18 | 36 |
| E100 + M120 | 7 | 14 |
| **Total** | **2,782** | **3,423** |

---

## 2. Rules (agreed for DMER 2026)

1. **Seats:** a batch never seats more than the PCs (160 + 100 = 260). Each candidate is placed at one center; centers are filled in proportion to their PCs.
2. **Two-paper candidates:** both papers at the **same center**, on the **same day**, in **different batches**.
3. **Qsets:**
   - each subject numbers its own qsets from 1 (E100 1, 2, 3 … independent of M100 1, 2, 3 …);
   - a **qset pair** (two passages that alternate seat by seat, so neighbours differ) is used in **at most 2 consecutive batches of one day**;
   - a qset is **never reused** in another batch pair or on another day.
   So every 2 batches of a subject cost 2 recordings. **Recordings** = number of (subject, qset) audio sets to record.
4. **Batch length:** 100 wpm batch 105 min; a batch with any 120 wpm paper 120 min. Day starts 09:00, 30 min gap, reporting 45 min before the start.
5. **Goal:** fewest recordings first, then the secondary goal chosen for the exam (see section 4).

Rules that were tried and replaced (kept here so the numbers below make sense):

| Earlier rule | Recordings | Why it changed |
|---|---|---|
| One qset pair per subject per day (all 4 batches share it) | 16 (proven minimum) | A passage would be used in up to 4 batches; tightened to 3, then 2 |
| Qset pair per half-day (fixed x01–x02 / x03–x04) | 20 (18 with 286 seats) | Replaced by "any 2 consecutive batches" |
| Qset pair in at most 3 batches of a day | 16 at ≤ 240 seats | Tightened to 2 batches |

---

## 3. The optimiser (integer programme)

`dmer_milp.py` holds the model; the other `dmer_milp_*.py` scripts add different secondary goals. Solver: SciPy `milp` (HiGHS).

16 batch slots (4 days × 4). Variables:

| Variable | Meaning |
|---|---|
| `x[s, b]` | single-paper candidates of subject `s` in batch `b` |
| `y[g, b1, b2]` | two-paper candidates of group `g`: first subject in `b1`, second in `b2` (same day, `b1 ≠ b2`) |
| `u[s, b]` | 1 if subject `s` sits in batch `b` |
| `k[s, d]` | qset pairs subject `s` needs on day `d`; constraint `Σ u[s, b over day d] ≤ 2·k[s, d]` |

Constraints: every candidate placed once; seats per batch ≤ cap; `u` = 1 wherever a subject has papers.
Objective: minimise `2 · Σ k` (recordings).

Why 18 is the floor under the 2-batch rule (DMER numbers): M100 has 1,604 papers, so it needs ≥ 7 batches at 260 seats, which means 4 pairs (8 qsets). E100 needs 4 batches (2 pairs, 4 qsets), E120 2 batches (1 pair, 2 qsets) and M120 3 batches (2 pairs, 4 qsets). Fewer than 18 is impossible even at 268–275 seats, because the M100 + M120 and M100 + E120 candidates tie M100 to other subjects' days.

### Scripts

| Script | What it does | Example |
|---|---|---|
| `count_groups.py` | Counts singles and two-paper groups from the sheet; paste into `SINGLES` / `PAIRS` in `dmer_milp.py` | `python count_groups.py "<sheet>.xlsx"` |
| `dmer_milp.py` | Fewest recordings for a seat limit | `python dmer_milp.py 240 260` |
| `dmer_milp_batches.py` | Fewest recordings, then fewest batches, for several seat limits | `python dmer_milp_batches.py 237 245 260` |
| `dmer_milp_balance.py` | Keeps the fewest recordings and makes batches as even as possible; writes `dmer_milp_solution.json` | `python dmer_milp_balance.py 260 18` |
| `dmer_milp_cap.py` | Same, with a fixed number of batches | `python dmer_milp_cap.py 245 18 14 sol.json` |
| `dmer_milp_full.py` | Days 1–3 completely full (every batch = cap), the rest on day 4 | `python dmer_milp_full.py 260 sol.json` |
| `dmer_milp_early.py` | **Finish each subject as early as possible** (minimise the sum of each subject's last batch), batches used from day 1 with no gaps, each subject's batches consecutive inside a day | `python dmer_milp_early.py 260 15 18 sol.json` |
| `dmer_schedule_milp.py` | Turns a solution into the real student-wise schedule: picks the candidates, centers, qsets (alternating seat by seat), timings, and runs every check | `python dmer_schedule_milp.py "<sheet>.xlsx" sol.json out.xlsx [--keep-order] [--swap 203:204]` |
| `dmer_qset_search.py`, `dmer_qset_search3.py` | Exhaustive check of the older per-day qset rule (one pair per day; and at most 3 batches per pair) | |

`--keep-order` keeps the optimiser's day and batch order; use it with `dmer_milp_early.py`, where the order is the point. Without it the builder puts full days first, then English, and orders batches inside a day so each subject's qset pair lands on consecutive batches.
`--swap A:B` exchanges two batches of the same day afterwards (DMER: `--swap 203:204` moved the 64-student batch to the end of day 2); every check is rerun after the swap.

---

## 4. Plans compared (DMER 2026)

| Plan | Seats/batch | Recordings | Batches | Spare PCs per batch | File |
|---|---|---|---|---|---|
| Balanced | ≤ 237 | 18 | 15 | ≥ 14 + 9 | `Downloads/DMER_batch_schedule.xlsx` |
| Balanced | ≤ 245 | 18 | 14 | 9 + 6 | `Downloads/DMER_batch_schedule_245.xlsx` |
| Days 1–3 full | 260 | 18 | 14 | 0 (day 4: 260 + 43) | `Downloads/DMER_batch_schedule_260.xlsx` |
| **Earliest finish (chosen)** | **260** | **18** | **14** | **0 in most batches** | **`Downloads/DMER_batch_schedule_early.xlsx`** |
| Earliest finish, more recordings | 260 | 22 | 14 | 0 | E100 ends 201, M120 ends 301 |

Chosen plan: each subject finishes as early as possible.

| Subject | Last paper written |
|---|---|
| E120 | day 1, batch 102 (13:30) |
| E100 | day 2, batch 202 (13:00) |
| M120 | day 3, batch 302 (13:30) |
| M100 | day 4, batch 402 (13:00) |

| Day | Batch | Time | Papers (qsets) | Seats |
|---|---|---|---|---|
| 1 | 101 | 09:00–11:00 | E120 1–2 | 239 |
| 1 | 102 | 11:30–13:30 | E120 1–2, M100 1–2 | 260 |
| 1 | 103 | 14:00–15:45 | E100 1–2, M100 1–2 | 260 |
| 1 | 104 | 16:15–18:00 | E100 1–2 | 260 |
| 2 | 201 | 09:00–10:45 | E100 3–4 | 260 |
| 2 | 202 | 11:15–13:00 | E100 3–4 | 260 |
| 2 | 203 | 13:30–15:15 | M100 3–4 | 260 |
| 2 | 204 | 15:45–17:45 | M120 1–2 | 64 |
| 3 | 301 | 09:00–11:00 | M120 3–4 | 260 |
| 3 | 302 | 11:30–13:30 | M120 3–4 | 260 |
| 3 | 303 | 14:00–15:45 | M100 5–6 | 260 |
| 3 | 304 | 16:15–18:00 | M100 5–6 | 260 |
| 4 | 401 | 09:00–10:45 | M100 7–8 | 260 |
| 4 | 402 | 11:15–13:00 | M100 7–8 | 260 |

Batches 203 and 204 were swapped after optimising (`--swap 203:204`) so the small batch runs last on day 2.
Its optimiser solution is saved as `dmer_solution_early_260.json` (and the balanced 237 one as `dmer_solution_balanced_237.json`). Rebuilding from the saved JSON gives the same batch plan; rerunning the optimiser may give a different but equally good one.

Known trade-off: almost every batch is full, so there are no spare PCs; 299 two-paper candidates wait about 5 hours between papers (09:00 and 16:15). Both can be improved at the cost of an extra batch or a different order.

---

## 5. Recreate step by step

Prerequisites: Python with `scipy` and `openpyxl`; Node modules of `skilltest2024-backend` (`xlsx`, `mysql2`).

```bash
cd skilltest2024-backend/scheduling

# 1. counts from the new candidate sheet -> paste into SINGLES / PAIRS in dmer_milp.py
#    (also set DAYS, PER_DAY there if the exam has a different number of days or batches)
python count_groups.py "C:/Users/Tanuj/Downloads/<candidate sheet>.xlsx"

# 2. fewest recordings for the seat limit (and how many batches it needs)
python dmer_milp_batches.py 240 260

# 3. pick the plan: e.g. earliest finish at 260 seats, up to 15 batches, 18 recordings
python dmer_milp_early.py 260 15 18 solution.json

# 4. student-wise schedule (centers, qsets, timings, checks)
python dmer_schedule_milp.py "C:/Users/Tanuj/Downloads/<candidate sheet>.xlsx" solution.json \
       "C:/Users/Tanuj/Downloads/<EXAM>_batch_schedule.xlsx" --keep-order [--swap 203:204]
#    -> must print "problems: none"

# 5. students table and all other tables (Excel only, no DB writes)
cd ..
node _load_dmer.js            # set SCHEDULE_XLSX, CENTERS, BATCH_DATES, DEPT at the top first
```

If the subjects change (e.g. 80 wpm papers), update `SUBJECT_ID`, `SLOT_MIN` and `RANK` in `dmer_schedule_milp.py` and the pair names in `PAIR_SUBJECTS` (they must match the `PAIRS` keys).

---

## 6. Students table and IDs (`_load_dmer.js`)

1. Read the schedule (`students` and `batchdb` tabs of the schedule workbook).
2. **Sort** all papers by **exam center code**, then **subject code**, then **full name A→Z** (application number breaks ties).
3. **student_id** = **center code (6 digits) + subject code (2 digits) + 4-digit sequence**; the sequence restarts at 0001 for each center + subject. Example: `211951520001` (center 211951, subject 52, first E100 name A→Z).
   A two-paper candidate gets two IDs and two passwords, one per paper.
4. **password**: 6 random digits; stored encrypted (`config/encrypt.js`) in the database, plain in the Excel for the team.
5. Fixed columns: `courseId` 11, `IsShorthand` 1, `IsTypewriting` 0, `batch_year` `skill_2026_dmer`, `photo` = `<Application No>.jpg`, `base64` / `sign_base64` from the processed photos and signs, `disability` 1/0, `mothername`, `day`, `qset`, `departmentId` 19.
6. Other tables in the same workbook:

| Tab | Content |
|---|---|
| `departmentdb` | dept 19, examType SKILL, password `DMER@2026` (encrypted on load), status 0 until ready |
| `examcenterdb` | each center with `centerpass` (`NNNN#NNN`), `pc_count`, `max_pc` (= +10%) |
| `batchdb` | batchNo, batchdate, reporting/start/end time, batchstatus 0 |
| `controllerdb` | one row per center × batch, 6-digit controller password |
| `audiodb` | one row per subject + qset: `19_<subject>_<qset>A/B/T.mp3`, full S3 URL in `passage1/passage2/testaudio` |
| `logins` | student list without images, in ID order, with application / registration / roll numbers and post, for sharing |

7. Checks the loader runs before writing anything: unique IDs, images under the cell limit, two-paper rule (same center, same day, different batches), seats ≤ PCs per center and batch.
8. `node _load_dmer.js --commit` inserts everything in one transaction into the live DB (`skilmar26`, per `.env`). It refuses to run while center codes or dates are placeholders, or if the department, batches or student IDs already exist.

Passwords are random, so every run of the loader produces new ones; after the Excel has been shared, load from that run (do not rerun).

---

## 7. Checks to repeat for any new schedule

- `problems: none` from `dmer_schedule_milp.py`: centers, days, batches of two-paper candidates; seats per center and batch; each qset in ≤ 2 consecutive batches of one day; no qset on two days.
- Every paper has a photo and a signature file.
- Recordings list (`audio needed` tab) matches what the audio team records; upload names `<dept>_<subject>_<qset>A/B/T.mp3`.
- After loading: every student has an `audiodb` row for its subject + qset, and every center has a controller password for each of its batches.

---

## 8. Still open for DMER 2026

- Centers: **211951** (160 PCs) and **211952** (100 PCs), department **19** — set; center **names and addresses** still to fill.
- Output: `Downloads/reports/DMER_dept19_import.xlsx`.
- The **4 exam dates** (`batchdate`).
- **S3 audio folder** (guessed `audio_dmer26/`) and the 18 recordings.
- Department name and password confirmation.
