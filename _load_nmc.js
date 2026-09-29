// One-off loader for the Nagpur Municipal Corporation (NMC) exam.
//   node _load_nmc.js          -> build the Excel only (no DB writes)
//   node _load_nmc.js --commit -> build the Excel AND insert into DB_DATABASE (one transaction)
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const moment = require('moment');
const { encrypt } = require('./config/encrypt');

const SRC_XLSX = 'C:/Users/Tanuj/Downloads/NMC combined.xlsx';
const IMG_DIR = 'C:/Users/Tanuj/AppData/Local/Temp/claude/c--freelancer-kk-exams-software/80c7a781-65ff-418e-80aa-c15d696290ec/scratchpad/nmc_imgs';
const OUT_XLSX = 'C:/Users/Tanuj/Downloads/NMC_dept18_import.xlsx';

const DEPT = {
    departmentId: 18,
    login_id: 18,
    examType: 'SKILL',
    departmentName: 'Nagpur Municipal Corporation',
    departmentPassword: 'Nagpur@2026',
    departmentStatus: 1,
};

const COMMIT = process.argv.includes('--commit');

const time = v => {
    const t = moment(String(v).trim(), ['hh:mm A', 'h:mm A', 'HH:mm', 'HH:mm:ss'], true);
    if (!t.isValid()) throw new Error('Bad time: ' + v);
    return t.format('HH:mm:ss');
};
const date = v => {
    const d = moment(String(v).trim(), ['DD-MMM-YYYY', 'M/D/YY', 'M/D/YYYY', 'YYYY-MM-DD'], true);
    if (!d.isValid()) throw new Error('Bad date: ' + v);
    return d.format('YYYY-MM-DD');
};
const img = (folder, file) => fs.readFileSync(path.join(IMG_DIR, folder, file)).toString('base64');

// Same rule as newDepartment_Controller.generatePassword
function controllerPassword(batchNo, center) {
    if (Number(batchNo) === 100) return `mock${center}`;
    let p = '';
    for (let i = 0; i < 6; i++) p += Math.floor(Math.random() * 9) + 1;
    return p;
}

// ---- read source ----------------------------------------------------------
const wb = XLSX.readFile(SRC_XLSX);
const sheet = n => XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: false });
const srcStudents = sheet('students');
const srcBatches = sheet('batchdb');
const srcCenter = sheet('examcenterdb').find(c => String(c.center) === '711651');
if (!srcCenter) throw new Error('center 711651 not found in examcenterdb sheet');

// ---- build rows -----------------------------------------------------------
const students = srcStudents.map(r => ({
    student_id: String(r.student_id).trim(),
    password: String(r.password).trim(),
    batchNo: Number(r.batchNo),
    batchdate: date(r.batchdate),
    fullname: String(r.fullname).trim(),
    subjectsId: Number(r.subjectsId),
    courseId: Number(r.courseId),
    batch_year: r.batch_year,
    photo: r.photo,
    center: Number(r.center),
    reporting_time: time(r.reporting_time),
    start_time: time(r.start_time),
    end_time: time(r.end_time),
    qset: Number(r.qset),
    base64: img('PHOTO_NEW', r.photo),
    sign_base64: img('SIGN_NEW', r.sign),
    IsShorthand: Number(r.IsShorthand),
    IsTypewriting: Number(r.IsTypewriting),
    departmentId: DEPT.departmentId,
    disability: String(r.disability).trim().toLowerCase() === 'yes' ? 1 : 0,
    mothername: r['MOTHER NAME'] && r['MOTHER NAME'].trim() !== '-' ? r['MOTHER NAME'].trim() : null,
}));

const batches = srcBatches.map(b => ({
    departmentId: DEPT.departmentId,
    batchNo: Number(b.batchNo),
    batchdate: date(b.batchdate),
    reporting_time: time(b.reporting_time),
    start_time: time(b.start_time),
    end_time: time(b.end_time),
    batchstatus: Number(b.batchstatus) ? 1 : 0,
}));

const center = {
    center: Number(srcCenter.center),
    departmentId: DEPT.departmentId,
    centerpass: String(srcCenter.centerpass).trim(),
    center_name: srcCenter.center_name,
    center_address: srcCenter.center_address,
    pc_count: Number(srcCenter.pc_count),
    max_pc: Number(srcCenter.max_pc),
};

const controllers = batches.map(b => ({
    center: center.center,
    batchNo: b.batchNo,
    departmentId: DEPT.departmentId,
    controller_code: 0,
    controller_name: '0',
    controller_contact: 0,
    controller_email: '0',
    controller_pass: controllerPassword(b.batchNo, center.center),
    district: srcCenter.District || null,
}));

// ---- sanity checks --------------------------------------------------------
const ids = new Set(students.map(s => s.student_id));
if (ids.size !== students.length) throw new Error('duplicate student_id in sheet');
const batchNos = new Set(batches.map(b => b.batchNo));
const orphan = students.filter(s => !batchNos.has(s.batchNo));
if (orphan.length) throw new Error(`${orphan.length} students reference a batch not in batchdb`);
const tooBig = students.filter(s => s.base64.length > 32000 || s.sign_base64.length > 32000);
if (tooBig.length) throw new Error(`${tooBig.length} images exceed the Excel cell limit`);

// ---- write the Excel (plaintext passwords, for the team's records) -------
const out = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet([{ ...DEPT }]), 'departmentdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet([center]), 'examcenterdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(batches), 'batchdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(controllers), 'controllerdb');
XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(students), 'students');
XLSX.writeFile(out, OUT_XLSX);
console.log('Excel written:', OUT_XLSX);
console.log(`  students=${students.length} batches=${batches.length} controllers=${controllers.length} center=${center.center}`);
console.log('  controller passwords:', controllers.map(c => `${c.batchNo}=${c.controller_pass}`).join('  '));

if (!COMMIT) {
    console.log('\nDry run only (no DB writes). Re-run with --commit to insert.');
    process.exit(0);
}

// ---- insert (single transaction) ------------------------------------------
(async () => {
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST,
        port: process.env.DB_PORT || 3306,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_DATABASE,
    });
    console.log(`\nConnected to ${process.env.DB_HOST}/${process.env.DB_DATABASE}`);

    try {
        // Refuse to run twice / clobber anything
        const [[d]] = await conn.query('SELECT COUNT(*) n FROM departmentdb WHERE departmentId = ?', [DEPT.departmentId]);
        const [[c]] = await conn.query('SELECT COUNT(*) n FROM examcenterdb WHERE center = ?', [center.center]);
        const [[s]] = await conn.query('SELECT COUNT(*) n FROM students WHERE student_id IN (?)', [[...ids]]);
        const [[b]] = await conn.query('SELECT COUNT(*) n FROM batchdb WHERE departmentId = ?', [DEPT.departmentId]);
        if (d.n || c.n || s.n || b.n) {
            throw new Error(`Already present — dept:${d.n} center:${c.n} students:${s.n} batches:${b.n}. Aborting.`);
        }

        await conn.beginTransaction();

        await conn.query(
            `INSERT INTO departmentdb (departmentId, login_id, examType, departmentName, departmentPassword, departmentStatus)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [DEPT.departmentId, DEPT.login_id, DEPT.examType, DEPT.departmentName, encrypt(DEPT.departmentPassword), DEPT.departmentStatus]
        );

        await conn.query(
            `INSERT INTO examcenterdb (center, departmentId, centerpass, center_name, center_address, pc_count, max_pc)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [center.center, center.departmentId, encrypt(center.centerpass), center.center_name, center.center_address, center.pc_count, center.max_pc]
        );

        await conn.query(
            `INSERT INTO batchdb (departmentId, batchNo, batchdate, reporting_time, start_time, end_time, batchstatus) VALUES ?`,
            [batches.map(x => [x.departmentId, x.batchNo, x.batchdate, x.reporting_time, x.start_time, x.end_time, x.batchstatus])]
        );

        await conn.query(
            `INSERT INTO controllerdb (center, batchNo, departmentId, controller_code, controller_name, controller_contact, controller_email, controller_pass, district) VALUES ?`,
            [controllers.map(x => [x.center, x.batchNo, x.departmentId, x.controller_code, x.controller_name, x.controller_contact, x.controller_email, encrypt(x.controller_pass), x.district])]
        );

        const cols = ['student_id', 'password', 'batchNo', 'batchdate', 'fullname', 'subjectsId', 'courseId', 'batch_year', 'photo', 'center',
            'reporting_time', 'start_time', 'end_time', 'qset', 'base64', 'sign_base64', 'IsShorthand', 'IsTypewriting', 'departmentId', 'disability', 'mothername'];
        for (let i = 0; i < students.length; i += 50) {
            const chunk = students.slice(i, i + 50).map(x => cols.map(k => (k === 'password' ? encrypt(x.password) : x[k])));
            await conn.query(`INSERT INTO students (${cols.join(', ')}) VALUES ?`, [chunk]);
        }

        await conn.commit();
        console.log('COMMITTED.');

        // Verify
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
