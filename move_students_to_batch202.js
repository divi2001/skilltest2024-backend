/**
 * Move 3 dept-17 students to batch 202 with qset remap (1->3, 2->4) and
 * align batchdate + reporting/start/end times + day to batch 202's canonical values.
 * Backs up the 3 rows first, updates, then verifies. Dept 17 only.
 */
const fs = require('fs');
const path = require('path');
const connection = require('./config/db1');

const IDS = ['51525002676', '51525002693', '51525002725'];

// canonical batch-202 (dept 17) student-level values
const B202 = {
    batchNo: 202,
    batchdate: '2026-07-24',
    reporting_time: '10:00:00',
    start_time: '10:45:00',
    end_time: '12:15:00',
    day: 2,
};

async function main() {
    const [[{ db }]] = await connection.query('SELECT DATABASE() AS db');
    console.log(`Database: ${db}\n`);

    // ---- backup ----
    const [before] = await connection.query(
        `SELECT student_id, fullname, subjectsId, qset, batchNo, batchdate, reporting_time, start_time, end_time, day, departmentId, loggedin, done
         FROM students WHERE student_id IN (?, ?, ?)`, IDS);
    const outDir = path.join(__dirname, 'backups');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, 'move_students_batch202_before.json'), JSON.stringify(before, null, 2));
    console.log('Backup written: backups/move_students_batch202_before.json');
    console.log('Before:');
    before.forEach(s => console.log(`  ${s.student_id} ${s.fullname}: batch=${s.batchNo} qset=${s.qset} date=${s.batchdate} day=${s.day} loggedin=${s.loggedin} done=${s.done}`));

    // safety: never move a student who has started
    const started = before.filter(s => s.loggedin === 1 || s.done === 1);
    if (started.length) {
        console.log('\nABORT: one or more students have already started:', started.map(s => s.student_id).join(', '));
        process.exit(1);
    }

    // ---- update (dept 17 guard + explicit id list) ----
    const [res] = await connection.query(
        `UPDATE students
            SET batchNo = ?, batchdate = ?, reporting_time = ?, start_time = ?, end_time = ?, day = ?,
                qset = CASE qset WHEN 1 THEN 3 WHEN 2 THEN 4 ELSE qset END
          WHERE departmentId = 17 AND student_id IN (?, ?, ?)`,
        [B202.batchNo, B202.batchdate, B202.reporting_time, B202.start_time, B202.end_time, B202.day, ...IDS]);
    console.log(`\nUpdated ${res.affectedRows} rows (changed ${res.changedRows}).`);

    // ---- verify ----
    const [after] = await connection.query(
        `SELECT student_id, fullname, subjectsId, qset, batchNo, batchdate, reporting_time, start_time, end_time, day
         FROM students WHERE student_id IN (?, ?, ?) ORDER BY student_id`, IDS);
    console.log('\nAfter:');
    after.forEach(s => console.log(`  ${s.student_id} ${s.fullname}: batch=${s.batchNo} qset=${s.qset} date=${s.batchdate} report=${s.reporting_time} start=${s.start_time} end=${s.end_time} day=${s.day}`));
    process.exit(0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
