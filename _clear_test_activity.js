// Clear test activity of a department's real students (every batch except mock batch 100): logins, logs, typed text, feedback,
// and the loggedin/done flags. Student records and batch on/off settings are not touched. Deleted rows are backed up first.
//   node _clear_test_activity.js <departmentId>          -> show what would be cleared
//   node _clear_test_activity.js <departmentId> --apply  -> back up, clear in one transaction, verify
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const DEPT = Number(process.argv[2]);
const APPLY = process.argv.includes('--apply');
const TABLES = [['audiologs', 'student_id'], ['blank_passage_submissions', 'student_id'], ['exam_stages', 'StudentId'], ['finalPassageSubmit', 'student_id'],
    ['finalpassagesubmit', 'student_id'], ['loginlogs', 'student_id'], ['studentlogs', 'student_id'], ['textlogs', 'student_id'],
    ['textlogs_history', 'student_id'], ['trackrecord', 'student_id'], ['typingpassagelogs', 'student_id'], ['typingpassage', 'student_id'],
    ['answersheet', 'student_id'], ['expertreviewlog', 'student_id'], ['modreviewlog', 'student_id'], ['feedbackdb', 'student_id'],
    ['resetrequests', 'student_id'], ['resettablelogs', 'student_id'], ['failed_zips', 'student_id']];

(async () => {
    const c = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
        database: process.env.DB_DATABASE, dateStrings: true });
    console.log(`DB ${process.env.DB_HOST}/${process.env.DB_DATABASE} | department ${DEPT}, all batches except 100 | ${APPLY ? 'APPLY' : 'dry run'}`);
    const [ids] = await c.query('SELECT student_id FROM students WHERE departmentId = ? AND batchNo <> 100', [DEPT]);
    const all = ids.map(r => r.student_id);
    if (!all.length) throw new Error('no real students found');
    const count = async () => {
        const out = {};
        for (const [t, col] of TABLES) {
            try {
                const [[r]] = await c.query(`SELECT COUNT(*) n, COUNT(DISTINCT \`${col}\`) students FROM \`${t}\` WHERE \`${col}\` IN (?)`, [all]);
                if (r.n) out[t] = r;
            } catch (e) { if (e.errno !== 1146) throw e; }   // table not in this DB
        }
        const [[s]] = await c.query('SELECT COUNT(*) n, SUM(loggedin <> 0) loggedin, SUM(done <> 0) done FROM students WHERE departmentId = ? AND batchNo <> 100', [DEPT]);
        return { tables: out, students: s };
    };

    const before = await count();
    console.log(`real students: ${all.length} | logged in: ${before.students.loggedin || 0} | done: ${before.students.done || 0}`);
    console.table(Object.entries(before.tables).map(([table, r]) => ({ table, rows: r.n, students: r.students })));
    const [who] = await c.query(`SELECT DISTINCT student_id FROM studentlogs WHERE student_id IN (?)
                                 UNION SELECT student_id FROM students WHERE departmentId = ? AND batchNo <> 100 AND (loggedin <> 0 OR done <> 0)`, [all, DEPT]);
    console.log('students with activity:', who.map(r => r.student_id).join(', ') || 'none');
    if (!APPLY) { console.log('Dry run. Re-run with --apply.'); return c.end(); }

    const backup = {};
    await c.beginTransaction();
    try {
        for (const [t, col] of TABLES) {
            let rows;
            try { [rows] = await c.query(`SELECT * FROM \`${t}\` WHERE \`${col}\` IN (?)`, [all]); } catch (e) { if (e.errno === 1146) continue; throw e; }
            if (!rows.length) continue;
            backup[t] = rows;
            await c.query(`DELETE FROM \`${t}\` WHERE \`${col}\` IN (?)`, [all]);
        }
        const [s] = await c.query(`SELECT student_id, loggedin, done FROM students WHERE departmentId = ? AND batchNo <> 100 AND (loggedin <> 0 OR done <> 0)`, [DEPT]);
        backup.students_flags = s;
        await c.query('UPDATE students SET loggedin = 0, done = 0 WHERE departmentId = ? AND batchNo <> 100 AND (loggedin <> 0 OR done <> 0)', [DEPT]);
        const file = path.join(__dirname, 'backups', `dept${DEPT}_test_activity_before_clear_${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(backup));
        await c.commit();
        console.log('backup ->', file);
    } catch (e) {
        await c.rollback();
        throw e;
    }

    const after = await count();
    console.log(`after: activity rows left ${Object.values(after.tables).reduce((a, r) => a + r.n, 0)} | logged in ${after.students.loggedin || 0} | done ${after.students.done || 0}`);
    const [[mock]] = await c.query('SELECT COUNT(*) n FROM studentlogs l JOIN students s ON s.student_id = l.student_id WHERE s.departmentId = ? AND s.batchNo = 100', [DEPT]);
    console.log(`mock batch 100 untouched: ${mock.n} studentlogs rows kept`);
    await c.end();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
