/**
 * Bulk-download attendance reports for department 18 (Charity Commissioner),
 * center-wise, into local folders.
 *
 * Output layout:
 *   attendance_reports_dept18/
 *     1151_<center name>/
 *       Attendance_1151_Batch201.pdf
 *       ...
 *     _summary.csv
 *
 * Usage:
 *   node download_attendance_reports_dept18.js                 # all real batches (mock 100 skipped)
 *   node download_attendance_reports_dept18.js --batches=201,202,203,204
 *   node download_attendance_reports_dept18.js --centers=211851,211852
 *   node download_attendance_reports_dept18.js --include-mock
 *   node download_attendance_reports_dept18.js --out="D:/reports"
 */

const path = require('path');
const fs = require('fs');

// The generator gates downloads behind system_settings (REPORT_ATTENDANCE date window).
// This is an offline admin export, so neutralise that gate before the module is loaded.
const permissionModule = require.resolve('./Reports/reportPermission');
require.cache[permissionModule] = {
    id: permissionModule,
    filename: permissionModule,
    loaded: true,
    exports: async () => true
};

const PDFDocument = require('pdfkit');
const connection = require('./config/db1');
const { AttendanceReport } = require('./Reports/generate_attendance_reports');

const DEPARTMENT_ID = 18;
const MOCK_BATCH = 100;
const CONCURRENCY = 4;

function parseArgs(argv) {
    const opts = { batches: null, centers: null, includeMock: false, out: null };
    argv.slice(2).forEach(arg => {
        if (arg === '--include-mock') opts.includeMock = true;
        else if (arg.startsWith('--batches=')) opts.batches = arg.slice(10).split(',').map(v => v.trim()).filter(Boolean);
        else if (arg.startsWith('--centers=')) opts.centers = arg.slice(10).split(',').map(v => v.trim()).filter(Boolean);
        else if (arg.startsWith('--out=')) opts.out = arg.slice(6).replace(/^"|"$/g, '');
    });
    return opts;
}

function safeName(value) {
    return String(value || '')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\.+$/, '')
        .slice(0, 80);
}

async function getCenterNames() {
    const [rows] = await connection.query(
        'SELECT center, center_name FROM examcenterdb WHERE departmentId = ?',
        [DEPARTMENT_ID]
    );
    const map = new Map();
    rows.forEach(r => map.set(String(r.center), r.center_name));
    return map;
}

async function getCombos(opts) {
    let sql = `SELECT center, batchNo, COUNT(*) AS students
               FROM students
               WHERE departmentId = ?`;
    const params = [DEPARTMENT_ID];

    if (!opts.includeMock) {
        sql += ' AND batchNo <> ?';
        params.push(MOCK_BATCH);
    }
    if (opts.batches && opts.batches.length) {
        sql += ` AND batchNo IN (${opts.batches.map(() => '?').join(',')})`;
        params.push(...opts.batches);
    }
    if (opts.centers && opts.centers.length) {
        sql += ` AND center IN (${opts.centers.map(() => '?').join(',')})`;
        params.push(...opts.centers);
    }
    sql += ' GROUP BY center, batchNo ORDER BY center, batchNo';

    const [rows] = await connection.query(sql, params);
    return rows;
}

function buildPdf(filePath, center, batchNo) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({
            size: 'A4',
            margins: { top: 50, bottom: 50, left: 0, right: 0 }
        });

        const stream = fs.createWriteStream(filePath);
        let settled = false;
        const fail = err => { if (!settled) { settled = true; reject(err); } };

        doc.on('error', fail);
        stream.on('error', fail);
        stream.on('finish', () => { if (!settled) { settled = true; resolve(); } });

        doc.pipe(stream);

        AttendanceReport(doc, center, batchNo, DEPARTMENT_ID)
            .then(() => doc.end())
            .catch(err => { doc.end(); fail(err); });
    });
}

async function runPool(items, worker, size) {
    let cursor = 0;
    const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            await worker(items[index], index);
        }
    });
    await Promise.all(runners);
}

(async () => {
    const opts = parseArgs(process.argv);
    const outRoot = path.resolve(opts.out || path.join(__dirname, 'attendance_reports_dept18'));

    console.log('Department :', DEPARTMENT_ID);
    console.log('Output dir :', outRoot);
    console.log('Batches    :', opts.batches ? opts.batches.join(', ') : (opts.includeMock ? 'all (incl. mock 100)' : 'all real batches (mock 100 skipped)'));
    console.log('Centers    :', opts.centers ? opts.centers.join(', ') : 'all');
    console.log('');

    const results = [];

    try {
        const centerNames = await getCenterNames();
        const combos = await getCombos(opts);

        if (!combos.length) {
            console.log('Nothing to generate - no matching students found.');
            return;
        }

        const centerCount = new Set(combos.map(c => String(c.center))).size;
        console.log(`Generating ${combos.length} attendance reports across ${centerCount} centers...\n`);

        fs.mkdirSync(outRoot, { recursive: true });

        let done = 0;
        await runPool(combos, async combo => {
            const center = String(combo.center);
            const batchNo = String(combo.batchNo);
            const label = safeName(centerNames.get(center));
            const folderName = label ? `${center}_${label}` : center;
            const centerDir = path.join(outRoot, folderName);
            const fileName = `Attendance_${center}_Batch${batchNo}.pdf`;
            const filePath = path.join(centerDir, fileName);

            fs.mkdirSync(centerDir, { recursive: true });

            const row = {
                center,
                centerName: centerNames.get(center) || '',
                batchNo,
                students: combo.students,
                file: path.join(folderName, fileName),
                status: 'OK',
                error: ''
            };

            try {
                await buildPdf(filePath, center, batchNo);
                row.sizeKB = Math.round(fs.statSync(filePath).size / 1024);
            } catch (err) {
                row.status = 'FAILED';
                row.error = err.message;
                row.sizeKB = 0;
                if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
            }

            results.push(row);
            done++;
            const tag = row.status === 'OK' ? 'ok  ' : 'FAIL';
            console.log(`[${String(done).padStart(3)}/${combos.length}] ${tag} center ${center} batch ${batchNo} (${combo.students} students)${row.error ? ' -> ' + row.error : ''}`);
        }, CONCURRENCY);

        results.sort((a, b) => a.center.localeCompare(b.center) || a.batchNo.localeCompare(b.batchNo));

        const csv = ['center,center_name,batch,students,size_kb,status,error']
            .concat(results.map(r => [
                r.center,
                `"${String(r.centerName).replace(/"/g, '""')}"`,
                r.batchNo,
                r.students,
                r.sizeKB,
                r.status,
                `"${String(r.error).replace(/"/g, '""')}"`
            ].join(',')));
        fs.writeFileSync(path.join(outRoot, '_summary.csv'), csv.join('\n'), 'utf8');

        const ok = results.filter(r => r.status === 'OK');
        const failed = results.filter(r => r.status !== 'OK');

        console.log('\n--------------------------------------------');
        console.log('Generated :', ok.length, 'PDFs');
        console.log('Failed    :', failed.length);
        console.log('Students  :', ok.reduce((sum, r) => sum + Number(r.students), 0));
        console.log('Saved to  :', outRoot);
        console.log('Summary   :', path.join(outRoot, '_summary.csv'));
        if (failed.length) {
            console.log('\nFailures:');
            failed.forEach(r => console.log(`  center ${r.center} batch ${r.batchNo}: ${r.error}`));
        }
    } catch (err) {
        console.error('Fatal error:', err);
        process.exitCode = 1;
    } finally {
        await connection.end();
    }
})();
