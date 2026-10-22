// One-off loader: GCC SH OCT 2026 -> department 20 in the LIVE DB (skilmar26 @ 13.204.48.33).
//   node _load_gcc20_skilmar.js            dry run (validate, no writes)
//   node _load_gcc20_skilmar.js --commit   back up affected rows, then write in one transaction
// Centers 1151... already exist (dept 17) -> switched to dept 20 with the October passwords.
// Dept 17's mock accounts (batch 100) are removed and dept 20's are created on the same IDs.
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const moment = require('moment');
const { encrypt, decrypt } = require('./config/encrypt');

const DB = { host: '13.204.48.33', port: 3306, user: 'root', password: 'tanuj1221', database: 'skilmar26' };
const SRC = 'C:/Users/Tanuj/Downloads/Combined GCC SH OCT 2026 v4.xlsx';
const BACKUP_DIR = 'C:/Users/Tanuj/AppData/Local/Temp/claude/c--freelancer-kk-exams-software/80c7a781-65ff-418e-80aa-c15d696290ec/scratchpad';
const COMMIT = process.argv.includes('--commit');
const DEPT = 20, OLD_GCC = 17;
const BATCH_YEAR = 'GCC SH OCT 2026';
const EXAM_TITLE = 'GCC COMPUTER SHORTHAND EXAMINATION OCTOBER 2026';
const STUDENT_TABLES = [['studentlogs', 'student_id'], ['loginlogs', 'student_id'], ['audiologs', 'student_id'], ['textlogs', 'student_id'],
    ['textlogs_history', 'student_id'], ['exam_stages', 'StudentId'], ['finalPassageSubmit', 'student_id'], ['finalpassagesubmit', 'student_id'],
    ['feedbackdb', 'student_id'], ['trackrecord', 'student_id'], ['blank_passage_submissions', 'student_id'], ['resetrequests', 'student_id'],
    ['answersheet', 'student_id'], ['expertreviewlog', 'student_id'], ['modreviewlog', 'student_id']];

const t = v => { const m = moment(String(v).trim(), ['h:mm A', 'hh:mm A', 'HH:mm', 'HH:mm:ss'], true); if (!m.isValid()) throw new Error('bad time ' + v); return m.format('HH:mm:ss'); };
const d = v => { const m = moment(String(v).trim(), ['DD-MM-YYYY', 'DD-MMM-YY', 'D-MMM-YY', 'YYYY-MM-DD'], true); if (!m.isValid()) throw new Error('bad date ' + v); return m.format('YYYY-MM-DD'); };
const s = v => (v === null || v === undefined ? '' : String(v).trim());
function ctrlPass(batchNo, center) {
    if (Number(batchNo) === 100) return `mock${center}`;
    let p = ''; for (let i = 0; i < 6; i++) p += Math.floor(Math.random() * 9) + 1; return p;
}

const wb = XLSX.readFile(SRC);
const sheet = n => XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: null, raw: false });
const centersSrc = sheet('examcenterdb').filter(r => s(r.center));
const batchSrc = sheet('batchdb');
const studSrc = sheet('students').filter(r => s(r.student_id));

const students = studSrc.map(r => ({
    student_id: s(r.student_id), password: s(r.password), instituteId: s(r.InstituteId) || null, batchNo: Number(r.batchNo),
    batchdate: d(r.batchdate), fullname: s(r.fullname), subjectsId: Number(r.subjectsId), courseId: 11, batch_year: s(r.batch_year) || BATCH_YEAR,
    loggedin: 0, done: 0, photo: s(r.photonew) || null, center: Number(r.center), reporting_time: t(r.reporting_time), start_time: t(r.start_time),
    end_time: t(r.end_time), day: Number(r.day) || 1, qset: Number(r.qset), base64: s(r.base64) || null, sign_base64: null,
    IsShorthand: 1, IsTypewriting: 0, departmentId: DEPT, disability: /none|^$|no/i.test(s(r.handicap || r.Handicap)) ? 0 : 1,
    mothername: s(r.mothername) || s(r.MothersName) || null,
}));
const usedBatches = new Set(students.map(x => x.batchNo));
const batches = batchSrc.filter(b => Number(b.batchNo) === 100 || usedBatches.has(Number(b.batchNo))).map(b => ({
    departmentId: DEPT, batchNo: Number(b.batchNo), batchdate: d(b.batchdate), reporting_time: t(b.reporting_time),
    start_time: t(b.start_time), end_time: t(b.end_time), batchstatus: 0,
}));
const centers = centersSrc.map(c => ({
    center: Number(c.center), centerpass: s(c.center_pass), center_name: s(c.center_name).slice(0, 100),
    center_address: s(c.center_address).slice(0, 255), pc_count: Number(c.pc_count) || null, max_pc: Number(c.max_pc) || null, district: s(c.DISTRICT) || null,
}));
const b100 = batches.find(b => b.batchNo === 100);
const mocks = [];
for (const c of centers) for (let i = 1; i <= 200; i++) {
    const subj = i <= 100 ? 40 : 41, n = i <= 100 ? i : i - 100;
    mocks.push({ student_id: String(c.center * 1000 + i), password: 'mock123', instituteId: c.center, batchNo: 100, batchdate: b100.batchdate,
        fullname: `Mock Student ${c.center}-${subj}-${n}`, subjectsId: subj, courseId: 11, batch_year: BATCH_YEAR, loggedin: 0, done: 0, photo: null,
        center: c.center, reporting_time: b100.reporting_time, start_time: b100.start_time, end_time: b100.end_time, day: 1, qset: 1, base64: null,
        sign_base64: null, IsShorthand: 1, IsTypewriting: 0, departmentId: DEPT, disability: 0, mothername: null });
}
const combos = new Set(students.map(x => `${x.center}|${x.batchNo}`)); centers.forEach(c => combos.add(`${c.center}|100`));
const controllers = [...combos].map(k => { const [center, batchNo] = k.split('|').map(Number);
    return { center, batchNo, controller_pass: ctrlPass(batchNo, center), district: (centers.find(c => c.center === center) || {}).district || null }; })
    .sort((a, b) => a.center - b.center || a.batchNo - b.batchNo);

const problems = [];
const ids = new Set(); students.forEach(x => { if (ids.has(x.student_id)) problems.push('duplicate student_id ' + x.student_id); ids.add(x.student_id); });
students.forEach(x => {
    if (!x.password) problems.push('no password ' + x.student_id);
    if (!x.base64 || !x.base64.startsWith('/9j/')) problems.push('photo missing ' + x.student_id);
    if (!centers.some(c => c.center === x.center)) problems.push(`center ${x.center} not in sheet`);
    const b = batches.find(b => b.batchNo === x.batchNo);
    if (!b) problems.push('batch missing ' + x.batchNo); else if (b.batchdate !== x.batchdate || b.start_time !== x.start_time) problems.push(`batch ${x.batchNo} time differs for ${x.student_id}`);
});

(async () => {
    const c = await mysql.createConnection(DB);
    const q = async (sql, p = []) => (await c.query(sql, p))[0];
    const [nmc] = await q("SELECT departmentPassword FROM departmentdb WHERE departmentName LIKE 'Nagpur%'");
    let keyOk = false; try { keyOk = decrypt(nmc.departmentPassword) === 'NPC@2026'; } catch { }
    if (!keyOk) problems.push('SECRET_KEY does not match this database');
    const [d17] = await q('SELECT departmentName, departmentPassword, logo FROM departmentdb WHERE departmentId = ?', [OLD_GCC]);
    const [d20] = await q('SELECT departmentId FROM departmentdb WHERE departmentId = ?', [DEPT]);
    if (d20) problems.push('department 20 already exists in skilmar26');
    const [mockAudioCount] = await q('SELECT COUNT(*) n FROM audiodb WHERE departmentId = ? AND subjectId IN (40,41) AND qset = 1', [OLD_GCC]);
    if (mockAudioCount.n !== 2) problems.push('dept 17 mock audio rows not found');
    const clash = await q('SELECT COUNT(*) n FROM students WHERE student_id IN (?)', [[...ids]]);
    if (clash[0].n) problems.push(`${clash[0].n} student_ids already exist`);
    const existingCenters = await q('SELECT center, departmentId FROM examcenterdb WHERE center IN (?)', [centers.map(x => x.center)]);
    const mock17ids = (await q('SELECT student_id FROM students WHERE departmentId = ? AND batchNo = 100', [OLD_GCC])).map(r => r.student_id);
    const mockClashOther = await q('SELECT COUNT(*) n FROM students WHERE student_id IN (?) AND NOT (departmentId = ? AND batchNo = 100)', [mocks.map(m => m.student_id), OLD_GCC]);
    if (mockClashOther[0].n) problems.push(`${mockClashOther[0].n} mock IDs used by non-dept-17-mock students`);
    const mock17Data = {};
    for (const [tb, col] of STUDENT_TABLES) { try { const [r] = await q(`SELECT COUNT(*) n FROM \`${tb}\` WHERE \`${col}\` IN (?)`, [[...mock17ids, ...mock17ids.map(String)]]); if (r.n) mock17Data[tb] = r.n; } catch { } }

    console.log(`TARGET ${DB.database} @ ${DB.host}`);
    console.log(`students ${students.length} | batches ${batches.map(b => b.batchNo + ' ' + b.batchdate).join(', ')} | controllers ${controllers.length} | mocks ${mocks.length}`);
    console.log(`centers to switch to dept 20: ${existingCenters.map(x => x.center + '(d' + x.departmentId + ')').join(' ')} | new centers: ${centers.filter(x => !existingCenters.some(e => e.center === x.center)).map(x => x.center).join(' ') || 'none'}`);
    console.log(`dept 17 mock accounts to remove: ${mock17ids.length} | their exam data: ${JSON.stringify(mock17Data)}`);
    console.log(`encryption key matches: ${keyOk}`);
    console.log(problems.length ? `PROBLEMS (${problems.length}):\n  ` + [...new Set(problems)].slice(0, 30).join('\n  ') : 'validation: OK');
    if (!COMMIT || problems.length) { if (COMMIT) console.log('NOT committing.'); await c.end(); return; }

    const backup = { at: new Date().toISOString(), db: DB.database,
        centers: await q('SELECT * FROM examcenterdb WHERE center IN (?)', [centers.map(x => x.center)]),
        mock17Students: await q('SELECT * FROM students WHERE departmentId = ? AND batchNo = 100', [OLD_GCC]), mock17Data: {} };
    for (const [tb, col] of STUDENT_TABLES) { try { const r = await q(`SELECT * FROM \`${tb}\` WHERE \`${col}\` IN (?)`, [[...mock17ids, ...mock17ids.map(String)]]); if (r.length) backup.mock17Data[tb] = r; } catch { } }
    const bk = path.join(BACKUP_DIR, `gcc20_skilmar26_backup_${Date.now()}.json`); fs.writeFileSync(bk, JSON.stringify(backup)); console.log('backup:', bk);

    try {
        await c.beginTransaction();
        await c.query(`INSERT INTO departmentdb (departmentId, login_id, examType, departmentName, departmentExam, departmentPassword, logo, departmentStatus)
                       VALUES (?, 1006, 'GCC', ?, ?, ?, ?, 1)`, [DEPT, d17.departmentName, EXAM_TITLE, d17.departmentPassword, d17.logo]);
        for (const x of centers) {
            if (existingCenters.some(e => e.center === x.center)) {
                await c.query('UPDATE examcenterdb SET departmentId = ?, centerpass = ?, center_name = ?, center_address = ?, pc_count = ?, max_pc = ? WHERE center = ?',
                    [DEPT, encrypt(x.centerpass), x.center_name, x.center_address, x.pc_count, x.max_pc, x.center]);
            } else {
                await c.query('INSERT INTO examcenterdb (center, departmentId, centerpass, center_name, center_address, pc_count, max_pc) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    [x.center, DEPT, encrypt(x.centerpass), x.center_name, x.center_address, x.pc_count, x.max_pc]);
            }
        }
        await c.query('INSERT INTO batchdb (departmentId, batchNo, batchdate, reporting_time, start_time, end_time, batchstatus) VALUES ?',
            [batches.map(x => [x.departmentId, x.batchNo, x.batchdate, x.reporting_time, x.start_time, x.end_time, x.batchstatus])]);
        await c.query('INSERT INTO controllerdb (center, batchNo, departmentId, controller_code, controller_name, controller_contact, controller_email, controller_pass, district) VALUES ?',
            [controllers.map(x => [x.center, x.batchNo, DEPT, 0, '0', 0, '0', encrypt(x.controller_pass), x.district])]);
        for (const [tb, col] of STUDENT_TABLES) {
            try { await c.query(`DELETE FROM \`${tb}\` WHERE \`${col}\` IN (?)`, [[...mock17ids, ...mock17ids.map(String)]]); } catch (e) { if (e.errno !== 1146) throw e; }
        }
        await c.query('DELETE FROM students WHERE departmentId = ? AND batchNo = 100', [OLD_GCC]);
        const cols = ['student_id', 'password', 'instituteId', 'batchNo', 'batchdate', 'fullname', 'subjectsId', 'courseId', 'batch_year', 'loggedin', 'done', 'photo',
            'center', 'reporting_time', 'start_time', 'end_time', 'day', 'qset', 'base64', 'sign_base64', 'IsShorthand', 'IsTypewriting', 'departmentId', 'disability', 'mothername'];
        const all = [...students, ...mocks];
        for (let i = 0; i < all.length; i += 200) {
            await c.query(`INSERT INTO students (${cols.join(', ')}) VALUES ?`, [all.slice(i, i + 200).map(x => cols.map(k => (k === 'password' ? encrypt(x.password) : x[k])))]);
        }
        const [src] = await c.query('SELECT * FROM audiodb WHERE departmentId = ? AND subjectId IN (40,41) AND qset = 1 ORDER BY subjectId', [OLD_GCC]);
        const acols = Object.keys(src[0]).filter(k => k !== 'id');
        await c.query(`INSERT INTO audiodb (${acols.join(', ')}) VALUES ?`, [src.map(r => acols.map(k => (k === 'departmentId' ? DEPT : r[k])))]);
        await c.commit();
        console.log('COMMITTED');
        fs.writeFileSync(path.join(BACKUP_DIR, 'gcc20_skilmar26_controller_passwords.json'), JSON.stringify(controllers.map(x => ({ center: x.center, batchNo: x.batchNo, pass: x.controller_pass })), null, 1));
    } catch (e) {
        await c.rollback(); console.error('FAILED - rolled back:', e.message); process.exitCode = 1;
    }
    await c.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
