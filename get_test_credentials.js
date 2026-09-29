/**
 * =============================================================
 *  TEST CREDENTIALS DUMP
 * =============================================================
 *  For each unique (subjectsId, qset, departmentId) combination,
 *  prints ONE sample student's:
 *     - student_id
 *     - decrypted student password
 *     - controllerdb password (decrypted) for that center/batch/dept
 *
 *  Usage:
 *    node get_test_credentials.js            # department 17 (default)
 *    node get_test_credentials.js 17         # a specific department
 *    node get_test_credentials.js all        # every department
 * =============================================================
 */

require('dotenv').config();
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const path = require('path');

const DB_CONFIG = {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
};
const SECRET_KEY = process.env.SECRET_KEY;
const key = crypto.createHash('sha256').update(SECRET_KEY).digest();

function decrypt(encryptedText) {
    if (typeof encryptedText !== 'string' || !encryptedText.includes(':')) return encryptedText;
    try {
        const [ivHex, encrypted] = encryptedText.split(':');
        const iv = Buffer.from(ivHex, 'hex');
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
        let decrypted = decipher.update(encrypted, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        try { return JSON.parse(decrypted); } catch { return decrypted; }
    } catch {
        return encryptedText; // leave as-is if it won't decrypt
    }
}

async function main() {
    const arg = (process.argv[2] || '17').toLowerCase();
    const deptFilter = arg === 'all' ? null : parseInt(arg, 10);

    const pool = mysql.createPool(DB_CONFIG);

    let where = '';
    const params = [];
    if (deptFilter !== null) { where = 'WHERE s.departmentId = ?'; params.push(deptFilter); }

    // one sample student per unique (subjectsId, qset, departmentId)
    const [combos] = await pool.query(`
        SELECT s.subjectsId, s.qset, s.departmentId,
               sub.subject_name,
               COUNT(*) AS student_count,
               MIN(s.student_id) AS sample_student_id
        FROM students s
        LEFT JOIN departmentdb d ON s.departmentId = d.departmentId
        LEFT JOIN subjectsdb sub ON s.subjectsId = sub.subjectId AND d.examType = sub.examType
        ${where}
        GROUP BY s.subjectsId, s.qset, s.departmentId
        ORDER BY s.departmentId, s.subjectsId, s.qset
    `, params);

    console.log(`\nDatabase : ${DB_CONFIG.database}@${DB_CONFIG.host}`);
    console.log(`Filter   : ${deptFilter === null ? 'ALL departments' : 'department ' + deptFilter}`);
    console.log(`Combos   : ${combos.length}\n`);

    const rows = [];
    for (const c of combos) {
        const [[stu]] = await pool.query(
            'SELECT student_id, fullname, center, batchNo, password FROM students WHERE student_id = ?',
            [c.sample_student_id]
        );
        if (!stu) continue;

        const [[ctrl]] = await pool.query(
            'SELECT controller_pass, controller_name FROM controllerdb WHERE center = ? AND batchNo = ? AND departmentId = ? LIMIT 1',
            [stu.center, stu.batchNo, c.departmentId]
        );

        rows.push({
            dept: c.departmentId,
            subjectsId: c.subjectsId,
            qset: c.qset,
            subject: c.subject_name || '',
            student_id: String(stu.student_id),
            student_pass: String(decrypt(stu.password)),
            center: stu.center,
            batch: stu.batchNo,
            controller_pass: ctrl ? String(decrypt(ctrl.controller_pass)) : 'NO CONTROLLER ROW',
            students: c.student_count,
        });
    }

    console.table(rows);

    // ── Write Excel ──
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Test Credentials');
    ws.columns = [
        { header: 'Dept', key: 'dept', width: 6 },
        { header: 'SubjectId', key: 'subjectsId', width: 10 },
        { header: 'QSet', key: 'qset', width: 6 },
        { header: 'Subject', key: 'subject', width: 28 },
        { header: 'Student ID', key: 'student_id', width: 16 },
        { header: 'Student Password', key: 'student_pass', width: 18 },
        { header: 'Controller Password', key: 'controller_pass', width: 20 },
        { header: 'Center', key: 'center', width: 9 },
        { header: 'Batch', key: 'batch', width: 8 },
        { header: 'Students', key: 'students', width: 10 },
    ];
    // force text so long numeric IDs/passwords aren't mangled by Excel
    ['student_id', 'student_pass', 'controller_pass'].forEach(k => {
        ws.getColumn(k).numFmt = '@';
    });
    rows.forEach(r => ws.addRow(r));

    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } };
    header.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.autoFilter = { from: 'A1', to: 'J1' };

    const suffix = deptFilter === null ? 'all' : String(deptFilter);
    const outPath = path.join(__dirname, `test_credentials_dept${suffix}.xlsx`);
    await wb.xlsx.writeFile(outPath);
    console.log(`\n✓ Excel saved: ${outPath}`);

    await pool.end();
}

main().catch(err => { console.error('Fatal error:', err); process.exit(1); });
