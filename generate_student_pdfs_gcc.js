// Result PDFs for a GCC department, one per student, read from the CHECKING DB (.env.checking).
//
// The marks on the PDF are the marks the checking app's Marks Calculation page shows, because
// this script runs the same pieces the app does:
//   rows       -> fetchReviewRows (controllers/expertAuthentication/studentSpecific.js), table modreviewlog,
//                 so the moderators' ignore lists (modreviewlog.QPA / QPB) are used
//   comparison -> api_fixed_v7.py /compare-batch (text1 = candidate, text2 = model answer, as in the app)
//   scoring    -> services/marksCalculation.js processBatchResults (50 - mistakes/3 per passage, rounding, grace)
// The page layout is the agreed student PDF format (Downloads/23516109221.pdf): passage pages, Summary, Note.
//
//   python api_fixed_v7.py                                   (leave running, port 5002)
//   node generate_student_pdfs_gcc.js 20                     -> student_pdfs_dept20/<student_id>.pdf + student_pdfs_dept20_results.xlsx
//   node generate_student_pdfs_gcc.js 20 --students=2011201001,2011201002   (only these students)
//   node generate_student_pdfs_gcc.js 20 --workers=3                        (comparison processes, default 3)
// Comparison results are cached by their exact inputs (answer, model answer, ignore list), so a rerun only
// sends what changed - e.g. a student whose ignore list a moderator edited.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

// Point config/db1 at the checking DB before anything loads it (dotenv never overrides a set variable).
const CHECK = dotenv.parse(fs.readFileSync(path.join(__dirname, '.env.checking')));
process.env.DB_HOST = CHECK.DB_HOST.replace(/"/g, '');
for (const k of ['DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_DATABASE']) process.env[k] = CHECK[k] || '';

const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const pool = require('./config/db1');
const { fetchReviewRows } = require('./controllers/expertAuthentication/studentSpecific');
const marks = require('./services/marksCalculation');

const DEPT = Number(process.argv[2]);
const ONLY = (process.argv.find(a => a.startsWith('--students=')) || '').slice(11).split(',').filter(Boolean);
const COMPARE_API = process.env.COMPARE_API_URL || 'http://localhost:5002';
const CHUNK = 30;           // students per /compare-batch request
// Each worker is a full Python process (~300 MB); 20 of them froze this machine (MemoryError), so keep it small.
const MAX_WORKERS = Number((process.argv.find(a => a.startsWith('--workers=')) || '').slice(10)) || 3;
const OUT_DIR = path.join(__dirname, `student_pdfs_dept${DEPT}`);
const RESULTS_XLSX = path.join(__dirname, `student_pdfs_dept${DEPT}_results.xlsx`);
const CACHE_FILE = path.join(os.tmpdir(), `gcc-pdf-compare-cache-dept${DEPT}.jsonl`);
const FONT = path.join(__dirname, 'fonts', 'NotoSansDevanagari-Regular.ttf');

const cleanText = text => (text == null ? '' : String(text)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F‌‍]/g, '')
    .replace(/_x[0-9A-Fa-f]{4}_?/g, ''));
// Model answers carry /  //  ///  //// markers; drop every run of slashes from the printed text (the
// comparison service already strips them, so this changes only what the PDF shows, not the marks).
const cleanModelText = text => cleanText(text)
    .replace(/[ \t]*\/+[ \t]*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
const hasAttempt = v => v != null && String(v).trim() !== '';
const fmtList = arr => arr.map(i => (Array.isArray(i) ? `${i[0]} -> ${i[1]}` : i)).join(', ');

// ── comparison, with a cache keyed by the exact inputs ──
const cacheKey = item => crypto.createHash('sha1').update(JSON.stringify([item.text1, item.text2, item.ignore_list])).digest('hex');
const cache = new Map();
if (fs.existsSync(CACHE_FILE)) {
    for (const line of fs.readFileSync(CACHE_FILE, 'utf8').split('\n')) {
        if (!line) continue;
        try { const { k, r } = JSON.parse(line); cache.set(k, r); } catch { /* torn last line from an interrupted run */ }
    }
}

async function compareItems(items) {
    const out = {}, todo = [];
    for (const item of items) {
        const hit = cache.get(cacheKey(item));
        if (hit) out[item.id] = hit; else todo.push(item);
    }
    if (!todo.length) return out;
    const res = await fetch(`${COMPARE_API}/compare-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: todo, max_workers: MAX_WORKERS })
    });
    if (!res.ok) throw new Error(`comparison service HTTP ${res.status}`);
    const data = await res.json();
    if (!data.success) throw new Error('comparison service reported failure for the batch');
    const byId = new Map(todo.map(i => [i.id, i]));
    const lines = [];
    for (const r of data.results || []) {
        if (!r.success) continue;
        out[r.id] = r.result;
        const k = cacheKey(byId.get(r.id));
        cache.set(k, r.result);
        lines.push(JSON.stringify({ k, r: r.result }));
    }
    if (lines.length) fs.appendFileSync(CACHE_FILE, lines.join('\n') + '\n');
    return out;
}

// ── PDF, in the agreed format ──
function writePassage(doc, label, studentAnswer, modelAnswer, apiResult, p) {
    // p = this passage's figures from processBatchResults: { marks, total }
    if (!hasAttempt(studentAnswer) || !hasAttempt(modelAnswer)) {
        doc.fontSize(12).text(`${label} - No data available`, { align: 'justify' });
        return;
    }

    doc.fontSize(14).text(label, { align: 'justify' });
    doc.fontSize(12).text(`Marks: ${Number(p.marks).toFixed(2)}/50`, { align: 'justify' });
    doc.moveDown();

    doc.fontSize(12).text('Student Answer:', { align: 'justify' });
    doc.moveDown();
    doc.fontSize(10).text(cleanText(studentAnswer), { align: 'justify' });
    doc.moveDown();

    doc.fontSize(12).text('Model Answer:', { align: 'justify' });
    doc.moveDown();
    doc.fontSize(10).text(cleanModelText(modelAnswer), { align: 'justify' });
    doc.moveDown();

    doc.fontSize(10).text('Comparison Results:', { align: 'justify' });
    doc.moveDown();

    if (apiResult && Array.isArray(apiResult.colored_words)) {
        let isFirstWord = true;
        apiResult.colored_words.forEach(word => {
            const options = { continued: true };
            if (isFirstWord) { options.align = 'justify'; isFirstWord = false; }
            const color = word.color === 'red' ? 'red' : word.color === 'green' ? 'green' : 'black';
            doc.fillColor(color).text(cleanText(word.word) + ' ', options);
        });
    } else {
        doc.text('Error: Unable to process comparison or API call failed');
    }
    doc.fillColor('black').text('');
    doc.moveDown();

    // In the app's order (text1 = candidate) the service's "missed" list holds the candidate's extra
    // words and its "added" list the omitted words - the same mapping as the app's Student-wise report.
    const extra = apiResult.missed || [];
    const omitted = apiResult.added || [];
    const spelling = apiResult.spelling || [];
    const grammar = apiResult.grammar || [];

    doc.fontSize(12).text('Summary of Mistakes:', { align: 'justify' });
    doc.moveDown();
    doc.fontSize(10).text(`Total mistakes: ${p.total} (Marks deducted: ${(p.total / 3).toFixed(2)})`, { align: 'justify' });
    doc.moveDown();
    doc.text(`Extra Added Words (${extra.length}): ${fmtList(extra) || 'None'}`, { align: 'justify' });
    doc.moveDown();
    doc.text(`Omitted Words (${omitted.length}): ${fmtList(omitted) || 'None'}`, { align: 'justify' });
    doc.moveDown();
    doc.text(`Spelling changes (${spelling.length}): ${fmtList(spelling) || 'None'}`, { align: 'justify' });
    doc.moveDown();
    doc.text(`Grammar errors (${grammar.length}): ${fmtList(grammar) || 'None'}`, { align: 'justify' });
    doc.moveDown();
}

function writePdf(file, row, mA, mB, r) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ font: FONT });
        const stream = fs.createWriteStream(file);
        stream.on('finish', resolve);
        stream.on('error', reject);
        doc.on('error', reject);
        doc.pipe(stream);

        doc.fontSize(14).text(`Seat No: ${row.student_id}  Subject Name: ${row.subject_name || row.subjectId}`, { align: 'justify' });
        doc.moveDown();

        writePassage(doc, 'Passage A', row.passageA, row.ansPassageA, mA, { marks: r.marksA, total: r.totalA });
        doc.addPage();
        writePassage(doc, 'Passage B', row.passageB, row.ansPassageB, mB, { marks: r.marksB, total: r.totalB });

        // Summary page. Result is the app's (it includes up to 2 grace marks); grace itself is not printed.
        doc.addPage();
        doc.fontSize(14).text('Summary', { align: 'center' });
        doc.moveDown();
        doc.fontSize(12).text(`Passage A Marks: ${Number(r.marksA).toFixed(2)}/50  (Rounded: ${Number(r.roundedA).toFixed(1)})`, { align: 'justify' });
        doc.text(`Passage B Marks: ${Number(r.marksB).toFixed(2)}/50  (Rounded: ${Number(r.roundedB).toFixed(1)})`, { align: 'justify' });
        doc.text(`Total Marks: ${Number(r.marks).toFixed(2)}/100  (Rounded Total: ${Number(r.roundedTotal).toFixed(1)})`, { align: 'justify' });
        doc.moveDown();
        doc.text(`Result: ${r.result === 'PASS' ? 'Pass' : 'Fail'}`, { align: 'justify' });
        doc.text('(Pass criteria: Each passage rounded >= 15, Total rounded >= 50)', { align: 'justify' });

        // Note page
        doc.addPage();
        doc.fontSize(12).text('Note:', { align: 'justify' });
        doc.fillColor('red').text('• Words in red color represent EXTRA words added by the candidate', { align: 'justify', continued: false });
        doc.fillColor('green').text("• Words in green color represent OMITTED words (missing from the candidate's answer)", { align: 'justify', continued: false });
        doc.fillColor('black').text('• Words with ', { align: 'justify', continued: true });
        doc.fillColor('red').text('red', { continued: true });
        doc.fillColor('black').text(' and ', { continued: true });
        doc.fillColor('green').text('green', { continued: true });
        doc.fillColor('black').text(' color combination represent SPELLING MISTAKE words', { continued: false });
        doc.text('  (red = word typed by the candidate, green = correct word)', { continued: false });
        doc.text('• Marks are calculated as: 50 - (Total Mistakes ÷ 3) for each passage', { align: 'justify', continued: false });
        doc.text('• Minimum marks awarded per passage: 0', { align: 'justify', continued: false });
        doc.text('• Maximum total marks: 100 (50 + 50)', { align: 'justify', continued: false });
        doc.end();
    });
}

async function main() {
    if (!DEPT) throw new Error('usage: node generate_student_pdfs_gcc.js <departmentId> [--students=id,id] [--workers=3]');
    const [[db]] = await pool.query('SELECT DATABASE() db');
    if (db.db !== CHECK.DB_DATABASE) throw new Error(`connected to ${db.db}, expected the checking DB ${CHECK.DB_DATABASE}`);
    const [[info]] = await pool.query('SELECT departmentExam, examType FROM departmentdb WHERE departmentId = ?', [DEPT]);
    if (!info || info.examType !== 'GCC') throw new Error(`dept ${DEPT} is not a GCC department`);
    console.log(`checking DB: ${process.env.DB_HOST}/${db.db} | dept ${DEPT}: ${info.departmentExam}`);
    console.log(`comparison service: ${COMPARE_API} (${MAX_WORKERS} workers) | cached comparisons: ${cache.size}`);

    let { rows } = await fetchReviewRows({ table: 'modreviewlog', departmentId: DEPT });
    if (ONLY.length) rows = rows.filter(r => ONLY.includes(String(r.student_id)));
    const [students] = await pool.query('SELECT student_id, fullname, center, batchNo FROM students WHERE departmentId = ?', [DEPT]);
    const byId = new Map(students.map(s => [String(s.student_id), s]));
    console.log(`${rows.length} students to generate -> ${OUT_DIR}`);
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const results = [], failed = [];
    for (let start = 0; start < rows.length; start += CHUNK) {
        const chunk = rows.slice(start, start + CHUNK);
        const cmp = await compareItems(marks.buildComparisonItems(chunk, start));
        for (const row of chunk) {
            const mA = cmp[`${row.id}_A`], mB = cmp[`${row.id}_B`];
            const r = marks.processBatchResults(row, mA, mB);
            const s = byId.get(String(row.student_id)) || {};
            if (!r) {
                failed.push({ student_id: row.student_id, subjectId: row.subjectId, qset: row.qset, reason: 'comparison failed for passage A or B' });
                continue;
            }
            try {
                await writePdf(path.join(OUT_DIR, `${row.student_id}.pdf`), row, mA, mB, r);
                results.push({ student_id: row.student_id, name: s.fullname, center: s.center, batch: s.batchNo, subject: row.subject_name, subjectId: row.subjectId, qset: row.qset,
                    attemptedA: hasAttempt(row.passageA) ? 'yes' : 'no', attemptedB: hasAttempt(row.passageB) ? 'yes' : 'no',
                    spellingA: r.spellingA, extraA: r.missedA, omittedA: r.addedA, grammarA: r.grammarA, totalA: r.totalA, marksA: +r.marksA,
                    spellingB: r.spellingB, extraB: r.missedB, omittedB: r.addedB, grammarB: r.grammarB, totalB: r.totalB, marksB: +r.marksB,
                    roundedA: +r.roundedA, roundedB: +r.roundedB, graceA: r.graceMarksA, graceB: r.graceMarksB, totalGrace: r.totalGrace,
                    finalA: +r.roundedGraceA, finalB: +r.roundedGraceB, finalMarks: +r.finalMarks, result: r.result, grade: r.grade });
            } catch (e) {
                failed.push({ student_id: row.student_id, subjectId: row.subjectId, qset: row.qset, reason: `PDF: ${e.message}` });
            }
        }
        console.log(`  ${Math.min(start + CHUNK, rows.length)}/${rows.length} done (${failed.length} failed)`);
    }

    const wb = new ExcelJS.Workbook();
    const add = (name, list) => {
        if (!list.length) return;
        const ws = wb.addWorksheet(name);
        ws.columns = Object.keys(list[0]).map(k => ({ header: k, key: k, width: Math.max(10, k.length + 2) }));
        list.forEach(x => ws.addRow(x));
        ws.getRow(1).font = { bold: true };
        ws.views = [{ state: 'frozen', ySplit: 1 }];
    };
    add('Results', results);
    add('Failed', failed);
    if (results.length || failed.length) await wb.xlsx.writeFile(RESULTS_XLSX);

    const pass = results.filter(x => x.result === 'PASS');
    console.log(`\nPDFs: ${results.length} | failed: ${failed.length} | PASS ${pass.length} (A ${pass.filter(x => x.grade === 'A').length}, B ${pass.filter(x => x.grade === 'B').length}, C ${pass.filter(x => x.grade === 'C').length}) | FAIL ${results.length - pass.length}`);
    console.log(`summary: ${RESULTS_XLSX}`);
}

main()
    .catch(e => { console.error('FAILED:', e.message); process.exitCode = 1; })
    .finally(() => pool.end());
