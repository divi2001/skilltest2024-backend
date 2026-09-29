/*
 * Recovery of missing Passage B zips for dept-17 students in batches 103/104.
 *   - 6 students typed Passage B (textlogs.textb) but it never finalized  -> zip with their REAL text
 *   - 1 no-show (11515305495) has no text                                 -> BLANK zip (to balance A/B)
 *
 * finalPassageSubmit.passageB and studentlogs.feedback_time were already set from the DB side for the
 * 6; finalPassageSubmit.passageB='' was set for the no-show. This script (re)creates the missing
 * Passage B zip files in typing_passage_logs/ and records trackrecord.PB_filename — same convention as
 * fix_all_missing_passageB_zips.js / create_blank_passageB_zips.js.
 *
 * RUN ON THE PRODUCTION SERVER (writes into the server's typing_passage_logs/):
 *     node recover_passageB_zips_2students.js
 * Local dry-run (build zips only, no trackrecord write):
 *     DRY_RUN=1 node recover_passageB_zips_2students.js
 */
const connection = require('./config/db1');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const moment = require('moment');

const STUDENT_IDS = [
    53515201247, 53515201274,                               // batch 103, real text
    23515309112, 23515309115, 23515309126, 23515309127,     // batch 104, real text
    11515305495                                             // batch 104, no-show -> blank
];

// derive "YYYYMMDD_HHmmss" from a PA filename like {sid}_{center}_20260722_232632_104_passageA_MAC.zip
function tsFromPAFilename(pa) {
    if (!pa) return null;
    const m = pa.match(/_(\d{8})_(\d{6})_/);
    return m ? `${m[1]}_${m[2]}` : null;
}

async function run() {
    const typingLogDir = path.join(__dirname, 'typing_passage_logs');
    const downloadDir = path.join(__dirname, 'downloaded_passage_logs');
    if (!fs.existsSync(typingLogDir)) fs.mkdirSync(typingLogDir, { recursive: true });
    if (!fs.existsSync(downloadDir)) fs.mkdirSync(downloadDir, { recursive: true });

    const [rows] = await connection.query(
        `SELECT s.student_id, s.center, s.batchNo,
                t.textb,
                tr.PA_filename,
                sl.feedback_time, sl.passage2_time, sl.loginTime
         FROM students s
         LEFT JOIN textlogs t       ON t.student_id  = s.student_id
         LEFT JOIN trackrecord tr   ON tr.student_id = s.student_id
         LEFT JOIN studentlogs sl   ON sl.student_id = s.student_id
         WHERE s.student_id IN (?)`, [STUDENT_IDS]);

    for (const s of rows) {
        try {
            const content = (s.textb && s.textb.length) ? s.textb : '';   // blank if no text
            const kind = content.length ? `text(${content.length})` : 'BLANK';

            let mac = 'UNKNOWN_MAC';
            if (s.PA_filename) {
                const m = s.PA_filename.match(/_passageA_([A-Z0-9]+)\.zip/i);
                if (m) mac = m[1];
            }
            // timestamp: prefer real activity, else fall back to the PA filename's timestamp
            let formattedTime;
            const tsLog = s.feedback_time || s.passage2_time || s.loginTime;
            if (tsLog) formattedTime = moment(tsLog).format('YYYYMMDD_HHmmss');
            else formattedTime = tsFromPAFilename(s.PA_filename) || moment().format('YYYYMMDD_HHmmss');

            const zipFilename = `${s.student_id}_${s.center}_${formattedTime}_${s.batchNo}_passageB_${mac}.zip`;
            const txtName = zipFilename.replace('.zip', '.txt');
            const zipPath = path.join(typingLogDir, zipFilename);

            await new Promise((resolve, reject) => {
                const output = fs.createWriteStream(zipPath);
                const archive = archiver('zip', { zlib: { level: 9 } });
                output.on('close', resolve);
                archive.on('error', reject);
                archive.pipe(output);
                archive.append(content, { name: txtName });
                archive.finalize();
            });
            fs.copyFileSync(zipPath, path.join(downloadDir, zipFilename));

            if (process.env.DRY_RUN) {
                console.log(`DRY-RUN ${s.student_id}: ${zipFilename}  [${kind}] ${fs.statSync(zipPath).size}b — trackrecord NOT updated`);
            } else {
                // keep finalPassageSubmit in sync (idempotent): real text or '' for blank
                const [fps] = await connection.query('SELECT student_id FROM finalPassageSubmit WHERE student_id = ?', [s.student_id]);
                if (fps.length > 0) await connection.query('UPDATE finalPassageSubmit SET passageB = ? WHERE student_id = ?', [content, s.student_id]);
                else await connection.query('INSERT INTO finalPassageSubmit (student_id, passageB) VALUES (?, ?)', [s.student_id, content]);

                const [tr] = await connection.query('SELECT student_id FROM trackrecord WHERE student_id = ?', [s.student_id]);
                if (tr.length > 0) await connection.query('UPDATE trackrecord SET PB_filename = ?, PB_datetime = ? WHERE student_id = ?', [zipFilename, tsLog || null, s.student_id]);
                else await connection.query('INSERT INTO trackrecord (student_id, PB_filename, PB_datetime) VALUES (?, ?, ?)', [s.student_id, zipFilename, tsLog || null]);
                console.log(`OK ${s.student_id}: ${zipFilename}  [${kind}] ${fs.statSync(zipPath).size}b`);
            }
        } catch (e) {
            console.error(`FAIL ${s.student_id}: ${e.message}`);
        }
    }
    await connection.end();
    console.log('done.');
}
run().catch(e => { console.error(e); process.exit(1); });
