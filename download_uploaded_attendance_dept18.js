/**
 * Download the attendance reports the CENTERS UPLOADED (filled/signed scans) for
 * department 18, center-wise, into local folders.
 *
 * These are the real submitted documents from the `attendance_reports` table
 * (uploaded via the center's "Attendance Report" tab) - NOT the system-generated
 * blank rolls produced by download_attendance_reports_dept18.js.
 *
 * Output layout:
 *   uploaded_attendance_dept18/
 *     1151_<center name>/
 *       1151_Batch201_P18_A4_attendance.pdf
 *       ...
 *     _summary.csv
 *
 * Usage:
 *   node download_uploaded_attendance_dept18.js
 *   node download_uploaded_attendance_dept18.js --batches=201,202,203,204
 *   node download_uploaded_attendance_dept18.js --centers=211851,211852
 *   node download_uploaded_attendance_dept18.js --include-mock
 *   node download_uploaded_attendance_dept18.js --base=http://13.204.48.33:3000
 *   node download_uploaded_attendance_dept18.js --out="D:/reports"
 */

const path = require('path');
const fs = require('fs');
const axios = require('axios');
const connection = require('./config/db1');

const DEPARTMENT_ID = 18;
const MOCK_BATCH = '100';
const DEFAULT_BASE = 'https://www.shorthandonlineexam.in';
const CONCURRENCY = 5;

function parseArgs(argv) {
    const opts = { batches: null, centers: null, includeMock: false, out: null, base: DEFAULT_BASE };
    argv.slice(2).forEach(arg => {
        if (arg === '--include-mock') opts.includeMock = true;
        else if (arg.startsWith('--batches=')) opts.batches = arg.slice(10).split(',').map(v => v.trim()).filter(Boolean);
        else if (arg.startsWith('--centers=')) opts.centers = arg.slice(10).split(',').map(v => v.trim()).filter(Boolean);
        else if (arg.startsWith('--out=')) opts.out = arg.slice(6).replace(/^"|"$/g, '');
        else if (arg.startsWith('--base=')) opts.base = arg.slice(7).replace(/^"|"$/g, '').replace(/\/+$/, '');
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

async function getReports(opts) {
    let sql = `SELECT center, batchNo, present_count, absent_count, report_date, upload_time, attendance_pdf
               FROM attendance_reports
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
    sql += ' ORDER BY center, batchNo';

    const [rows] = await connection.query(sql, params);
    return rows;
}

async function downloadTo(url, filePath) {
    const response = await axios({
        method: 'get',
        url,
        responseType: 'arraybuffer',
        timeout: 120000,
        maxContentLength: 200 * 1024 * 1024,
        validateStatus: s => s === 200
    });

    const buffer = Buffer.from(response.data);

    // The SPA catch-all route returns index.html with HTTP 200 for a missing file,
    // so a 200 alone does not mean we got a PDF. Check the magic bytes.
    if (buffer.slice(0, 4).toString('latin1') !== '%PDF') {
        throw new Error(`not a PDF (got ${buffer.length} bytes, starts with "${buffer.slice(0, 20).toString('latin1').replace(/\s+/g, ' ')}")`);
    }

    fs.writeFileSync(filePath, buffer);
    return buffer.length;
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
    const outRoot = path.resolve(opts.out || path.join(__dirname, 'uploaded_attendance_dept18'));

    console.log('Source     : attendance_reports table (center-uploaded PDFs)');
    console.log('Department :', DEPARTMENT_ID);
    console.log('Server     :', opts.base);
    console.log('Output dir :', outRoot);
    console.log('Batches    :', opts.batches ? opts.batches.join(', ') : (opts.includeMock ? 'all (incl. mock 100)' : 'all real batches (mock 100 skipped)'));
    console.log('Centers    :', opts.centers ? opts.centers.join(', ') : 'all');
    console.log('');

    const results = [];

    try {
        const centerNames = await getCenterNames();
        const reports = await getReports(opts);

        if (!reports.length) {
            console.log('Nothing to download - no uploaded attendance reports matched.');
            return;
        }

        const centerCount = new Set(reports.map(r => String(r.center))).size;
        console.log(`Downloading ${reports.length} uploaded reports across ${centerCount} centers...\n`);

        fs.mkdirSync(outRoot, { recursive: true });

        let done = 0;
        await runPool(reports, async report => {
            const center = String(report.center);
            const batchNo = String(report.batchNo);
            const label = safeName(centerNames.get(center));
            const folderName = label ? `${center}_${label}` : center;
            const centerDir = path.join(outRoot, folderName);
            const fileName = `${center}_Batch${batchNo}_P${report.present_count}_A${report.absent_count}_attendance.pdf`;
            const filePath = path.join(centerDir, fileName);

            fs.mkdirSync(centerDir, { recursive: true });

            const relative = String(report.attendance_pdf || '');
            const url = opts.base + (relative.startsWith('/') ? relative : '/' + relative);

            const row = {
                center,
                centerName: centerNames.get(center) || '',
                batchNo,
                present: report.present_count,
                absent: report.absent_count,
                reportDate: report.report_date ? new Date(report.report_date).toISOString().slice(0, 19).replace('T', ' ') : '',
                file: path.join(folderName, fileName),
                sourceUrl: url,
                sizeKB: 0,
                status: 'OK',
                error: ''
            };

            if (!relative) {
                row.status = 'NO_FILE';
                row.error = 'attendance_pdf is empty in DB';
            } else {
                try {
                    const bytes = await downloadTo(url, filePath);
                    row.sizeKB = Math.round(bytes / 1024);
                } catch (err) {
                    row.status = 'FAILED';
                    row.error = err.message;
                    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
                }
            }

            results.push(row);
            done++;
            const tag = row.status === 'OK' ? 'ok  ' : row.status;
            console.log(`[${String(done).padStart(3)}/${reports.length}] ${tag} center ${center} batch ${batchNo} P=${report.present_count} A=${report.absent_count}${row.error ? ' -> ' + row.error : ''}`);
        }, CONCURRENCY);

        results.sort((a, b) => a.center.localeCompare(b.center) || a.batchNo.localeCompare(b.batchNo));

        const csv = ['center,center_name,batch,present,absent,report_date,size_kb,status,error,file']
            .concat(results.map(r => [
                r.center,
                `"${String(r.centerName).replace(/"/g, '""')}"`,
                r.batchNo,
                r.present,
                r.absent,
                r.reportDate,
                r.sizeKB,
                r.status,
                `"${String(r.error).replace(/"/g, '""')}"`,
                `"${String(r.file).replace(/"/g, '""')}"`
            ].join(',')));
        fs.writeFileSync(path.join(outRoot, '_summary.csv'), csv.join('\n'), 'utf8');

        const ok = results.filter(r => r.status === 'OK');
        const bad = results.filter(r => r.status !== 'OK');

        console.log('\n--------------------------------------------');
        console.log('Downloaded :', ok.length, 'PDFs');
        console.log('Problems   :', bad.length);
        console.log('Present    :', ok.reduce((s, r) => s + Number(r.present || 0), 0));
        console.log('Absent     :', ok.reduce((s, r) => s + Number(r.absent || 0), 0));
        console.log('Saved to   :', outRoot);
        console.log('Summary    :', path.join(outRoot, '_summary.csv'));
        if (bad.length) {
            console.log('\nProblems:');
            bad.forEach(r => console.log(`  center ${r.center} batch ${r.batchNo} [${r.status}]: ${r.error}`));
        }
    } catch (err) {
        console.error('Fatal error:', err);
        process.exitCode = 1;
    } finally {
        await connection.end();
    }
})();
