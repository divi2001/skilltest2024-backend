/**
 * Backfill studentlogs.feedback_time for students reported "feedback done".
 * Rule (matches update_studentlogs_feedback_time_101.js convention):
 *   feedback_time = last passage time + 30 min
 * Uses the LAST passage completed = COALESCE(passage2_time, passage1_time),
 * computed in MySQL via DATE_ADD to stay timezone-safe.
 * Only fills rows where feedback_time is currently NULL. Backs up first.
 */
const fs = require('fs');
const path = require('path');
const connection = require('./config/db1');

const IDS = ['51515002195', '43515008027', '31515106709', '51515102239', '51515102279', '15515209388', '51515202406'];

async function main() {
    const [[{ db }]] = await connection.query('SELECT DATABASE() AS db');
    console.log(`Database: ${db}\n`);

    const ph = IDS.map(() => '?').join(',');

    // ---- backup current studentlogs rows ----
    const [before] = await connection.query(
        `SELECT student_id, passage1_time, passage2_time, feedback_time FROM studentlogs WHERE student_id IN (${ph})`, IDS);
    const outDir = path.join(__dirname, 'backups');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, 'feedback_time_backfill_before.json'), JSON.stringify(before, null, 2));
    console.log('Backup: backups/feedback_time_backfill_before.json');

    // ---- preview computed values ----
    const [preview] = await connection.query(
        `SELECT student_id, passage1_time, passage2_time, feedback_time AS current_feedback,
                DATE_ADD(COALESCE(passage2_time, passage1_time), INTERVAL 30 MINUTE) AS new_feedback
         FROM studentlogs WHERE student_id IN (${ph}) ORDER BY passage2_time`, IDS);
    console.log('\nPlanned feedback_time (= last passage + 30 min):');
    preview.forEach(r => console.log(`  ${r.student_id}: p2=${fmt(r.passage2_time)}  ->  feedback=${fmt(r.new_feedback)}  (was ${r.current_feedback ? fmt(r.current_feedback) : 'NULL'})`));

    // ---- update (only where feedback_time is still NULL) ----
    const [res] = await connection.query(
        `UPDATE studentlogs
            SET feedback_time = DATE_ADD(COALESCE(passage2_time, passage1_time), INTERVAL 30 MINUTE)
          WHERE student_id IN (${ph}) AND feedback_time IS NULL
            AND (passage2_time IS NOT NULL OR passage1_time IS NOT NULL)`, IDS);
    console.log(`\nUpdated ${res.affectedRows} rows.`);

    // ---- verify ----
    const [after] = await connection.query(
        `SELECT student_id, passage2_time, feedback_time FROM studentlogs WHERE student_id IN (${ph}) ORDER BY student_id`, IDS);
    console.log('\nFinal:');
    after.forEach(r => console.log(`  ${r.student_id}: passage2=${fmt(r.passage2_time)}  feedback=${fmt(r.feedback_time)}`));
    process.exit(0);
}

function fmt(d) { return d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : 'NULL'; }

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
