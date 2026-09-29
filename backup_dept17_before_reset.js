/**
 * Safety backup BEFORE the dept-17 (except mock/batch 100) master reset.
 * Dumps every row the reset would clear, so it can be restored if needed.
 * Read-only on the DB; writes a local JSON file.
 */
const fs = require('fs');
const path = require('path');
const connection = require('./config/db1');

// scope = dept 17, all batches EXCEPT the mock batch (100)
const SCOPE = 'SELECT student_id FROM students WHERE departmentId = 17 AND batchNo <> 100';

async function main() {
    const dump = {};
    const queries = {
        students:            `SELECT student_id, batchNo, subjectsId, qset, loggedin, done FROM students WHERE departmentId = 17 AND batchNo <> 100`,
        exam_stages:         `SELECT * FROM exam_stages WHERE StudentId IN (${SCOPE})`,
        audiologs:           `SELECT * FROM audiologs WHERE student_id IN (${SCOPE}) AND (trial<>0 OR passageA<>0 OR passageB<>0)`,
        textlogs:            `SELECT * FROM textlogs WHERE student_id IN (${SCOPE}) AND (mina<>0 OR minb<>0 OR texta IS NOT NULL OR textb IS NOT NULL)`,
        finalPassageSubmit:  `SELECT * FROM finalPassageSubmit WHERE student_id IN (${SCOPE}) AND (passageA IS NOT NULL OR passageB IS NOT NULL)`,
        typingpassagelogs:   `SELECT * FROM typingpassagelogs WHERE student_id IN (${SCOPE}) AND (trial_time IS NOT NULL OR trial_passage IS NOT NULL OR passage_time IS NOT NULL OR passage IS NOT NULL)`,
        typingpassage:       `SELECT * FROM typingpassage WHERE student_id IN (${SCOPE}) AND (trial_passage IS NOT NULL OR passage IS NOT NULL OR time IS NOT NULL)`,
        studentlogs:         `SELECT * FROM studentlogs WHERE student_id IN (${SCOPE}) AND (login<>0 OR loginTime IS NOT NULL OR trial_time IS NOT NULL OR audio1_time IS NOT NULL OR passage1_time IS NOT NULL OR audio2_time IS NOT NULL OR passage2_time IS NOT NULL OR trial_passage_time IS NOT NULL OR typing_passage_time IS NOT NULL OR feedback_time IS NOT NULL)`,
    };

    for (const [name, q] of Object.entries(queries)) {
        try {
            const [rows] = await connection.query(q);
            dump[name] = rows;
            console.log(`  ${name.padEnd(20)} : ${rows.length} rows`);
        } catch (err) {
            dump[name] = { error: err.message };
            console.error(`  ${name.padEnd(20)} : ERROR ${err.message}`);
        }
    }

    const outDir = path.join(__dirname, 'backups');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);
    const outPath = path.join(outDir, 'dept17_reset_backup_before_real.json');
    fs.writeFileSync(outPath, JSON.stringify(dump, null, 2));
    console.log(`\nBackup written: ${outPath}`);
    process.exit(0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
