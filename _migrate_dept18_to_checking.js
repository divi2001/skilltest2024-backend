// Copy the dept 18 exam (Charity Commissioner, 2-4 Nov 2026, batches 101-104, 201-204, 301-304) from the live DB (.env -> skilmar26)
// to the answer-checking DB (.env.checking -> sh-exam-26), touching only dept 18 there.
//   node _migrate_dept18_to_checking.js          -> dry run: what would be replaced / copied
//   node _migrate_dept18_to_checking.js --apply  -> back up checking's dept 18 rows, then copy
// Safe to rerun: every step first deletes the dept 18 rows it is about to insert.
// The mock batch (100) is not copied, as for the other departments in the checking DB.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');

const DEPT = 18;
const BATCHES = [101, 102, 103, 104, 201, 202, 203, 204, 301, 302, 303, 304];
const APPLY = process.argv.includes('--apply');
const BACKUP = path.join(__dirname, 'backups', `checking_dept${DEPT}_before_migration.json.gz`);

const LIVE = dotenv.parse(fs.readFileSync(path.join(__dirname, '.env')));
const CHECK = dotenv.parse(fs.readFileSync(path.join(__dirname, '.env.checking')));
const open = e => mysql.createConnection({ host: e.DB_HOST.replace(/"/g, ''), port: Number(e.DB_PORT) || 3306, user: e.DB_USER,
    password: e.DB_PASSWORD, database: e.DB_DATABASE, charset: 'utf8mb4', dateStrings: true });

// config tables, selected by departmentId
const DEPT_TABLES = ['batchdb', 'controllerdb', 'audiodb', 'attendance_reports'];
// exam activity, selected by the student column (largest last)
const STUDENT_TABLES = [['studentlogs', 'student_id'], ['exam_stages', 'StudentId'], ['audiologs', 'student_id'], ['textlogs', 'student_id'],
    ['finalPassageSubmit', 'student_id'], ['trackrecord', 'student_id'], ['loginlogs', 'student_id'], ['feedbackdb', 'student_id'],
    ['blank_passage_submissions', 'student_id'], ['resetrequests', 'student_id'], ['textlogs_history', 'student_id']];
const CHUNK = 400;

async function columns(db, table) {
    const [cols] = await db.query('SHOW COLUMNS FROM ??', [table]);
    return { all: cols.map(c => c.Field), auto: cols.filter(c => /auto_increment/i.test(c.Extra)).map(c => c.Field) };
}

// insert rows into checking, leaving out auto-increment ids so they cannot clash with other departments' rows
async function insertRows(chk, table, rows) {
    if (!rows.length) return 0;
    const { all, auto } = await columns(chk, table);
    const cols = all.filter(c => !auto.includes(c) && c in rows[0]);
    for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK).map(r => cols.map(c => r[c]));
        await chk.query(`INSERT INTO ?? (${cols.map(c => '`' + c + '`').join(', ')}) VALUES ?`, [table, chunk]);
    }
    return rows.length;
}

async function main() {
    const live = await open(LIVE), chk = await open(CHECK);
    console.log(`live:     ${LIVE.DB_HOST}/${LIVE.DB_DATABASE}\nchecking: ${CHECK.DB_HOST}/${CHECK.DB_DATABASE}\n`);
    if (CHECK.DB_DATABASE === LIVE.DB_DATABASE && CHECK.DB_HOST === LIVE.DB_HOST) throw new Error('.env.checking points at the live DB');

    const [students] = await live.query('SELECT * FROM students WHERE departmentId = ? AND batchNo IN (?)', [DEPT, BATCHES]);
    const ids = students.map(s => s.student_id);
    const [[{ n: oldStudents }]] = await chk.query('SELECT COUNT(*) n FROM students WHERE departmentId = ?', [DEPT]);
    console.log(`students: live ${ids.length} (batches ${BATCHES.join(', ')}) | checking has ${oldStudents} dept ${DEPT} students now (replaced)`);
    const counts = {};
    for (const t of DEPT_TABLES) {
        const [[a]] = await live.query('SELECT COUNT(*) n FROM ?? WHERE departmentId = ?', [t, DEPT]);
        const [[b]] = await chk.query('SELECT COUNT(*) n FROM ?? WHERE departmentId = ?', [t, DEPT]);
        counts[t] = a.n;
        console.log(`${t.padEnd(26)} live ${String(a.n).padStart(7)} | checking now ${b.n}`);
    }
    for (const [t, col] of STUDENT_TABLES) {
        const [[a]] = await live.query(`SELECT COUNT(*) n FROM ?? WHERE ?? IN (?)`, [t, col, ids]);
        const [[b]] = await chk.query(`SELECT COUNT(*) n FROM ?? WHERE ?? IN (?)`, [t, col, ids]);
        counts[t] = a.n;
        console.log(`${t.padEnd(26)} live ${String(a.n).padStart(7)} | checking now ${b.n}`);
    }
    if (!APPLY) {
        console.log('\nDry run. Re-run with --apply to copy.');
        return;
    }

    // ---- back up what checking holds for dept 18 now ----
    const backup = {};
    for (const t of ['departmentdb', 'examcenterdb', ...DEPT_TABLES, 'students']) {
        [backup[t]] = await chk.query('SELECT * FROM ?? WHERE departmentId = ?', [t, DEPT]);
    }
    fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
    fs.writeFileSync(BACKUP, zlib.gzipSync(JSON.stringify(backup)));
    console.log(`\nbacked up checking's dept ${DEPT} rows -> ${BACKUP}`);

    // ---- department, centers, batches, controllers, audio, attendance, students (one transaction) ----
    await chk.beginTransaction();
    try {
        // batchdb and examcenterdb point at departmentdb, so the department row is updated in place, not deleted
        const upsert = async (table, key, rows) => {
            const cols = (await columns(chk, table)).all.filter(c => c in rows[0]);
            for (const r of rows) {
                await chk.query(`INSERT INTO ?? (${cols.map(x => '`' + x + '`').join(', ')}) VALUES (?)
                                 ON DUPLICATE KEY UPDATE ${cols.filter(x => x !== key).map(x => '`' + x + '` = VALUES(`' + x + '`)').join(', ')}`,
                    [table, cols.map(x => r[x])]);
            }
        };
        const [depts] = await live.query('SELECT * FROM departmentdb WHERE departmentId = ?', [DEPT]);
        await upsert('departmentdb', 'departmentId', depts);
        const [centers] = await live.query('SELECT * FROM examcenterdb WHERE departmentId = ?', [DEPT]);
        await upsert('examcenterdb', 'center', centers);
        for (const t of DEPT_TABLES) {
            const [rows] = await live.query('SELECT * FROM ?? WHERE departmentId = ?', [t, DEPT]);
            await chk.query('DELETE FROM ?? WHERE departmentId = ?', [t, DEPT]);
            await insertRows(chk, t, rows);
        }
        // exam_stages points at students: clear dept 18 stages first (they are copied again below)
        await chk.query('DELETE e FROM exam_stages e JOIN students s ON s.student_id = e.StudentId WHERE s.departmentId = ?', [DEPT]);
        await chk.query('DELETE FROM students WHERE departmentId = ?', [DEPT]);
        await insertRows(chk, 'students', students);
        await chk.commit();
        console.log(`copied department, ${centers.length} centers, ${DEPT_TABLES.map(t => `${t} ${counts[t]}`).join(', ')}, students ${students.length}`);
    } catch (e) {
        await chk.rollback();
        throw e;
    }

    // ---- exam activity per table (each table in its own transaction) ----
    for (const [t, col] of STUDENT_TABLES) {
        await chk.beginTransaction();
        try {
            await chk.query(`DELETE FROM ?? WHERE ?? IN (?)`, [t, col, ids]);
            let copied = 0;
            if (t === 'textlogs_history') {        // large: stream from live in id order
                let last = 0;
                for (;;) {
                    const [rows] = await live.query('SELECT * FROM textlogs_history WHERE student_id IN (?) AND id > ? ORDER BY id LIMIT 2000', [ids, last]);
                    if (!rows.length) break;
                    copied += await insertRows(chk, t, rows);
                    last = rows[rows.length - 1].id;
                    process.stdout.write(`\r  textlogs_history ${copied}/${counts[t]}`);
                }
                process.stdout.write('\n');
            } else {
                const [rows] = await live.query(`SELECT * FROM ?? WHERE ?? IN (?)`, [t, col, ids]);
                copied = await insertRows(chk, t, rows);
            }
            await chk.commit();
            console.log(`  ${t}: ${copied}`);
        } catch (e) {
            await chk.rollback();
            throw new Error(`${t}: ${e.message}`);
        }
    }

    // ---- verify ----
    let ok = true;
    const [[s]] = await chk.query('SELECT COUNT(*) n FROM students WHERE departmentId = ?', [DEPT]);
    if (s.n !== ids.length) ok = false;
    console.log(`\nverify students: checking ${s.n} / live ${ids.length}`);
    for (const t of DEPT_TABLES) {
        const [[x]] = await chk.query('SELECT COUNT(*) n FROM ?? WHERE departmentId = ?', [t, DEPT]);
        if (x.n !== counts[t]) ok = false;
        console.log(`verify ${t}: checking ${x.n} / live ${counts[t]}`);
    }
    for (const [t, col] of STUDENT_TABLES) {
        const [[x]] = await chk.query(`SELECT COUNT(*) n FROM ?? WHERE ?? IN (?)`, [t, col, ids]);
        if (x.n !== counts[t]) ok = false;
        console.log(`verify ${t}: checking ${x.n} / live ${counts[t]}`);
    }
    console.log(ok ? '\nALL COUNTS MATCH' : '\nCOUNT MISMATCH - check above');
    await live.end(); await chk.end();
}

main().then(() => process.exit(0)).catch(e => { console.error('\nFAILED:', e.message); process.exit(1); });
