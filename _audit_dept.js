// Read-only readiness check of one department in the live DB: passwords, controllers, batches, students, audio, PCs.
// Usage: node _audit_dept.js <departmentId>
require('dotenv').config();
const mysql = require('mysql2/promise');
const { decrypt } = require('./config/encrypt');

const DEPT = Number(process.argv[2]);
const issues = [];
const add = (level, msg) => issues.push([level, msg]);
const dec = v => { try { return v ? decrypt(v) : null; } catch { return undefined; } };   // undefined = cannot decrypt

(async () => {
    const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
        database: process.env.DB_DATABASE, dateStrings: true });
    console.log(`DB ${process.env.DB_HOST}/${process.env.DB_DATABASE} | department ${DEPT}\n`);

    // department
    const [[d]] = await c.query('SELECT departmentId, login_id, examType, departmentName, departmentExam, departmentPassword, departmentStatus, LENGTH(logo) logo FROM departmentdb WHERE departmentId = ?', [DEPT]);
    if (!d) { console.log('department not found'); return c.end(); }
    const dpw = dec(d.departmentPassword);
    if (!dpw) add('ERROR', `department password ${dpw === undefined ? 'cannot be decrypted' : 'missing'}`);
    if (!d.logo) add('WARN', 'department has no logo');
    console.log(`department: ${d.departmentName} | exam: ${d.departmentExam} | login ${d.departmentId} / ${dpw} | status ${d.departmentStatus ? 'ON' : 'OFF'} | logo ${d.logo || 0} chars`);

    // centers
    const [centers] = await c.query(`SELECT e.center, e.centerpass, e.center_name, e.pc_count, e.max_pc,
            (SELECT COUNT(*) FROM pcregistration p WHERE p.center = e.center) registered FROM examcenterdb e WHERE e.departmentId = ?`, [DEPT]);
    for (const e of centers) {
        const p = dec(e.centerpass);
        if (!p) add('ERROR', `center ${e.center}: password ${p === undefined ? 'cannot be decrypted' : 'missing'}`);
        e.pass = p;
    }

    // batches
    const [batches] = await c.query('SELECT batchNo, DATE_FORMAT(batchdate, "%Y-%m-%d") batchdate, reporting_time, start_time, end_time, batchstatus FROM batchdb WHERE departmentId = ? ORDER BY batchNo', [DEPT]);
    const batchOf = Object.fromEntries(batches.map(b => [b.batchNo, b]));
    for (const b of batches) {
        if (!b.batchdate || !b.start_time || !b.end_time || !b.reporting_time) add('ERROR', `batch ${b.batchNo}: date or time missing`);
        if (b.start_time && b.end_time && b.start_time >= b.end_time) add('ERROR', `batch ${b.batchNo}: start ${b.start_time} not before end ${b.end_time}`);
    }

    // controllers: one per center + batch, password present and decryptable
    const [ctrl] = await c.query('SELECT center, batchNo, controller_pass FROM controllerdb WHERE departmentId = ?', [DEPT]);
    const ctrlKey = {};
    for (const x of ctrl) {
        const k = `${x.center}|${x.batchNo}`;
        ctrlKey[k] = (ctrlKey[k] || 0) + 1;
        const p = dec(x.controller_pass);
        if (!p) add('ERROR', `controller ${x.center} batch ${x.batchNo}: password ${p === undefined ? 'cannot be decrypted' : 'missing'}`);
        else if (x.batchNo === 100 ? p !== `mock${x.center}` : !/^\d{6}$/.test(p)) add('WARN', `controller ${x.center} batch ${x.batchNo}: unusual password "${p}"`);
    }
    for (const e of centers) for (const b of batches) {
        const n = ctrlKey[`${e.center}|${b.batchNo}`] || 0;
        if (n !== 1) add(n ? 'WARN' : 'ERROR', `controller ${e.center} batch ${b.batchNo}: ${n} rows`);
    }
    const strayCtrl = ctrl.filter(x => !batchOf[x.batchNo] || !centers.some(e => e.center === x.center));
    if (strayCtrl.length) add('WARN', `${strayCtrl.length} controller rows for a batch/center not in this department`);

    // students
    const [st] = await c.query(`SELECT student_id, password, batchNo, DATE_FORMAT(batchdate, "%Y-%m-%d") batchdate, fullname, subjectsId, center, reporting_time, start_time, end_time,
            day, qset, photo, base64 IS NOT NULL AND base64 <> '' has_photo, sign_base64 IS NOT NULL AND sign_base64 <> '' has_sign, IsShorthand, loggedin, done
            FROM students WHERE departmentId = ?`, [DEPT]);
    const real = st.filter(s => s.batchNo !== 100), mock = st.filter(s => s.batchNo === 100);
    const pwBad = { missing: 0, undecryptable: 0, unusual: 0 };
    const tally = (label, list) => list.length && add('ERROR', `${list.length} ${label}: ${list.slice(0, 5).map(s => s.student_id).join(', ')}${list.length > 5 ? ' …' : ''}`);
    for (const s of st) {
        const p = dec(s.password);
        if (p === null) pwBad.missing++; else if (p === undefined) pwBad.undecryptable++;
        else if (s.batchNo === 100 ? p !== 'mock123' : !/^\d{6}$/.test(p)) pwBad.unusual++;
    }
    if (pwBad.missing) add('ERROR', `${pwBad.missing} students without a password`);
    if (pwBad.undecryptable) add('ERROR', `${pwBad.undecryptable} student passwords cannot be decrypted`);
    if (pwBad.unusual) add('WARN', `${pwBad.unusual} student passwords not in the usual format`);
    tally('students in a batch not in batchdb', st.filter(s => !batchOf[s.batchNo]));
    tally('students on a center not in this department', st.filter(s => !centers.some(e => e.center === s.center)));
    tally('students without a name', st.filter(s => !s.fullname || !String(s.fullname).trim()));
    tally('students without subject or qset', st.filter(s => !s.subjectsId || !s.qset));
    tally('students with IsShorthand not 1 (cannot log in)', st.filter(s => s.IsShorthand !== 1));
    tally('real students without photo', real.filter(s => !s.has_photo));
    tally('real students without signature', real.filter(s => !s.has_sign));
    tally('students whose date/times differ from their batch', st.filter(s => batchOf[s.batchNo] && (s.batchdate !== batchOf[s.batchNo].batchdate ||
        s.start_time !== batchOf[s.batchNo].start_time || s.end_time !== batchOf[s.batchNo].end_time || s.reporting_time !== batchOf[s.batchNo].reporting_time)));
    tally('real students whose day does not match the batch', real.filter(s => s.day !== Math.floor(s.batchNo / 100)));
    tally('real student_ids not center + subject + 4 digits', real.filter(s => !new RegExp(`^${s.center}${s.subjectsId}\\d{4}$`).test(String(s.student_id))));
    tally('students already logged in / done', st.filter(s => s.loggedin || s.done).filter(s => s.batchNo !== 100));
    // neighbours sharing a set (center > batch > seat order)
    const ord = [...real].sort((a, b) => a.center - b.center || a.batchNo - b.batchNo || String(a.student_id).localeCompare(String(b.student_id)));
    let same = 0;
    for (let i = 1; i < ord.length; i++) {
        const a = ord[i - 1], b = ord[i];
        if (a.center === b.center && a.batchNo === b.batchNo && a.subjectsId === b.subjectsId && a.qset === b.qset) same++;
    }
    if (same) add('ERROR', `${same} neighbouring students share a question set`);
    // seats vs PCs
    for (const b of batches.filter(x => x.batchNo !== 100)) for (const e of centers) {
        const n = real.filter(s => s.batchNo === b.batchNo && s.center === e.center).length;
        if (n > e.max_pc) add('ERROR', `batch ${b.batchNo} center ${e.center}: ${n} students > max_pc ${e.max_pc}`);
        else if (n > e.pc_count) add('WARN', `batch ${b.batchNo} center ${e.center}: ${n} students > ${e.pc_count} PCs`);
        if (n > e.registered) add('WARN', `batch ${b.batchNo} center ${e.center}: ${n} students but only ${e.registered} PCs registered`);
    }

    // audio: a row for every subject + qset in use, links reachable
    const [audio] = await c.query('SELECT subjectId, qset, passage1, passage2, testaudio FROM audiodb WHERE departmentId = ?', [DEPT]);
    const aKey = new Set(audio.map(a => `${a.subjectId}|${a.qset}`));
    const needed = [...new Set(st.map(s => `${s.subjectsId}|${s.qset}`))];
    needed.filter(k => !aKey.has(k)).forEach(k => add('ERROR', `no audiodb row for subject ${k.replace('|', ' qset ')}`));
    const links = { ok: 0, missing: [] };
    for (const a of audio) for (const u of [a.passage1, a.passage2, a.testaudio]) {
        if (!u) continue;
        const r = await fetch(u, { method: 'HEAD' }).catch(() => ({ status: 'ERR' }));
        if (r.status === 200) links.ok++; else links.missing.push(u.split('/').slice(-2).join('/'));
    }
    if (links.missing.length) add('ERROR', `${links.missing.length} audio files not reachable on S3 (e.g. ${links.missing.slice(0, 4).join(', ')})`);

    // ---- print ----
    console.log('\ncenters:');
    console.table(centers.map(e => ({ center: e.center, name: String(e.center_name).slice(0, 30), password: e.pass, pc_count: e.pc_count, max_pc: e.max_pc, PCs_registered: e.registered })));
    console.log('batches:');
    console.table(batches.map(b => ({ batch: b.batchNo, date: b.batchdate, reporting: b.reporting_time, start: b.start_time, end: b.end_time,
        status: b.batchstatus ? 'ON' : 'off', students: st.filter(s => s.batchNo === b.batchNo).length })));
    console.log(`controllers: ${ctrl.length} rows (expected ${centers.length * batches.length})`);
    console.log(`students: ${real.length} real + ${mock.length} mock | passwords OK: ${st.length - pwBad.missing - pwBad.undecryptable}/${st.length}`);
    console.log(`audio rows: ${audio.length} (needed ${needed.length}) | links reachable: ${links.ok}/${links.ok + links.missing.length}`);
    for (const lvl of ['ERROR', 'WARN']) {
        const l = issues.filter(i => i[0] === lvl);
        console.log(`\n${lvl}S: ${l.length}`);
        l.forEach(i => console.log('  ' + i[1]));
    }
    await c.end();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
