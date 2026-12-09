// Complete the dept 20 zip set (GCC SH Oct 2026, exam day 2026-10-24), after fetch_zips_dept20.js has run.
// For every student of batches 101-104 who logged in, each passage needs a zip in downloaded_zips_dept20:
//   - no zip name in trackrecord (passage never submitted) -> blank zip, name recorded in trackrecord (as fix_all_missing_passageB_zips.js)
//   - zip name recorded but the file could not be downloaded -> zip rebuilt from finalPassageSubmit text (blank only if there is none)
// The zip holds one .txt with the same name, like the zips the exam app uploads.
//   node create_blank_zips_dept20.js           -> list what would be created (no changes)
//   node create_blank_zips_dept20.js --apply   -> create the zips and update the DB (rows backed up first)
const connection = require('./config/db1');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const moment = require('moment');

const DEPARTMENT_ID = 20;
const BATCHES = [101, 102, 103, 104];
const DOWNLOAD_DIR = path.join(__dirname, 'downloaded_zips_dept20');
const BACKUP = path.join(__dirname, 'backups', 'zips_dept20_before_blank.json');
const APPLY = process.argv.includes('--apply');

const PASSAGES = [
    { key: 'A', fileCol: 'PA_filename', timeCol: 'PA_datetime', textCol: 'passageA', when: s => s.passage1_time || s.loginTime },
    { key: 'B', fileCol: 'PB_filename', timeCol: 'PB_datetime', textCol: 'passageB', when: s => s.feedback_time || s.passage2_time || s.loginTime },
];

function zipText(zipPath, text) {
    return new Promise((resolve, reject) => {
        const output = fs.createWriteStream(zipPath);
        const archive = archiver('zip', { zlib: { level: 9 } });
        output.on('close', resolve);
        archive.on('error', reject);
        archive.pipe(output);
        archive.append(text, { name: path.basename(zipPath).replace('.zip', '.txt') });
        archive.finalize();
    });
}

async function main() {
    const [rows] = await connection.query(
        `SELECT s.student_id, s.center, s.batchNo, sl.loginTime, sl.passage1_time, sl.passage2_time, sl.feedback_time,
                tr.student_id AS tr_id, tr.PA_filename, tr.PB_filename, tr.PA_datetime, tr.PB_datetime,
                f.student_id AS f_id, f.passageA, f.passageB,
                (SELECT mac_address FROM loginlogs g WHERE g.student_id = s.student_id ORDER BY g.login_time DESC LIMIT 1) AS mac
         FROM students s
         JOIN studentlogs sl ON sl.student_id = s.student_id
         LEFT JOIN trackrecord tr ON tr.student_id = s.student_id
         LEFT JOIN finalPassageSubmit f ON f.student_id = s.student_id
         WHERE s.departmentId = ? AND s.batchNo IN (?) AND sl.loginTime IS NOT NULL
         ORDER BY s.batchNo, s.student_id`,
        [DEPARTMENT_ID, BATCHES]);
    // a few students have more than one studentlogs row: keep one row per student
    const students = [...new Map(rows.map(r => [r.student_id, r])).values()];
    const onDisk = new Set(fs.existsSync(DOWNLOAD_DIR) ? fs.readdirSync(DOWNLOAD_DIR) : []);

    const todo = [];
    for (const s of students) {
        for (const p of PASSAGES) {
            const name = s[p.fileCol];
            if (name && onDisk.has(name)) continue;
            const text = s[p.textCol] || '';
            if (name) {
                todo.push({ s, p, name, text, kind: text.trim() ? 'rebuilt from saved text' : 'blank (file missing, no saved text)', newName: false });
            } else {
                const mac = ((s.PA_filename || s.PB_filename || '').match(/_passage[AB]_([A-Z0-9]+)\.zip$/) || [])[1] || s.mac || 'UNKNOWN_MAC';
                const stamp = moment(p.when(s)).format('YYYYMMDD_HHmmss');
                todo.push({ s, p, name: `${s.student_id}_${s.center}_${stamp}_${s.batchNo}_passage${p.key}_${mac}.zip`,
                    text: '', kind: 'blank (never submitted)', newName: true });
            }
        }
    }

    console.log(`students who logged in: ${students.length} | zips already downloaded: ${students.length * 2 - todo.length} | to create: ${todo.length}`);
    for (const t of todo) {
        console.log(`  ${t.s.student_id} batch ${t.s.batchNo} passage ${t.p.key}: ${t.kind}${t.text ? ` (${t.text.length} chars)` : ''} -> ${t.name}`);
    }
    if (!APPLY || todo.length === 0) {
        console.log(APPLY ? 'Nothing to do.' : '\nDry run. Re-run with --apply to create the zips and update the DB.');
        return;
    }

    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
    fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
    const ids = [...new Set(todo.map(t => t.s.student_id))];
    const [tr] = await connection.query('SELECT * FROM trackrecord WHERE student_id IN (?)', [ids]);
    const [fps] = await connection.query('SELECT * FROM finalPassageSubmit WHERE student_id IN (?)', [ids]);
    fs.writeFileSync(BACKUP, JSON.stringify({ trackrecord: tr, finalPassageSubmit: fps }, null, 1));
    console.log(`\nBacked up DB rows to ${BACKUP}`);

    for (const t of todo) {
        await zipText(path.join(DOWNLOAD_DIR, t.name), t.text);
        if (t.newName) {
            // record the zip name; keep any text already in finalPassageSubmit, only fill a missing one with ''
            if (t.s.tr_id) {
                await connection.query(`UPDATE trackrecord SET ${t.p.fileCol} = ? WHERE student_id = ?`, [t.name, t.s.student_id]);
            } else {
                await connection.query(`INSERT INTO trackrecord (student_id, ${t.p.fileCol}) VALUES (?, ?)`, [t.s.student_id, t.name]);
                t.s.tr_id = t.s.student_id;
            }
            if (t.s.f_id) {
                await connection.query(`UPDATE finalPassageSubmit SET ${t.p.textCol} = '' WHERE student_id = ? AND ${t.p.textCol} IS NULL`, [t.s.student_id]);
            } else {
                await connection.query(`INSERT INTO finalPassageSubmit (student_id, ${t.p.textCol}) VALUES (?, '')`, [t.s.student_id]);
                t.s.f_id = t.s.student_id;
            }
        }
        console.log(`  created ${t.name}`);
    }
    console.log(`\nDone: ${todo.length} zips in ${DOWNLOAD_DIR}`);
}

main()
    .then(() => process.exit(0))
    .catch(err => { console.error('FAILED:', err.message); process.exit(1); });
