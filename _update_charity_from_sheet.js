// Bring the live dept 18 (Charity Commissioner) students in line with a newer version of the Charity workbook.
// Students are matched by registration number (= photo name); student_id, batch, subject and qset follow the sheet,
// batch date/times/day come from the DB's batchdb, passwords are kept. Mock students (batch 100) are not touched.
//   node _update_charity_from_sheet.js "<workbook.xlsx>"          -> dry run
//   node _update_charity_from_sheet.js "<workbook.xlsx>" --apply  -> back up, update in one transaction, write fresh logins
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const { decrypt } = require('./config/encrypt');

const SRC = process.argv[2];
const APPLY = process.argv.includes('--apply');
const DEPT = 18;
const tag = path.basename(SRC, '.xlsx').replace(/\W+/g, '_');
const BACKUP = path.join(__dirname, 'backups', `charity_dept18_before_${tag}.json`);
const LOGINS = `C:/Users/Tanuj/Downloads/reports/CHARITY_dept18_logins_${tag}.xlsx`;
const s = v => (v == null ? '' : String(v).trim());

(async () => {
    const rows = XLSX.utils.sheet_to_json(XLSX.readFile(SRC, { sheets: ['students'] }).Sheets.students, { defval: null, raw: true })
        .filter(r => r.APPLICATION_NUMBER);
    const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
        database: process.env.DB_DATABASE, dateStrings: true });
    console.log(`DB ${process.env.DB_HOST}/${process.env.DB_DATABASE} | sheet ${path.basename(SRC)} (${rows.length} students)`);
    const [db] = await c.query(`SELECT student_id, password, batchNo, batchdate, subjectsId, qset, center, reporting_time, start_time, end_time, day, photo, fullname
                                FROM students WHERE departmentId = ? AND batchNo <> 100`, [DEPT]);
    const [bs] = await c.query('SELECT batchNo, DATE_FORMAT(batchdate, "%Y-%m-%d") batchdate, reporting_time, start_time, end_time FROM batchdb WHERE departmentId = ?', [DEPT]);
    const batchOf = Object.fromEntries(bs.map(b => [b.batchNo, b]));
    const byPhoto = Object.fromEntries(db.map(d => [d.photo, d]));

    if (rows.length !== db.length) throw new Error(`sheet has ${rows.length} students, DB has ${db.length}: add/remove is not handled here`);
    const updates = [];
    for (const r of rows) {
        const d = byPhoto[s(r.photo)];
        if (!d) throw new Error(`${s(r.student_id)} ${s(r.fullname)}: photo ${s(r.photo)} not in DB`);
        if (Number(r.center) !== d.center) throw new Error(`${s(r.student_id)}: center change is not handled here`);
        const b = batchOf[Number(r.batchNo)];
        if (!b) throw new Error(`${s(r.student_id)}: batch ${r.batchNo} not in batchdb`);
        const want = { student_id: s(r.student_id), batchNo: Number(r.batchNo), subjectsId: Number(r.subjectsId), qset: Number(r.qset),
            batchdate: b.batchdate, reporting_time: b.reporting_time, start_time: b.start_time, end_time: b.end_time, day: Math.floor(Number(r.batchNo) / 100) };
        const changed = Object.keys(want).filter(k => String(want[k]) !== String(d[k]));
        if (changed.length) updates.push({ photo: d.photo, from: String(d.student_id), want, changed });
    }
    const count = k => updates.filter(u => u.changed.includes(k)).length;
    console.log(`students to update: ${updates.length} | id ${count('student_id')}, batch ${count('batchNo')}, subject ${count('subjectsId')}, qset ${count('qset')}, times ${count('start_time')}, day ${count('day')}`);
    if (!APPLY) { console.log('Dry run. Re-run with --apply.'); return c.end(); }

    fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
    fs.writeFileSync(BACKUP, JSON.stringify(db.map(({ password, ...x }) => x)));
    console.log('backup ->', BACKUP);
    await c.beginTransaction();
    try {
        for (const u of updates) {
            const w = u.want;
            // matched by the current student_id (primary key): photo has no index, so a photo lookup scans the whole table
            const [res] = await c.query(`UPDATE students SET student_id = ?, batchNo = ?, subjectsId = ?, qset = ?, batchdate = ?, reporting_time = ?, start_time = ?, end_time = ?, day = ?
                           WHERE student_id = ? AND departmentId = ? AND photo = ?`,
                [w.student_id, w.batchNo, w.subjectsId, w.qset, w.batchdate, w.reporting_time, w.start_time, w.end_time, w.day, u.from, DEPT, u.photo]);
            if (res.affectedRows !== 1) throw new Error(`${u.from}: ${res.affectedRows} rows updated`);
        }
        await c.commit();
    } catch (e) {
        await c.rollback();
        throw e;
    }
    console.log(`updated ${updates.length} students`);

    // checks after the update
    const [[a]] = await c.query(`SELECT COUNT(*) n FROM students s LEFT JOIN audiodb a ON a.departmentId = s.departmentId AND a.subjectId = s.subjectsId AND a.qset = s.qset
                                 WHERE s.departmentId = ? AND a.id IS NULL`, [DEPT]);
    const [[k]] = await c.query(`SELECT COUNT(*) n FROM students s LEFT JOIN controllerdb x ON x.departmentId = s.departmentId AND x.center = s.center AND x.batchNo = s.batchNo
                                 WHERE s.departmentId = ? AND x.center IS NULL`, [DEPT]);
    console.log(`students without an audio row: ${a.n} | without a controller password: ${k.n}`);

    // fresh logins list (IDs may have changed)
    const sheetBy = Object.fromEntries(rows.map(r => [s(r.photo), r]));
    const [now] = await c.query(`SELECT student_id, password, fullname, mothername, subjectsId, center, day, batchNo, DATE_FORMAT(batchdate, "%Y-%m-%d") batchdate,
                                        reporting_time, start_time, end_time, qset, photo FROM students WHERE departmentId = ? AND batchNo <> 100 ORDER BY student_id`, [DEPT]);
    const out = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(now.map(x => {
        const r = sheetBy[x.photo] || {};
        let pw; try { pw = decrypt(x.password); } catch { pw = ''; }
        return { student_id: String(x.student_id), password: pw, name: x.fullname, mother: x.mothername, application_no: s(r.APPLICATION_NUMBER),
            registration_no: s(r['Registration Number']), subject: s(r.Subject), subjectsId: x.subjectsId, center: x.center, day: x.day,
            batchNo: x.batchNo, batchdate: x.batchdate, reporting_time: x.reporting_time, start_time: x.start_time, end_time: x.end_time, qset: x.qset,
            id_changed: updates.some(u => u.photo === x.photo && u.changed.includes('student_id')) ? 'yes' : '' };
    })), 'logins');
    XLSX.writeFile(out, LOGINS);
    console.log('logins ->', LOGINS);
    await c.end();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
