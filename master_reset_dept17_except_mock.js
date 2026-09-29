/**
 * MASTER RESET — Department 17, ALL students EXCEPT mock (batch 100).
 * Clears exam progress AND all log tables to a fresh state.
 * A backup is taken separately by backup_dept17_before_reset.js first.
 *
 * Scope: students.departmentId = 17 AND batchNo <> 100  (mock batch preserved)
 */
const connection = require('./config/db1');

// student set to reset (used as a subquery so we never touch batch 100)
const SCOPE = 'SELECT student_id FROM students WHERE departmentId = 17 AND batchNo <> 100';

async function main() {
    // ---- safety pre-checks ----
    const [[{ db }]] = await connection.query('SELECT DATABASE() AS db');
    const [[{ toReset }]] = await connection.query(
        'SELECT COUNT(*) AS toReset FROM students WHERE departmentId = 17 AND batchNo <> 100');
    const [[{ mockPreserved }]] = await connection.query(
        'SELECT COUNT(*) AS mockPreserved FROM students WHERE departmentId = 17 AND batchNo = 100');
    console.log(`Database        : ${db}`);
    console.log(`Will RESET       : ${toReset} students (dept 17, batch <> 100)`);
    console.log(`Will PRESERVE    : ${mockPreserved} mock students (dept 17, batch 100)\n`);

    if (toReset === 0) { console.log('Nothing to reset.'); process.exit(0); }

    const steps = [
        ['students login/done',
            `UPDATE students SET loggedin = 0, done = 0 WHERE departmentId = 17 AND batchNo <> 100`],
        ['exam_stages (all flags)',
            `UPDATE exam_stages SET StudentInfo=0, Instructions=0, InputChecker=0, HeadphoneTest=0, ControllerPassword=0,
                TrialPassage=0, AudioPassageA=0, AudioPassageB=0, TypingPassageA=0, TypingPassageB=0,
                ShorthandSummary=0, ShorthandSummaryB=0, TrialTypewriting=0, Typewriting=0, TypingSummary=0, ThankYou=0
             WHERE StudentId IN (${SCOPE})`],
        ['audiologs',
            `UPDATE audiologs SET trial = 0, passageA = 0, passageB = 0 WHERE student_id IN (${SCOPE})`],
        ['textlogs',
            `UPDATE textlogs SET mina = 0, texta = NULL, minb = 0, textb = NULL WHERE student_id IN (${SCOPE})`],
        ['finalPassageSubmit',
            `UPDATE finalPassageSubmit SET passageA = NULL, passageB = NULL WHERE student_id IN (${SCOPE})`],
        ['typingpassagelogs',
            `UPDATE typingpassagelogs SET trial_time = NULL, trial_passage = NULL, passage_time = NULL, passage = NULL WHERE student_id IN (${SCOPE})`],
        ['typingpassage',
            `UPDATE typingpassage SET trial_passage = NULL, passage = NULL, time = NULL WHERE student_id IN (${SCOPE})`],
        ['studentlogs (all times)',
            `UPDATE studentlogs SET loginTime = NULL, login = 0, trial_time = NULL, audio1_time = NULL,
                passage1_time = NULL, audio2_time = NULL, passage2_time = NULL, trial_passage_time = NULL,
                typing_passage_time = NULL, feedback_time = NULL WHERE student_id IN (${SCOPE})`],
    ];

    for (const [label, sql] of steps) {
        try {
            const [res] = await connection.query(sql);
            console.log(`  ✓ ${label.padEnd(26)} affected ${res.affectedRows} rows`);
        } catch (err) {
            console.error(`  ✗ ${label.padEnd(26)} FAILED: ${err.message}`);
        }
    }

    // ---- verification ----
    const [[{ stillActive }]] = await connection.query(
        'SELECT COUNT(*) AS stillActive FROM students WHERE departmentId = 17 AND batchNo <> 100 AND (loggedin = 1 OR done = 1)');
    const [[{ mockLoggedIn }]] = await connection.query(
        'SELECT COUNT(*) AS mockLoggedIn FROM students WHERE departmentId = 17 AND batchNo = 100 AND loggedin = 1');
    console.log(`\nVerification:`);
    console.log(`  non-mock students still active (should be 0): ${stillActive}`);
    console.log(`  mock (batch 100) still logged in (untouched) : ${mockLoggedIn}`);
    console.log(`\nMaster reset complete for dept 17 (except mock).`);
    process.exit(0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
