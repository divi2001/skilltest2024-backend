// One-off loader for the DMER (Directorate of Medical Education and Research) skill test, built from the
// optimised batch schedule (Downloads/DMER_batch_schedule.xlsx).
//   node _load_dmer.js          -> build the Excel only (no DB writes)
//   node _load_dmer.js --commit -> build the Excel AND insert into DB_DATABASE (one transaction)
// Fill CENTERS and BATCH_DATES with the real values before --commit; the script refuses to commit placeholders.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const { encrypt } = require('./config/encrypt');

const SCHEDULE_XLSX = 'C:/Users/Tanuj/Downloads/DMER_batch_schedule_early.xlsx';   // earliest-finish plan
const IMG_DIR = 'C:/freelancer/kk exams software/dept18-19data/processed/DMER';
const OUT_XLSX = 'C:/Users/Tanuj/Downloads/reports/DMER_dept19_import.xlsx';
const AUDIO_BASE = 'https://shorthand2026.s3.ap-south-1.amazonaws.com/audio_dmer26/';   // folder to confirm

const DEPT = {
    departmentId: 19,
    login_id: 19,
    examType: 'SKILL',
    departmentName: 'Directorate of Medical Education and Research',
    departmentExam: 'Skill Test Computer Shorthand Examination 2026',
    departmentPassword: 'DMER@2026',
    departmentStatus: 0,                     // switched on when the exam is ready
};
// label in the schedule -> real center (center names and addresses still to fill)
const CENTERS = {
    'Center 1 (160 PCs)': { center: 211951, center_name: 'DMER Center 211951', center_address: null, pc_count: 160, max_pc: 176 },
    'Center 2 (100 PCs)': { center: 211952, center_name: 'DMER Center 211952', center_address: null, pc_count: 100, max_pc: 110 },
};
// exam day -> date (PLACEHOLDER: replace with the real dates, YYYY-MM-DD)
const BATCH_DATES = { 1: null, 2: null, 3: null, 4: null };
const BATCH_YEAR = 'skill_2026_dmer';
const COMMIT = process.argv.includes('--commit');

const digits = n => Array.from({ length: n }, () => crypto.randomInt(1, 10)).join('');
const centerPassword = () => `${digits(4)}#${digits(3)}`;              // same shape as existing center passwords
const img = (folder, file) => fs.readFileSync(path.join(IMG_DIR, folder, file)).toString('base64');
const hms = t => (String(t).length === 5 ? `${t}:00` : String(t));

// ---- read the schedule ------------------------------------------------------
const wb = XLSX.readFile(SCHEDULE_XLSX);
const sheet = n => XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: false });
const sched = sheet('students');
const schedBatches = sheet('batchdb');

// ---- centers, batches, controllers -----------------------------------------
const centers = Object.values(CENTERS).map(c => ({ ...c, departmentId: DEPT.departmentId, centerpass: centerPassword() }));
const batches = schedBatches.map(b => ({
    departmentId: DEPT.departmentId,
    batchNo: Number(b.batchNo),
    batchdate: BATCH_DATES[Number(b.day)],
    reporting_time: b.reporting_time,
    start_time: b.start_time,
    end_time: b.end_time,
    batchstatus: 0,
    day: Number(b.day),
}));
const batchOf = Object.fromEntries(batches.map(b => [b.batchNo, b]));
const controllers = [];
for (const c of centers) {
    for (const b of batches) {
        controllers.push({ center: c.center, batchNo: b.batchNo, departmentId: DEPT.departmentId, controller_code: 0,
            controller_name: '0', controller_contact: 0, controller_email: '0', controller_pass: digits(6), district: null });
    }
}

// ---- students: one row per paper, sorted by center code, subject code, full name;
//      ID = center code + subject code + 4-digit sequence (restarts at 0001 for each center + subject) ----------
const serial = {};
const nameKey = r => String(r.Name).trim().toUpperCase();
const ordered = [...sched].sort((a, b) =>
    (CENTERS[a.center].center - CENTERS[b.center].center) || (Number(a.subjectsId) - Number(b.subjectsId)) ||
    nameKey(a).localeCompare(nameKey(b)) || String(a['Application No']).localeCompare(String(b['Application No'])));
const students = ordered.map(r => {
    const c = CENTERS[r.center];
    const group = `${c.center}|${r.subjectsId}`;
    serial[group] = (serial[group] || 0) + 1;
    const file = `${String(r['Application No']).trim()}.jpg`;
    const b = batchOf[Number(r.batchNo)];
    return {
        student_id: `${c.center}${r.subjectsId}${String(serial[group]).padStart(4, '0')}`,
        password: digits(6),
        instituteId: null,
        batchNo: b.batchNo,
        batchdate: b.batchdate,
        fullname: String(r.Name).trim(),
        subjectsId: Number(r.subjectsId),
        courseId: 11,
        batch_year: BATCH_YEAR,
        photo: file,
        center: c.center,
        reporting_time: hms(b.reporting_time),
        start_time: hms(b.start_time),
        end_time: hms(b.end_time),
        day: b.day,
        qset: Number(r.qset),
        base64: img('photos', file),
        sign_base64: img('signs', file),
        IsShorthand: 1,
        IsTypewriting: 0,
        departmentId: DEPT.departmentId,
        disability: String(r.disability).trim().toLowerCase() === 'yes' ? 1 : 0,
        mothername: r['Mother Name'] ? String(r['Mother Name']).trim() : null,
        // reference columns (not inserted into students)
        _application_no: String(r['Application No']).trim(),
        _registration_no: String(r['Registration Number']).trim(),
        _roll_no: String(r['Roll No.']).trim(),
        _post: r.name_of_the_post,
        _subject: r.Subject,
        _papers: Number(r.papers),
        _other_paper: r['other paper'],
    };
});

// audiodb: one row per subject + qset in use
const audio = [...new Set(students.map(s => `${s.subjectsId}|${s.qset}`))].sort().map(k => {
    const [subjectId, qset] = k.split('|').map(Number);
    const code = `${DEPT.departmentId}_${subjectId}_${qset}`;
    return { subjectId, qset, departmentId: DEPT.departmentId, examType: DEPT.examType, code_a: `${code}A.mp3`, code_b: `${code}B.mp3`,
        code_t: `${code}T.mp3`, audio1: `${code}A.mp3`, passage1: `${AUDIO_BASE}${code}A.mp3`, audio2: `${code}B.mp3`,
        passage2: `${AUDIO_BASE}${code}B.mp3`, testaudio: `${AUDIO_BASE}${code}T.mp3` };
});

// ---- sanity checks -----------------------------------------------------------
const ids = new Set(students.map(s => s.student_id));
if (ids.size !== students.length) throw new Error('duplicate student_id');
if (students.some(s => s.base64.length > 32000 || s.sign_base64.length > 32000)) throw new Error('image exceeds the Excel cell limit');
const byReg = {};
for (const s of students) (byReg[s._registration_no] = byReg[s._registration_no] || []).push(s);
for (const [reg, ps] of Object.entries(byReg)) {
    if (ps.length > 1 && (new Set(ps.map(p => p.center)).size > 1 || new Set(ps.map(p => p.day)).size > 1 || new Set(ps.map(p => p.batchNo)).size < ps.length)) {
        throw new Error(`two-paper rule broken for ${reg}`);
    }
}
for (const b of batches) {
    for (const c of centers) {
        const n = students.filter(s => s.batchNo === b.batchNo && s.center === c.center).length;
        if (n > c.pc_count) throw new Error(`batch ${b.batchNo} center ${c.center}: ${n} > ${c.pc_count} PCs`);
    }
}

// ---- write the Excel (plaintext passwords, for the team's records) ----------
const out = XLSX.utils.book_new();
const strip = rows => rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'placeholder')));
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet([{ ...DEPT }]), 'departmentdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(strip(centers)), 'examcenterdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(batches), 'batchdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(controllers), 'controllerdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(audio), 'audiodb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(students), 'students');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(students.map(s => ({
    student_id: s.student_id, password: s.password, name: s.fullname, mother: s.mothername, application_no: s._application_no,
    registration_no: s._registration_no, roll_no: s._roll_no, post: s._post, subject: s._subject, subjectsId: s.subjectsId,
    center: s.center, day: s.day, batchNo: s.batchNo, batchdate: s.batchdate, reporting_time: s.reporting_time,
    start_time: s.start_time, end_time: s.end_time, qset: s.qset, papers: s._papers, other_paper: s._other_paper,
}))), 'logins');
XLSX.writeFile(out, OUT_XLSX);
console.log('Excel written:', OUT_XLSX);
console.log(`  students=${students.length} candidates=${Object.keys(byReg).length} batches=${batches.length} centers=${centers.length} controllers=${controllers.length} audiodb=${audio.length}`);
console.log('  per center:', centers.map(c => `${c.center}=${students.filter(s => s.center === c.center).length}`).join('  '));

if (!COMMIT) {
    console.log('\nDry run only (no DB writes). Fill CENTERS and BATCH_DATES, then re-run with --commit.');
    process.exit(0);
}
if (centers.some(c => c.placeholder) || batches.some(b => !b.batchdate)) {
    console.error('Refusing to commit: center codes or batch dates are still placeholders.');
    process.exit(1);
}

// ---- insert (single transaction) ---------------------------------------------
(async () => {
    const conn = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT || 3306, user: process.env.DB_USER,
        password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE });
    console.log(`\nConnected to ${process.env.DB_HOST}/${process.env.DB_DATABASE}`);
    try {
        const [[d]] = await conn.query('SELECT COUNT(*) n FROM departmentdb WHERE departmentId = ?', [DEPT.departmentId]);
        const [[s]] = await conn.query('SELECT COUNT(*) n FROM students WHERE student_id IN (?)', [[...ids]]);
        const [[b]] = await conn.query('SELECT COUNT(*) n FROM batchdb WHERE departmentId = ?', [DEPT.departmentId]);
        if (d.n || s.n || b.n) throw new Error(`Already present — dept:${d.n} students:${s.n} batches:${b.n}. Aborting.`);

        await conn.beginTransaction();
        await conn.query(`INSERT INTO departmentdb (departmentId, login_id, examType, departmentName, departmentExam, departmentPassword, departmentStatus)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [DEPT.departmentId, DEPT.login_id, DEPT.examType, DEPT.departmentName, DEPT.departmentExam, encrypt(DEPT.departmentPassword), DEPT.departmentStatus]);
        for (const c of centers) {
            // examcenterdb.center is the primary key: a reused center is switched to this department
            await conn.query(`INSERT INTO examcenterdb (center, departmentId, centerpass, center_name, center_address, pc_count, max_pc)
                              VALUES (?, ?, ?, ?, ?, ?, ?)
                              ON DUPLICATE KEY UPDATE departmentId = VALUES(departmentId), centerpass = VALUES(centerpass), pc_count = VALUES(pc_count), max_pc = VALUES(max_pc)`,
                [c.center, c.departmentId, encrypt(c.centerpass), c.center_name, c.center_address, c.pc_count, c.max_pc]);
        }
        await conn.query('INSERT INTO batchdb (departmentId, batchNo, batchdate, reporting_time, start_time, end_time, batchstatus) VALUES ?',
            [batches.map(x => [x.departmentId, x.batchNo, x.batchdate, hms(x.reporting_time), hms(x.start_time), hms(x.end_time), x.batchstatus])]);
        await conn.query(`INSERT INTO controllerdb (center, batchNo, departmentId, controller_code, controller_name, controller_contact, controller_email, controller_pass, district) VALUES ?`,
            [controllers.map(x => [x.center, x.batchNo, x.departmentId, x.controller_code, x.controller_name, x.controller_contact, x.controller_email, encrypt(x.controller_pass), x.district])]);
        await conn.query(`INSERT INTO audiodb (subjectId, qset, departmentId, examType, code_a, code_b, code_t, audio1, passage1, audio2, passage2, testaudio) VALUES ?`,
            [audio.map(a => [a.subjectId, a.qset, a.departmentId, a.examType, a.code_a, a.code_b, a.code_t, a.audio1, a.passage1, a.audio2, a.passage2, a.testaudio])]);
        const cols = ['student_id', 'password', 'batchNo', 'batchdate', 'fullname', 'subjectsId', 'courseId', 'batch_year', 'photo', 'center',
            'reporting_time', 'start_time', 'end_time', 'day', 'qset', 'base64', 'sign_base64', 'IsShorthand', 'IsTypewriting', 'departmentId', 'disability', 'mothername'];
        for (let i = 0; i < students.length; i += 50) {
            const chunk = students.slice(i, i + 50).map(x => cols.map(k => (k === 'password' ? encrypt(x.password) : x[k])));
            await conn.query(`INSERT INTO students (${cols.join(', ')}) VALUES ?`, [chunk]);
        }
        await conn.commit();
        console.log('COMMITTED.');
        const [[v1]] = await conn.query('SELECT COUNT(*) n, SUM(base64 IS NOT NULL) photos, SUM(sign_base64 IS NOT NULL) signs FROM students WHERE departmentId = ?', [DEPT.departmentId]);
        const [v2] = await conn.query('SELECT batchNo, COUNT(*) n FROM students WHERE departmentId = ? GROUP BY batchNo', [DEPT.departmentId]);
        console.log('students:', v1, 'per batch:', v2.map(r => `${r.batchNo}=${r.n}`).join(' '));
    } catch (e) {
        try { await conn.rollback(); } catch { }
        console.error('FAILED — rolled back:', e.message);
        process.exitCode = 1;
    } finally {
        await conn.end();
    }
})();
