// Check a Charity Commissioner workbook (dept 18) for problems and compare it with the live DB.
// Read-only. Usage: node _check_charity_sheet.js "<workbook.xlsx>"
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');

const SRC = process.argv[2];
const IMG_DIR = 'C:/freelancer/kk exams software/dept18-19data/processed/A';
const DEPT = 18;
const SUBJECT_ID = { E100: 52, E120: 53, M100: 62, M120: 63 };

const wb = XLSX.readFile(SRC);
const rows = XLSX.utils.sheet_to_json(wb.Sheets.students, { defval: null, raw: true }).filter(r => r.APPLICATION_NUMBER);
const batches = XLSX.utils.sheet_to_json(wb.Sheets.batchdb, { defval: null, raw: true }).filter(b => b.batchNo);
const centers = XLSX.utils.sheet_to_json(wb.Sheets.examcenterdb, { defval: null, raw: true }).filter(c => c.center);
const issues = [];
const issue = (kind, msg) => issues.push([kind, msg]);
const s = v => (v == null ? '' : String(v).trim());

// ---- sheet checks ----
const dupes = (key) => {
    const c = {};
    rows.forEach(r => { const k = s(r[key]); c[k] = (c[k] || 0) + 1; });
    return Object.entries(c).filter(([k, n]) => n > 1);
};
for (const key of ['student_id', 'APPLICATION_NUMBER', 'Registration Number']) {
    const d = dupes(key);
    if (d.length) issue('ERROR', `duplicate ${key}: ${d.slice(0, 10).map(([k, n]) => `${k} x${n}`).join(', ')}`);
}
const batchNos = new Set(batches.map(b => Number(b.batchNo)));
const centerOf = Object.fromEntries(centers.map(c => [Number(c.center), c]));
for (const r of rows) {
    const id = s(r.student_id), subj = s(r.Subject), sid = Number(r.subjectsId), center = Number(r.center), who = `${id} ${s(r.fullname)}`;
    if (SUBJECT_ID[subj] !== sid) issue('ERROR', `${who}: Subject ${subj} but subjectsId ${sid}`);
    if (!/^\d{12}$/.test(id) || !id.startsWith(`${center}${sid}`)) issue('ERROR', `${who}: student_id does not start with center ${center} + subject ${sid}`);
    if (s(r.seat_no) !== id) issue('ERROR', `${who}: seat_no ${s(r.seat_no)} differs from student_id`);
    if (String(center).slice(2, 4) !== String(DEPT)) issue('ERROR', `${who}: center ${center} is not a dept ${DEPT} center`);
    if (!centerOf[center]) issue('ERROR', `${who}: center ${center} not in examcenterdb sheet`);
    if (!batchNos.has(Number(r.batchNo))) issue('ERROR', `${who}: batch ${r.batchNo} not in batchdb sheet`);
    if (!s(r.fullname)) issue('ERROR', `row ${r['Sr. No']}: empty name`);
    const post = s(r.name_of_the_post).toLowerCase(), speed = Number(subj.slice(1));
    if ((post.includes('lower') && speed !== 100) || (post.includes('higher') && speed !== 120)) issue('WARN', `${who}: post "${s(r.name_of_the_post).slice(0, 30)}" but subject ${subj}`);
    if (!fs.existsSync(path.join(IMG_DIR, 'photos', s(r.photo)))) issue('ERROR', `${who}: photo file ${s(r.photo)} missing`);
    if (!fs.existsSync(path.join(IMG_DIR, 'signs', s(r.sign)))) issue('ERROR', `${who}: sign file ${s(r.sign)} missing`);
    if (r.qsetnew != null && s(r.qsetnew) !== s(r.qset)) issue('INFO', `${who}: qset ${s(r.qset)} vs qsetnew ${s(r.qsetnew)}`);
}

// qsets: one pair per batch + subject, neighbours (center > batch > seat order) never share a set
const pairs = {};
rows.forEach(r => { const k = `${r.batchNo}|${s(r.Subject)}`; (pairs[k] = pairs[k] || new Set()).add(Number(r.qset)); });
for (const [k, v] of Object.entries(pairs)) if (v.size !== 2) issue('ERROR', `batch ${k.replace('|', ' ')}: sets ${[...v].sort().join(',')} (expected exactly 2)`);
const order = [...rows].sort((a, b) => Number(a.center) - Number(b.center) || Number(a.batchNo) - Number(b.batchNo) || s(a.seat_no).localeCompare(s(b.seat_no)));
const sameNeighbour = {};
for (let i = 1; i < order.length; i++) {
    const a = order[i - 1], b = order[i];
    if (a.center === b.center && a.batchNo === b.batchNo && s(a.Subject) === s(b.Subject) && s(a.qset) === s(b.qset)) {
        const k = `${b.center} batch ${b.batchNo} ${s(b.Subject)}`; sameNeighbour[k] = (sameNeighbour[k] || 0) + 1;
    }
}
for (const [k, n] of Object.entries(sameNeighbour)) issue('ERROR', `${k}: ${n} neighbours share a set`);
// qset pair reused on another day / in more than 2 batches
const pairBatches = {};
rows.forEach(r => { const k = `${s(r.Subject)} q${r.qset}`; (pairBatches[k] = pairBatches[k] || new Set()).add(Number(r.batchNo)); });
for (const [k, v] of Object.entries(pairBatches)) {
    const bs = [...v].sort();
    if (new Set(bs.map(b => Math.floor(b / 100))).size > 1) issue('WARN', `${k} used on more than one day: batches ${bs.join(',')}`);
    else if (bs.length > 2) issue('WARN', `${k} used in ${bs.length} batches: ${bs.join(',')}`);
}
// seats
const seats = {};
rows.forEach(r => { const k = `${r.batchNo}|${r.center}`; seats[k] = (seats[k] || 0) + 1; });
for (const [k, n] of Object.entries(seats)) {
    const [b, c] = k.split('|').map(Number), ce = centerOf[c];
    if (!ce) continue;
    if (n > Number(ce.max_pc)) issue('ERROR', `batch ${b} center ${c}: ${n} students > max_pc ${ce.max_pc}`);
    else if (n > Number(ce.pc_count)) issue('WARN', `batch ${b} center ${c}: ${n} students > ${ce.pc_count} PCs (max_pc ${ce.max_pc})`);
}

// ---- compare with live DB (match by registration number = photo name) ----
(async () => {
    const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE, dateStrings: true });
    const [db] = await c.query('SELECT student_id, batchNo, subjectsId, qset, center, fullname, mothername, disability, photo, password FROM students WHERE departmentId = ? AND batchNo <> 100', [DEPT]);
    const byPhoto = Object.fromEntries(db.map(d => [d.photo, d]));
    const sheetPhotos = new Set(rows.map(r => s(r.photo)));
    const diff = { new: [], removed: db.filter(d => !sheetPhotos.has(d.photo)).map(d => d.student_id), id: 0, batch: 0, subject: 0, qset: 0, center: 0, name: 0, mother: 0, disability: 0 };
    const examples = {};
    for (const r of rows) {
        const d = byPhoto[s(r.photo)];
        if (!d) { diff.new.push(s(r.student_id)); continue; }
        const cmp = { id: [d.student_id, s(r.student_id)], batch: [d.batchNo, Number(r.batchNo)], subject: [d.subjectsId, Number(r.subjectsId)],
            qset: [d.qset, Number(r.qset)], center: [d.center, Number(r.center)], name: [d.fullname, s(r.fullname)],
            mother: [d.mothername || '', s(r['MOTHER NAME'])], disability: [d.disability, s(r.disability).toLowerCase() === 'yes' ? 1 : 0] };
        for (const [k, [a, b]] of Object.entries(cmp)) if (String(a) !== String(b)) { diff[k]++; (examples[k] = examples[k] || []).length < 3 && examples[k].push(`${a} -> ${b}`); }
    }
    const [[act]] = await c.query(`SELECT COUNT(*) n FROM studentlogs l JOIN students s ON s.student_id = l.student_id WHERE s.departmentId = ? AND s.batchNo <> 100`, [DEPT]);
    const [dbBatches] = await c.query('SELECT batchNo, DATE_FORMAT(batchdate, "%Y-%m-%d") d, start_time FROM batchdb WHERE departmentId = ? ORDER BY batchNo', [DEPT]);
    await c.end();

    console.log(`SHEET ${path.basename(SRC)}: ${rows.length} students, ${batches.length} batches, ${centers.length} centers`);
    const byKind = k => issues.filter(i => i[0] === k);
    for (const k of ['ERROR', 'WARN', 'INFO']) {
        const list = byKind(k);
        console.log(`\n${k}: ${list.length}`);
        list.slice(0, 40).forEach(i => console.log('  ' + i[1]));
        if (list.length > 40) console.log(`  ... ${list.length - 40} more`);
    }
    console.log('\nqset pairs per batch + subject:', Object.entries(pairs).sort().map(([k, v]) => `${k.replace('|', ' ')}=${[...v].sort().join('/')}`).join('  '));
    console.log('\nDIFF sheet vs live DB (dept 18):');
    console.log(`  new in sheet: ${diff.new.length} | in DB but not in sheet: ${diff.removed.length}`);
    for (const k of ['id', 'batch', 'subject', 'qset', 'center', 'name', 'mother', 'disability']) console.log(`  ${k} changed: ${diff[k]}${examples[k] ? '   e.g. ' + examples[k].join(' | ') : ''}`);
    console.log(`  exam activity already recorded for real students: ${act.n}`);
    console.log('  DB batches:', dbBatches.map(b => `${b.batchNo}@${b.d}`).join(' '));
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
