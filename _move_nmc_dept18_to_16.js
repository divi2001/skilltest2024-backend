// Nagpur Municipal Corporation was loaded as department 18 by mistake; its center code 711651 (digits 3-4) and the
// checking DB both say 16. Move it 18 -> 16 in the live DB so 18 is free for the Charity Commissioner exam.
//   node _move_nmc_dept18_to_16.js          -> show what would move
//   node _move_nmc_dept18_to_16.js --apply  -> back up the rows, then move in one transaction
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const mysql = require('mysql2/promise');

const FROM = 18, TO = 16;
const CHILD_TABLES = ['batchdb', 'examcenterdb', 'controllerdb', 'audiodb', 'students', 'attendance_reports'];
const BACKUP = path.join(__dirname, 'backups', 'nmc_dept18_before_move_to_16.json.gz');
const APPLY = process.argv.includes('--apply');

(async () => {
    const c = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT || 3306, user: process.env.DB_USER,
        password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, dateStrings: true });
    console.log(`DB: ${process.env.DB_HOST}/${process.env.DB_DATABASE}`);
    const [[dept]] = await c.query('SELECT * FROM departmentdb WHERE departmentId = ?', [FROM]);
    const [[taken]] = await c.query('SELECT COUNT(*) n FROM departmentdb WHERE departmentId = ?', [TO]);
    if (!dept || !/nagpur/i.test(dept.departmentName)) throw new Error(`department ${FROM} is not Nagpur Municipal Corporation`);
    if (taken.n) throw new Error(`department ${TO} already exists`);
    const counts = {};
    for (const t of CHILD_TABLES) [[{ n: counts[t] }]] = await c.query('SELECT COUNT(*) n FROM ?? WHERE departmentId = ?', [t, FROM]);
    console.log(`department ${FROM} = ${dept.departmentName}; rows to move:`, JSON.stringify(counts));
    if (!APPLY) { console.log('Dry run. Re-run with --apply.'); return c.end(); }

    const backup = { departmentdb: [dept] };
    for (const t of CHILD_TABLES) [backup[t]] = await c.query('SELECT * FROM ?? WHERE departmentId = ?', [t, FROM]);
    fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
    fs.writeFileSync(BACKUP, zlib.gzipSync(JSON.stringify(backup)));
    console.log('backup ->', BACKUP);

    await c.beginTransaction();
    try {
        // batchdb and examcenterdb point at departmentdb: create 16, move the children, then remove 18
        const cols = Object.keys(dept);
        await c.query(`INSERT INTO departmentdb (${cols.map(x => '`' + x + '`').join(', ')}) VALUES (?)`,
            [cols.map(k => (k === 'departmentId' || k === 'login_id' ? TO : dept[k]))]);
        for (const t of CHILD_TABLES) await c.query('UPDATE ?? SET departmentId = ? WHERE departmentId = ?', [t, TO, FROM]);
        await c.query('DELETE FROM departmentdb WHERE departmentId = ?', [FROM]);
        await c.commit();
    } catch (e) {
        await c.rollback();
        throw e;
    }
    let ok = true;
    for (const t of CHILD_TABLES) {
        const [[a]] = await c.query('SELECT COUNT(*) n FROM ?? WHERE departmentId = ?', [t, TO]);
        const [[b]] = await c.query('SELECT COUNT(*) n FROM ?? WHERE departmentId = ?', [t, FROM]);
        if (a.n !== counts[t] || b.n) ok = false;
        console.log(`${t.padEnd(20)} now dept ${TO}: ${a.n} (expected ${counts[t]}) | left on ${FROM}: ${b.n}`);
    }
    const [[d16]] = await c.query('SELECT departmentId, login_id, departmentName, departmentStatus FROM departmentdb WHERE departmentId = ?', [TO]);
    const [[d18]] = await c.query('SELECT COUNT(*) n FROM departmentdb WHERE departmentId = ?', [FROM]);
    console.log('departmentdb:', JSON.stringify(d16), `| dept ${FROM} rows left: ${d18.n}`);
    console.log(ok && !d18.n ? 'MOVED OK' : 'CHECK ABOVE');
    await c.end();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
