// One-off loader for the December 2026 skill tests:
//   DMER (department 19, centres 211951 + 211952) and MJP (department 21, centre 212151).
// Source: DMER_MJP_Dec2026_v7/DMER MJP Combined v7_with_photos.xlsx (students with photos/signs, batchdb, examcenterdb).
// Department rows (name, exam title, login_id, password, logo, status) are copied from the checking DB, where they were set up.
//   node _load_dmer_mjp.js          -> build the Excel files only (no DB writes)
//   node _load_dmer_mjp.js --commit -> also insert into DB_DATABASE (one transaction)
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const moment = require('moment');
const { decrypt, encrypt } = require('./config/encrypt');

const SRC_XLSX = 'C:/freelancer/kk exams software/DMER_MJP_Dec2026_v7/DMER MJP Combined v7_with_photos.xlsx';
const OUT = {
    19: 'C:/Users/Tanuj/Downloads/reports/DMER_dept19_import.xlsx',
    21: 'C:/Users/Tanuj/Downloads/reports/MJP_dept21_import.xlsx',
};
const AUDIO_BASE = 'https://shorthand2026.s3.ap-south-1.amazonaws.com/audio_dec26/';   // December passages: not uploaded yet
const CHECKING_ENV = path.join(__dirname, '.env.checking');
const DEPTS = [19, 21];
const CENTERS = { 211951: 19, 211952: 19, 212151: 21 };
// max_pc caps PC registration (controllers/examcenter.js). The sheet says 110 for 211952, which seats 190 per batch (pc_count 200).
const MAX_PC_OVERRIDE = { 211952: 210 };
const SAME_LAB = [211951, 212151];          // NetQuiz: one lab, two centre codes
const SUBJECTS = [52, 53, 62, 63];
const MOCK_PER_SUBJECT = 100;               // mock IDs: center*1000 + 001..100 (subject 40), 101..200 (subject 41)
const MOCK_AUDIO_FROM_DEPT = 16;            // reuse NMC's mock audio rows (subjects 40, 41)
const COMMIT = process.argv.includes('--commit');

const digits = n => Array.from({ length: n }, () => crypto.randomInt(1, 10)).join('');
const pad = n => String(n).padStart(2, '0');
const hms = v => {
    if (typeof v === 'number') {
        const p = XLSX.SSF.parse_date_code(v);
        return `${pad(p.H)}:${pad(p.M)}:${pad(p.S)}`;
    }
    const t = moment(String(v).trim(), ['HH:mm:ss', 'HH:mm', 'hh:mm A', 'h:mm A'], true);
    if (!t.isValid()) throw new Error('Bad time: ' + v);
    return t.format('HH:mm:ss');
};
const ymd = v => {
    if (typeof v === 'number') {
        const p = XLSX.SSF.parse_date_code(v);
        return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    }
    const d = moment(String(v).trim(), ['YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DD', 'DD-MMM-YYYY', 'D-MMM-YYYY', 'M/D/YY', 'M/D/YYYY'], true);
    if (!d.isValid()) throw new Error('Bad date: ' + v);
    return d.format('YYYY-MM-DD');
};
const dayOf = batchNo => (batchNo === 100 ? 1 : Math.floor(batchNo / 100));
const groupBy = (xs, f) => xs.reduce((m, x) => { const k = f(x); (m[k] = m[k] || []).push(x); return m; }, {});

(async () => {
    // ---- department rows, as set up in the checking DB ------------------------------------
    const C = require('dotenv').parse(fs.readFileSync(CHECKING_ENV));
    const chk = await mysql.createConnection({ host: C.DB_HOST.replace(/"/g, ''), port: C.DB_PORT || 3306, user: C.DB_USER,
        password: C.DB_PASSWORD, database: C.DB_DATABASE });
    const [deptRows] = await chk.query(`SELECT departmentId, login_id, examType, departmentName, departmentExam, departmentPassword, logo, departmentStatus
                                        FROM departmentdb WHERE departmentId IN (?) ORDER BY departmentId`, [DEPTS]);
    await chk.end();
    if (deptRows.length !== DEPTS.length) throw new Error(`checking DB has ${deptRows.length} of departments ${DEPTS}`);
    const depts = {};
    for (const d of deptRows) {
        if (!d.logo) throw new Error(`department ${d.departmentId} has no logo in the checking DB`);
        // The checking DB holds some department passwords as typed (not iv:hex), which its login cannot decrypt.
        // Take the plain value either way and store it encrypted on live.
        const stored = String(d.departmentPassword || '').trim();
        if (!stored) throw new Error(`department ${d.departmentId} has no password in the checking DB`);
        const plain = /^[0-9a-f]{32}:[0-9a-f]+$/i.test(stored) ? String(decrypt(stored)) : stored;
        depts[d.departmentId] = { ...d, _password: plain, _passwordWasPlain: plain === stored };
    }

    // ---- source workbook (cached formula results) ------------------------------------------
    const wb = XLSX.readFile(SRC_XLSX);
    const sheet = n => XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: true });
    const src = sheet('students').filter(r => r.student_id);
    const srcBatches = sheet('batchdb').filter(b => b.batchNo && DEPTS.includes(Number(b.departmentId)));
    const srcCenters = sheet('examcenterdb').filter(c => CENTERS[Number(c.center)]);

    const notes = [];
    const batches = srcBatches.map(b => ({
        departmentId: Number(b.departmentId), batchNo: Number(b.batchNo), batchdate: ymd(b.batchdate),
        reporting_time: hms(b.reporting_time), start_time: hms(b.start_time), end_time: hms(b.end_time), batchstatus: 0,
    }));
    for (const dep of DEPTS) {                           // MJP's sheet has no mock batch: use DMER's (same day, same lab)
        if (!batches.some(b => b.departmentId === dep && b.batchNo === 100)) {
            const m = batches.find(b => b.departmentId === 19 && b.batchNo === 100);
            batches.push({ ...m, departmentId: dep });
            notes.push(`dept ${dep}: mock batch 100 added (copy of dept 19's: ${m.batchdate} ${m.start_time})`);
        }
    }
    batches.sort((a, b) => a.departmentId - b.departmentId || a.batchNo - b.batchNo);
    const batchKey = new Map(batches.map(b => [`${b.departmentId}|${b.batchNo}`, b]));
    if (batchKey.size !== batches.length) throw new Error('duplicate batch in batchdb sheet');

    const centers = srcCenters.map(c => {
        const center = Number(c.center);
        const max = MAX_PC_OVERRIDE[center] || Number(c.max_pc);
        if (MAX_PC_OVERRIDE[center]) notes.push(`centre ${center}: max_pc ${c.max_pc} in the sheet -> ${max} (caps PC registration)`);
        return { center, departmentId: CENTERS[center], centerpass: String(c.centerpass).trim(), center_name: String(c.center_name).trim(),
            center_address: String(c.center_address).trim(), pc_count: Number(c.pc_count), max_pc: max };
    });
    if (centers.length !== Object.keys(CENTERS).length) throw new Error('centres missing in examcenterdb sheet');
    if (centers.some(c => Number(String(c.center).slice(2, 4)) !== c.departmentId)) throw new Error('centre code does not carry its department');

    const controllers = [];
    for (const c of centers) {
        for (const b of batches.filter(x => x.departmentId === c.departmentId)) {
            controllers.push({ center: c.center, batchNo: b.batchNo, departmentId: c.departmentId, controller_code: 0, controller_name: '0',
                controller_contact: 0, controller_email: '0', controller_pass: b.batchNo === 100 ? `mock${c.center}` : digits(6), district: 'PUNE' });
        }
    }

    // ---- real students ---------------------------------------------------------------------
    const mismatch = [];
    const students = src.map(r => {
        const dep = Number(r.departmentId);
        const b = batchKey.get(`${dep}|${Number(r.batchNo)}`);
        if (!b) throw new Error(`dept ${dep} batch ${r.batchNo} not in batchdb`);
        if (ymd(r.batchdate) !== b.batchdate || hms(r.reporting_time) !== b.reporting_time || hms(r.start_time) !== b.start_time
            || hms(r.end_time) !== b.end_time) mismatch.push(String(r.student_id));
        return {
            student_id: String(r.student_id).trim(),
            password: digits(6),
            batchNo: b.batchNo,
            batchdate: b.batchdate,
            fullname: String(r.fullname).trim(),
            subjectsId: Number(r.subjectsId),
            courseId: Number(r.courseId) || 11,
            batch_year: String(r.batch_year).trim(),
            photo: String(r.photo).trim(),
            center: Number(r.center),
            reporting_time: b.reporting_time,
            start_time: b.start_time,
            end_time: b.end_time,
            day: dayOf(b.batchNo),
            qset: null,
            base64: String(r.base64 || '').trim(),
            sign_base64: String(r.sign_base64 || '').trim(),
            IsShorthand: 1,
            IsTypewriting: 0,
            departmentId: dep,
            disability: String(r.disability).trim().toLowerCase() === 'yes' ? 1 : 0,
            mothername: r['MOTHER NAME'] ? String(r['MOTHER NAME']).trim() : null,
            _application_no: r.APPLICATION_NUMBER,
            _registration_no: r['Registration Number'],
            _roll_no: r.roll_no,
            _post: r.name_of_the_post,
            _subject: r.Subject,
        };
    });
    if (mismatch.length) throw new Error(`${mismatch.length} students' date/time differ from batchdb, e.g. ${mismatch.slice(0, 5)}`);

    // ---- qsets (scheduling/BATCH_SCHEDULING.md) --------------------------------------------------
    // Per department + subject, qsets count from 1. A pair (q, q+1) covers at most 2 consecutive batches of one day
    // and is never reused. Inside each centre + batch + subject the pair alternates seat by seat (student_id order).
    const pairOf = new Map();
    const qsetPlan = [];
    for (const dep of DEPTS) {
        for (const subj of SUBJECTS) {
            const bs = [...new Set(students.filter(s => s.departmentId === dep && s.subjectsId === subj).map(s => s.batchNo))].sort((a, b) => a - b);
            let q = 1;
            for (let i = 0; i < bs.length;) {
                const group = [bs[i]];
                if (i + 1 < bs.length && bs[i + 1] === bs[i] + 1 && dayOf(bs[i + 1]) === dayOf(bs[i])) group.push(bs[i + 1]);
                group.forEach(b => pairOf.set(`${dep}|${b}|${subj}`, [q, q + 1]));
                qsetPlan.push({ departmentId: dep, subjectId: subj, qsets: `${q}, ${q + 1}`, batches: group.join(' + '), day: dayOf(group[0]),
                    date: batchKey.get(`${dep}|${group[0]}`).batchdate });
                i += group.length;
                q += 2;
            }
        }
    }
    const cbs = groupBy(students, s => `${s.departmentId}|${s.center}|${s.batchNo}|${s.subjectsId}`);
    for (const g of Object.values(cbs)) {
        const pair = pairOf.get(`${g[0].departmentId}|${g[0].batchNo}|${g[0].subjectsId}`);
        g.sort((a, b) => a.student_id.localeCompare(b.student_id)).forEach((s, i) => { s.qset = pair[i % 2]; });
    }

    // ---- mock students (batch 100) ------------------------------------------------------------
    const mocks = [];
    for (const c of centers) {
        const mb = batchKey.get(`${c.departmentId}|100`);
        for (let i = 1; i <= 2 * MOCK_PER_SUBJECT; i++) {
            mocks.push({
                student_id: String(c.center * 1000 + i), password: 'mock123', batchNo: 100, batchdate: mb.batchdate,
                fullname: `Mock Student ${c.center}-${String(i).padStart(3, '0')}`, subjectsId: i <= MOCK_PER_SUBJECT ? 40 : 41,
                courseId: 1, batch_year: '2025', photo: null, center: c.center, reporting_time: mb.reporting_time,
                start_time: mb.start_time, end_time: mb.end_time, day: 1, qset: 1, base64: null, sign_base64: null,
                IsShorthand: 1, IsTypewriting: 0, departmentId: c.departmentId, disability: 0, mothername: null,
            });
        }
    }

    // ---- audiodb: one row per department + subject + qset in use (mock rows are copied at commit) -------
    // SKILL exam = single passage: code_b / audio2 / passage2 stay NULL, as in depts 11-18
    const audioReal = [...new Set(students.map(s => `${s.departmentId}|${s.subjectsId}|${s.qset}`))].map(k => k.split('|').map(Number))
        .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map(([departmentId, subjectId, qset]) => {
            const code = `${departmentId}_${subjectId}_${qset}`;
            return { subjectId, qset, departmentId, examType: depts[departmentId].examType, code_a: `${code}A.mp3`, code_b: null,
                code_t: `${code}T.mp3`, audio1: `${code}A.mp3`, passage1: `${AUDIO_BASE}${code}A.mp3`, audio2: null,
                passage2: null, testaudio: `${AUDIO_BASE}${code}T.mp3` };
        });

    // ---- checks --------------------------------------------------------------------------------
    const all = [...students, ...mocks];
    const ids = new Set(all.map(s => s.student_id));
    if (ids.size !== all.length) throw new Error('duplicate student_id');
    const badId = students.filter(s => !s.student_id.startsWith(`${s.center}${s.subjectsId}`) || s.student_id.length !== 12);
    if (badId.length) throw new Error(`${badId.length} student_ids do not follow centre + subject + sequence`);
    if (students.some(s => CENTERS[s.center] !== s.departmentId)) throw new Error('student centre does not belong to its department');
    if (students.some(s => !SUBJECTS.includes(s.subjectsId) || !s.qset)) throw new Error('unknown subject or missing qset');
    if (students.some(s => !s.base64 || !s.sign_base64)) throw new Error('student without photo or sign');
    if (students.some(s => s.base64.length > 32000 || s.sign_base64.length > 32000)) throw new Error('image exceeds the Excel cell limit');
    // a qset lives in one batch pair: at most 2 consecutive batches of one day
    for (const [k, g] of Object.entries(groupBy(students, s => `${s.departmentId}|${s.subjectsId}|${s.qset}`))) {
        const bs = [...new Set(g.map(s => s.batchNo))].sort((a, b) => a - b);
        if (bs.length > 2 || (bs.length === 2 && (bs[1] !== bs[0] + 1 || dayOf(bs[0]) !== dayOf(bs[1])))) throw new Error(`qset ${k} used in batches ${bs}`);
    }
    // the same person may sit two papers, never in the same batch (same name + mother across both departments)
    for (const g of Object.values(groupBy(students, s => `${s.fullname}|${s.mothername}`))) {
        const slots = g.map(s => `${s.batchdate} ${s.start_time}`);
        if (new Set(slots).size !== slots.length) throw new Error(`same candidate twice in one batch: ${g.map(s => s.student_id)}`);
    }
    const warnings = [];
    const centerOf = Object.fromEntries(centers.map(c => [c.center, c]));
    for (const [k, g] of Object.entries(groupBy(students, s => `${s.center}|${s.batchNo}`))) {
        const c = centerOf[g[0].center];
        if (g.length > c.max_pc) throw new Error(`centre ${k}: ${g.length} students > max_pc ${c.max_pc}`);
        if (g.length > c.pc_count) warnings.push(`centre|batch ${k}: ${g.length} students > ${c.pc_count} PCs (within max_pc ${c.max_pc})`);
    }
    const lab = groupBy(students.filter(s => SAME_LAB.includes(s.center)), s => `${s.batchdate} ${s.start_time}`);
    const labMax = Math.min(...SAME_LAB.map(c => centerOf[c].max_pc)), labPcs = Math.min(...SAME_LAB.map(c => centerOf[c].pc_count));
    for (const [slot, g] of Object.entries(lab)) {
        if (g.length > labMax) throw new Error(`NetQuiz lab ${slot}: ${g.length} students > ${labMax}`);
        if (g.length > labPcs) warnings.push(`NetQuiz lab (${SAME_LAB.join(' + ')}) ${slot}: ${g.length} students > ${labPcs} PCs (within ${labMax})`);
    }

    // ---- Excel per department (plaintext passwords, for the team's records; images stay in v7) ---------
    for (const dep of DEPTS) {
        const d = depts[dep];
        const out = XLSX.utils.book_new();
        const add = (rows, name) => XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(rows), name);
        add([{ departmentId: d.departmentId, login_id: d.login_id, examType: d.examType, departmentName: d.departmentName,
            departmentExam: d.departmentExam, departmentPassword: d._password, departmentStatus: d.departmentStatus }], 'departmentdb');
        add(centers.filter(c => c.departmentId === dep), 'examcenterdb');
        add(batches.filter(b => b.departmentId === dep), 'batchdb');
        add(controllers.filter(c => c.departmentId === dep), 'controllerdb');
        add(qsetPlan.filter(q => q.departmentId === dep), 'qset plan');
        add(audioReal.filter(a => a.departmentId === dep), 'audiodb (real)');
        add(mocks.filter(m => m.departmentId === dep).map(({ base64, sign_base64, ...m }) => m), 'mock students');
        add(students.filter(s => s.departmentId === dep).sort((a, b) => a.student_id.localeCompare(b.student_id)).map(s => ({
            student_id: s.student_id, password: s.password, name: s.fullname, mother: s.mothername, application_no: s._application_no,
            registration_no: s._registration_no, roll_no: s._roll_no, post: s._post, subject: s._subject, subjectsId: s.subjectsId,
            center: s.center, day: s.day, batchNo: s.batchNo, batchdate: s.batchdate, reporting_time: s.reporting_time,
            start_time: s.start_time, end_time: s.end_time, qset: s.qset, disability: s.disability, photo: s.photo,
        })), 'logins');
        XLSX.writeFile(out, OUT[dep]);
        console.log(`Excel written: ${OUT[dep]}`);
    }

    // ---- summary ------------------------------------------------------------------------------
    for (const dep of DEPTS) {
        const d = depts[dep];
        const st = students.filter(s => s.departmentId === dep);
        console.log(`\nDept ${dep} ${d.departmentName} | login_id ${d.login_id} | status ${d.departmentStatus} | logo ${d.logo.length} chars`
            + ` | password ${d._password.length} chars${d._passwordWasPlain ? ' (unencrypted in checking DB)' : ''}`);
        console.log(`  students ${st.length}  mocks ${mocks.filter(m => m.departmentId === dep).length}  batches ${batches.filter(b => b.departmentId === dep).length}`
            + `  controllers ${controllers.filter(c => c.departmentId === dep).length}  audio real ${audioReal.filter(a => a.departmentId === dep).length} (+2 mock)`);
        for (const b of batches.filter(x => x.departmentId === dep)) {
            const bs = st.filter(s => s.batchNo === b.batchNo);
            const byC = Object.entries(groupBy(bs, s => s.center)).map(([c, g]) => `${c}:${g.length}`).join(' ');
            const bySub = Object.entries(groupBy(bs, s => `${s.subjectsId} q${s.qset}`)).sort().map(([k, g]) => `${k}=${g.length}`).join(' ');
            console.log(`  ${b.batchNo} ${b.batchdate} ${b.reporting_time}/${b.start_time}-${b.end_time}  ${bs.length ? `${byC} | ${bySub}` : b.batchNo === 100 ? '(mock)' : '(no students)'}`);
        }
        console.log('  qset plan: ' + qsetPlan.filter(q => q.departmentId === dep).map(q => `${q.subjectId}: q${q.qsets} -> ${q.batches}`).join(' ; '));
    }
    console.log(`\nrecordings needed: ${audioReal.length} (${DEPTS.map(dep => `dept ${dep}: ${audioReal.filter(a => a.departmentId === dep).length}`).join(', ')})`);
    notes.forEach(n => console.log('  NOTE:', n));
    warnings.forEach(w => console.log('  WARNING:', w));

    if (!COMMIT) {
        console.log('\nDry run only (no DB writes). Re-run with --commit to insert.');
        return;
    }

    // ---- insert (single transaction) -------------------------------------------------------------
    const conn = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT || 3306, user: process.env.DB_USER,
        password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, dateStrings: true });
    console.log(`\nConnected to ${process.env.DB_HOST}/${process.env.DB_DATABASE}`);
    try {
        const centerIds = centers.map(c => c.center);
        const [[d]] = await conn.query('SELECT COUNT(*) n FROM departmentdb WHERE departmentId IN (?)', [DEPTS]);
        const [[c]] = await conn.query('SELECT COUNT(*) n FROM examcenterdb WHERE center IN (?)', [centerIds]);
        const [[s]] = await conn.query('SELECT COUNT(*) n FROM students WHERE student_id IN (?) OR departmentId IN (?)', [[...ids], DEPTS]);
        const [[b]] = await conn.query('SELECT COUNT(*) n FROM batchdb WHERE departmentId IN (?)', [DEPTS]);
        const [[k]] = await conn.query('SELECT COUNT(*) n FROM controllerdb WHERE departmentId IN (?) OR center IN (?)', [DEPTS, centerIds]);
        const [[a]] = await conn.query('SELECT COUNT(*) n FROM audiodb WHERE departmentId IN (?)', [DEPTS]);
        if (d.n || c.n || s.n || b.n || k.n || a.n) {
            throw new Error(`Already present — dept:${d.n} centres:${c.n} students:${s.n} batches:${b.n} controllers:${k.n} audio:${a.n}. Aborting.`);
        }
        const [mockAudio] = await conn.query('SELECT * FROM audiodb WHERE departmentId = ? AND subjectId IN (40, 41)', [MOCK_AUDIO_FROM_DEPT]);
        if (mockAudio.length !== 2) throw new Error(`expected 2 mock audio rows in dept ${MOCK_AUDIO_FROM_DEPT}, found ${mockAudio.length}`);

        await conn.beginTransaction();
        for (const dep of DEPTS) {
            const x = depts[dep];
            await conn.query(`INSERT INTO departmentdb (departmentId, login_id, examType, departmentName, departmentExam, departmentPassword, logo, departmentStatus)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [x.departmentId, x.login_id, x.examType, x.departmentName, x.departmentExam, encrypt(x._password), x.logo, x.departmentStatus]);
        }
        for (const x of centers) {
            await conn.query('INSERT INTO examcenterdb (center, departmentId, centerpass, center_name, center_address, pc_count, max_pc) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [x.center, x.departmentId, encrypt(x.centerpass), x.center_name, x.center_address, x.pc_count, x.max_pc]);
        }
        await conn.query('INSERT INTO batchdb (departmentId, batchNo, batchdate, reporting_time, start_time, end_time, batchstatus) VALUES ?',
            [batches.map(x => [x.departmentId, x.batchNo, x.batchdate, x.reporting_time, x.start_time, x.end_time, x.batchstatus])]);
        await conn.query('INSERT INTO controllerdb (center, batchNo, departmentId, controller_code, controller_name, controller_contact, controller_email, controller_pass, district) VALUES ?',
            [controllers.map(x => [x.center, x.batchNo, x.departmentId, x.controller_code, x.controller_name, x.controller_contact, x.controller_email, encrypt(x.controller_pass), x.district])]);
        const aCols = ['subjectId', 'qset', 'departmentId', 'examType', 'code_a', 'code_b', 'code_t', 'audio1', 'passage1', 'audio2', 'passage2', 'testaudio'];
        const audioRows = [...DEPTS.flatMap(dep => mockAudio.map(m => ({ ...m, departmentId: dep }))), ...audioReal];
        await conn.query(`INSERT INTO audiodb (${aCols.join(', ')}) VALUES ?`, [audioRows.map(x => aCols.map(col => x[col]))]);
        const cols = ['student_id', 'password', 'batchNo', 'batchdate', 'fullname', 'subjectsId', 'courseId', 'batch_year', 'photo', 'center',
            'reporting_time', 'start_time', 'end_time', 'day', 'qset', 'base64', 'sign_base64', 'IsShorthand', 'IsTypewriting', 'departmentId', 'disability', 'mothername'];
        for (let i = 0; i < all.length; i += 50) {
            const chunk = all.slice(i, i + 50).map(x => cols.map(col => (col === 'password' ? encrypt(x.password) : x[col])));
            await conn.query(`INSERT INTO students (${cols.join(', ')}) VALUES ?`, [chunk]);
        }
        await conn.commit();
        console.log('COMMITTED.');

        for (const dep of DEPTS) {
            const [[v1]] = await conn.query(`SELECT COUNT(*) n, SUM(batchNo = 100) mocks, SUM(base64 IS NOT NULL) photos, SUM(sign_base64 IS NOT NULL) signs
                                             FROM students WHERE departmentId = ?`, [dep]);
            const [v2] = await conn.query('SELECT batchNo, COUNT(*) n FROM students WHERE departmentId = ? GROUP BY batchNo ORDER BY batchNo', [dep]);
            const [[v3]] = await conn.query('SELECT COUNT(*) n FROM audiodb WHERE departmentId = ?', [dep]);
            const [[v4]] = await conn.query('SELECT COUNT(*) n FROM controllerdb WHERE departmentId = ?', [dep]);
            const [[v5]] = await conn.query(`SELECT COUNT(*) n FROM students s LEFT JOIN audiodb a ON a.departmentId = s.departmentId AND a.subjectId = s.subjectsId AND a.qset = s.qset
                                             WHERE s.departmentId = ? AND a.id IS NULL`, [dep]);
            const [[v6]] = await conn.query(`SELECT COUNT(*) n FROM students s LEFT JOIN controllerdb c ON c.departmentId = s.departmentId AND c.center = s.center AND c.batchNo = s.batchNo
                                             WHERE s.departmentId = ? AND c.center IS NULL`, [dep]);
            const [[v7]] = await conn.query(`SELECT COUNT(*) n FROM students s LEFT JOIN batchdb b ON b.departmentId = s.departmentId AND b.batchNo = s.batchNo
                                             WHERE s.departmentId = ? AND b.batchNo IS NULL`, [dep]);
            const [[v8]] = await conn.query('SELECT COUNT(*) n, SUM(logo IS NOT NULL) logo FROM departmentdb WHERE departmentId = ?', [dep]);
            console.log(`dept ${dep}: students ${JSON.stringify(v1)} | per batch ${v2.map(r => `${r.batchNo}=${r.n}`).join(' ')}`);
            console.log(`  departmentdb ${JSON.stringify(v8)} | audiodb ${v3.n} | controllers ${v4.n} | without audio row: ${v5.n} | without controller: ${v6.n} | without batch: ${v7.n}`);
        }
    } catch (e) {
        try { await conn.rollback(); } catch { }
        console.error('FAILED — rolled back:', e.message);
        process.exitCode = 1;
    } finally {
        await conn.end();
    }
})().catch(e => { console.error('ERROR:', e.message); process.exitCode = 1; });
