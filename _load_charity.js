// One-off loader for the Charity Commissioner skill test (department 18, Nov 2026).
// Source: Downloads/CHARITY COMM combined v1.xlsx (students with ids/qsets/batches, batchdb, examcenterdb).
//   node _load_charity.js          -> build the Excel only (no DB writes)
//   node _load_charity.js --commit -> build the Excel AND insert into DB_DATABASE (one transaction)
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const moment = require('moment');
const { encrypt } = require('./config/encrypt');

const SRC_XLSX = 'C:/Users/Tanuj/Downloads/CHARITY COMM combined v1.xlsx';
const IMG_DIR = 'C:/freelancer/kk exams software/dept18-19data/processed/A';
const OUT_XLSX = 'C:/Users/Tanuj/Downloads/reports/CHARITY_dept18_import.xlsx';
const AUDIO_BASE = 'https://shorthand2026.s3.ap-south-1.amazonaws.com/audio_nov26/';   // real audio not uploaded yet
const LOGO_FROM = path.join(__dirname, '.env.checking');                                // copy the Charity logo from the checking DB

const DEPT = {
    departmentId: 18,
    login_id: 18,
    examType: 'SKILL',
    departmentName: 'Charity Commissioner Maharashtra State',
    departmentExam: 'Skill Test Computer Shorthand Examination November 2026',
    departmentPassword: 'CHARITY@2026',
    departmentStatus: 1,
};
const CENTERS = [211851, 211852];
const MOCK_PER_SUBJECT = 100;               // mock IDs: center*1000 + 001..100 (subject 40), 101..200 (subject 41)
const MOCK_AUDIO_FROM_DEPT = 16;            // reuse NMC's mock audio rows (subjects 40, 41)
const COMMIT = process.argv.includes('--commit');

const digits = n => Array.from({ length: n }, () => crypto.randomInt(1, 10)).join('');
const img = (folder, file) => fs.readFileSync(path.join(IMG_DIR, folder, file)).toString('base64');
// Excel stores dates and times as serial numbers; convert them exactly (JS Date objects shift by the timezone)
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
    const d = moment(String(v).trim(), ['YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DD', 'DD-MMM-YYYY', 'M/D/YY', 'M/D/YYYY'], true);
    if (!d.isValid()) throw new Error('Bad date: ' + v);
    return d.format('YYYY-MM-DD');
};

// ---- read the source workbook (cached formula results) -------------------------
const wb = XLSX.readFile(SRC_XLSX);
const sheet = n => XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: true });
const src = sheet('students').filter(r => r.APPLICATION_NUMBER);
const srcBatches = sheet('batchdb').filter(b => b.batchNo);
const srcCenters = sheet('examcenterdb').filter(c => CENTERS.includes(Number(c.center)));

const batches = srcBatches.map(b => ({
    departmentId: DEPT.departmentId,
    batchNo: Number(b.batchNo),
    batchdate: ymd(b.batchdate),
    reporting_time: hms(b.reporting_time),
    start_time: hms(b.start_time),
    end_time: hms(b.end_time),
    batchstatus: 0,
}));
const batchOf = Object.fromEntries(batches.map(b => [b.batchNo, b]));
const dayOf = batchNo => (batchNo === 100 ? 1 : Math.floor(batchNo / 100));

const centers = srcCenters.map(c => ({
    center: Number(c.center),
    departmentId: DEPT.departmentId,
    centerpass: String(c.centerpass).trim(),
    center_name: c.center_name,
    center_address: c.center_address,
    pc_count: Number(c.pc_count),
    max_pc: Number(c.max_pc),
}));
if (centers.length !== CENTERS.length) throw new Error('centers missing in examcenterdb sheet');

const controllers = [];
for (const c of centers) {
    for (const b of batches) {
        controllers.push({ center: c.center, batchNo: b.batchNo, departmentId: DEPT.departmentId, controller_code: 0, controller_name: '0',
            controller_contact: 0, controller_email: '0', controller_pass: b.batchNo === 100 ? `mock${c.center}` : digits(6), district: 'PUNE' });
    }
}

// ---- real students ---------------------------------------------------------------
const students = src.map(r => {
    const b = batchOf[Number(r.batchNo)];
    if (!b) throw new Error(`batch ${r.batchNo} not in batchdb`);
    const file = String(r.photo).trim();
    return {
        student_id: String(r.student_id).trim(),
        password: digits(6),
        batchNo: b.batchNo,
        batchdate: b.batchdate,
        fullname: String(r.fullname).trim(),
        subjectsId: Number(r.subjectsId),
        courseId: Number(r.courseId) || 11,
        batch_year: r.batch_year,
        photo: file,
        center: Number(r.center),
        reporting_time: b.reporting_time,
        start_time: b.start_time,
        end_time: b.end_time,
        day: dayOf(b.batchNo),
        qset: Number(r.qset),
        base64: img('photos', file),
        sign_base64: img('signs', String(r.sign).trim()),
        IsShorthand: 1,
        IsTypewriting: 0,
        departmentId: DEPT.departmentId,
        disability: String(r.disability).trim().toLowerCase() === 'yes' ? 1 : 0,
        mothername: r['MOTHER NAME'] ? String(r['MOTHER NAME']).trim() : null,
        _application_no: r.APPLICATION_NUMBER,
        _registration_no: r['Registration Number'],
        _post: r.name_of_the_post,
        _subject: r.Subject,
    };
});

// ---- mock students (batch 100), as for NMC ---------------------------------------------
const mockBatch = batchOf[100];
const mocks = [];
for (const c of centers) {
    for (let i = 1; i <= 2 * MOCK_PER_SUBJECT; i++) {
        mocks.push({
            student_id: String(c.center * 1000 + i), password: 'mock123', batchNo: 100, batchdate: mockBatch.batchdate,
            fullname: `Mock Student ${c.center}-${String(i).padStart(3, '0')}`, subjectsId: i <= MOCK_PER_SUBJECT ? 40 : 41,
            courseId: 1, batch_year: '2025', photo: null, center: c.center, reporting_time: mockBatch.reporting_time,
            start_time: mockBatch.start_time, end_time: mockBatch.end_time, day: 1, qset: 1, base64: null, sign_base64: null,
            IsShorthand: 1, IsTypewriting: 0, departmentId: DEPT.departmentId, disability: 0, mothername: null,
        });
    }
}

// ---- audiodb: one row per subject + qset in use ------------------------------------
// SKILL exam = single passage: no passage B (code_b / audio2 / passage2 stay NULL, as in depts 11-16)
const audioReal = [...new Set(students.map(s => `${s.subjectsId}|${s.qset}`))].map(k => k.split('|').map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([subjectId, qset]) => {
        const code = `${DEPT.departmentId}_${subjectId}_${qset}`;
        return { subjectId, qset, departmentId: DEPT.departmentId, examType: DEPT.examType, code_a: `${code}A.mp3`, code_b: null,
            code_t: `${code}T.mp3`, audio1: `${code}A.mp3`, passage1: `${AUDIO_BASE}${code}A.mp3`, audio2: null,
            passage2: null, testaudio: `${AUDIO_BASE}${code}T.mp3` };
    });

// ---- checks -------------------------------------------------------------------------
const all = [...students, ...mocks];
const ids = new Set(all.map(s => s.student_id));
if (ids.size !== all.length) throw new Error('duplicate student_id');
const badId = students.filter(s => !s.student_id.startsWith(`${s.center}${s.subjectsId}`) || s.student_id.length !== 12);
if (badId.length) throw new Error(`${badId.length} student_ids do not follow center + subject + sequence`);
if (students.some(s => String(s.center).slice(2, 4) !== String(DEPT.departmentId))) throw new Error('center code does not carry department 18');
if (students.some(s => !s.qset || ![52, 53, 62, 63].includes(s.subjectsId))) throw new Error('missing qset or unknown subject');
if (students.some(s => s.base64.length > 32000 || s.sign_base64.length > 32000)) throw new Error('image exceeds the Excel cell limit');
const warnings = [];
for (const b of batches.filter(x => x.batchNo !== 100)) {      // mock accounts are a login pool, not seats
    for (const c of centers) {
        const n = students.filter(s => s.batchNo === b.batchNo && s.center === c.center).length;
        if (n > c.max_pc) throw new Error(`batch ${b.batchNo} center ${c.center}: ${n} > max_pc ${c.max_pc}`);
        if (n > c.pc_count) warnings.push(`batch ${b.batchNo} center ${c.center}: ${n} students > ${c.pc_count} PCs (within max_pc ${c.max_pc})`);
    }
}

// ---- write the Excel (plaintext passwords, for the team's records) ----------------------
const out = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet([{ ...DEPT }]), 'departmentdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(centers), 'examcenterdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(batches), 'batchdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(controllers), 'controllerdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(audioReal), 'audiodb (real)');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(students), 'students');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(mocks.map(({ base64, sign_base64, ...m }) => m)), 'mock students');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(students.map(s => ({
    student_id: s.student_id, password: s.password, name: s.fullname, mother: s.mothername, application_no: s._application_no,
    registration_no: s._registration_no, post: s._post, subject: s._subject, subjectsId: s.subjectsId, center: s.center,
    day: s.day, batchNo: s.batchNo, batchdate: s.batchdate, reporting_time: s.reporting_time, start_time: s.start_time,
    end_time: s.end_time, qset: s.qset,
}))), 'logins');
XLSX.writeFile(out, OUT_XLSX);
console.log('Excel written:', OUT_XLSX);
console.log(`  students=${students.length} mocks=${mocks.length} batches=${batches.length} centers=${centers.length} controllers=${controllers.length} audio real=${audioReal.length} (+2 mock from dept ${MOCK_AUDIO_FROM_DEPT})`);
warnings.forEach(w => console.log('  WARNING:', w));

if (!COMMIT) {
    console.log('\nDry run only (no DB writes). Re-run with --commit to insert.');
    process.exit(0);
}

// ---- insert (single transaction) -------------------------------------------------------
(async () => {
    const conn = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT || 3306, user: process.env.DB_USER,
        password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, dateStrings: true });
    console.log(`\nConnected to ${process.env.DB_HOST}/${process.env.DB_DATABASE}`);
    try {
        const [[d]] = await conn.query('SELECT COUNT(*) n FROM departmentdb WHERE departmentId = ?', [DEPT.departmentId]);
        const [[c]] = await conn.query('SELECT COUNT(*) n FROM examcenterdb WHERE center IN (?)', [CENTERS]);
        const [[s]] = await conn.query('SELECT COUNT(*) n FROM students WHERE student_id IN (?)', [[...ids]]);
        const [[b]] = await conn.query('SELECT COUNT(*) n FROM batchdb WHERE departmentId = ?', [DEPT.departmentId]);
        if (d.n || c.n || s.n || b.n) throw new Error(`Already present — dept:${d.n} centers:${c.n} students:${s.n} batches:${b.n}. Aborting.`);

        // logo of the Charity department, kept in the checking DB
        const C = require('dotenv').parse(fs.readFileSync(LOGO_FROM));
        const chk = await mysql.createConnection({ host: C.DB_HOST.replace(/"/g, ''), user: C.DB_USER, password: C.DB_PASSWORD, database: C.DB_DATABASE });
        const [[logoRow]] = await chk.query('SELECT logo FROM departmentdb WHERE departmentId = ?', [DEPT.departmentId]);
        await chk.end();
        const [mockAudio] = await conn.query('SELECT * FROM audiodb WHERE departmentId = ? AND subjectId IN (40, 41)', [MOCK_AUDIO_FROM_DEPT]);
        if (mockAudio.length !== 2) throw new Error(`expected 2 mock audio rows in dept ${MOCK_AUDIO_FROM_DEPT}, found ${mockAudio.length}`);

        await conn.beginTransaction();
        await conn.query(`INSERT INTO departmentdb (departmentId, login_id, examType, departmentName, departmentExam, departmentPassword, logo, departmentStatus)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [DEPT.departmentId, DEPT.login_id, DEPT.examType, DEPT.departmentName, DEPT.departmentExam, encrypt(DEPT.departmentPassword),
                logoRow ? logoRow.logo : null, DEPT.departmentStatus]);
        for (const x of centers) {
            await conn.query('INSERT INTO examcenterdb (center, departmentId, centerpass, center_name, center_address, pc_count, max_pc) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [x.center, x.departmentId, encrypt(x.centerpass), x.center_name, x.center_address, x.pc_count, x.max_pc]);
        }
        await conn.query('INSERT INTO batchdb (departmentId, batchNo, batchdate, reporting_time, start_time, end_time, batchstatus) VALUES ?',
            [batches.map(x => [x.departmentId, x.batchNo, x.batchdate, x.reporting_time, x.start_time, x.end_time, x.batchstatus])]);
        await conn.query('INSERT INTO controllerdb (center, batchNo, departmentId, controller_code, controller_name, controller_contact, controller_email, controller_pass, district) VALUES ?',
            [controllers.map(x => [x.center, x.batchNo, x.departmentId, x.controller_code, x.controller_name, x.controller_contact, x.controller_email, encrypt(x.controller_pass), x.district])]);
        const aCols = ['subjectId', 'qset', 'departmentId', 'examType', 'code_a', 'code_b', 'code_t', 'audio1', 'passage1', 'audio2', 'passage2', 'testaudio'];
        const audioRows = [...mockAudio.map(m => ({ ...m, departmentId: DEPT.departmentId })), ...audioReal];
        await conn.query(`INSERT INTO audiodb (${aCols.join(', ')}) VALUES ?`, [audioRows.map(a => aCols.map(k => a[k]))]);
        const cols = ['student_id', 'password', 'batchNo', 'batchdate', 'fullname', 'subjectsId', 'courseId', 'batch_year', 'photo', 'center',
            'reporting_time', 'start_time', 'end_time', 'day', 'qset', 'base64', 'sign_base64', 'IsShorthand', 'IsTypewriting', 'departmentId', 'disability', 'mothername'];
        for (let i = 0; i < all.length; i += 50) {
            const chunk = all.slice(i, i + 50).map(x => cols.map(k => (k === 'password' ? encrypt(x.password) : x[k])));
            await conn.query(`INSERT INTO students (${cols.join(', ')}) VALUES ?`, [chunk]);
        }
        await conn.commit();
        console.log('COMMITTED.');

        const [[v1]] = await conn.query('SELECT COUNT(*) n, SUM(batchNo = 100) mocks, SUM(base64 IS NOT NULL) photos, SUM(sign_base64 IS NOT NULL) signs FROM students WHERE departmentId = ?', [DEPT.departmentId]);
        const [v2] = await conn.query('SELECT batchNo, COUNT(*) n FROM students WHERE departmentId = ? GROUP BY batchNo ORDER BY batchNo', [DEPT.departmentId]);
        const [[v3]] = await conn.query('SELECT COUNT(*) n FROM audiodb WHERE departmentId = ?', [DEPT.departmentId]);
        const [[v4]] = await conn.query('SELECT COUNT(*) n FROM controllerdb WHERE departmentId = ?', [DEPT.departmentId]);
        const [[v5]] = await conn.query(`SELECT COUNT(*) n FROM students s LEFT JOIN audiodb a ON a.departmentId = s.departmentId AND a.subjectId = s.subjectsId AND a.qset = s.qset
                                         WHERE s.departmentId = ? AND a.id IS NULL`, [DEPT.departmentId]);
        const [[v6]] = await conn.query(`SELECT COUNT(*) n FROM students s LEFT JOIN controllerdb c ON c.departmentId = s.departmentId AND c.center = s.center AND c.batchNo = s.batchNo
                                         WHERE s.departmentId = ? AND c.center IS NULL`, [DEPT.departmentId]);
        console.log('students:', JSON.stringify(v1), '| per batch:', v2.map(r => `${r.batchNo}=${r.n}`).join(' '));
        console.log(`audiodb ${v3.n} | controllers ${v4.n} | students without audio row: ${v5.n} | without controller: ${v6.n}`);
    } catch (e) {
        try { await conn.rollback(); } catch { }
        console.error('FAILED — rolled back:', e.message);
        process.exitCode = 1;
    } finally {
        await conn.end();
    }
})();
