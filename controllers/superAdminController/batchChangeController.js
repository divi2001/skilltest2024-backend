const connection = require("../../config/db1");
const { decrypt } = require("../../config/encrypt");
const fs = require("fs");
const path = require("path");

// Tables holding a student's exam progress. They are cleared when a student is moved,
// so the student starts fresh in the new batch.
const PROGRESS_TABLES = [
    ['exam_stages', 'StudentId'],
    ['studentlogs', 'student_id'],
    ['loginlogs', 'student_id'],
    ['audiologs', 'student_id'],
    ['textlogs', 'student_id'],
    ['textlogs_history', 'student_id'],
    ['finalPassageSubmit', 'student_id'],
    ['trackrecord', 'student_id'],
    ['blank_passage_submissions', 'student_id'],
    ['typingpassagelogs', 'student_id'],
    ['typingpassage', 'student_id'],
    ['feedbackdb', 'student_id']
];

const BACKUP_DIR = path.join(__dirname, '../../backups/batch_change');

const isMissingTable = (err) => err.errno === 1146;

async function getStudent(db, studentId) {
    const [rows] = await db.query(
        `SELECT s.student_id, s.fullname, s.center, s.departmentId, s.subjectsId, s.batchNo, s.qset, s.loggedin, s.done, sub.subject_name
         FROM students s
         LEFT JOIN (SELECT subjectId, MAX(subject_name) AS subject_name FROM subjectsdb GROUP BY subjectId) sub ON sub.subjectId = s.subjectsId
         WHERE s.student_id = ?`,
        [studentId]
    );
    if (rows.length === 0) return null;

    const student = rows[0];
    try {
        student.fullname = decrypt(student.fullname);
    } catch (e) {
        // name is stored unencrypted
    }
    return student;
}

// Row counts per progress table, only for tables where the student has rows.
async function getProgress(db, studentId) {
    const progress = {};
    for (const [table, column] of PROGRESS_TABLES) {
        try {
            const [[row]] = await db.query('SELECT COUNT(*) AS n FROM ?? WHERE ?? = ?', [table, column, studentId]);
            if (row.n > 0) progress[table] = row.n;
        } catch (err) {
            if (!isMissingTable(err)) throw err;
        }
    }
    return progress;
}

// Every batch of the student's department, with PCs taken/free at the student's center
// and how many students of the same subject sit each qset in that batch.
async function getBatchOptions(db, student) {
    const [[pc]] = await db.query(
        `SELECT e.max_pc, (SELECT COUNT(*) FROM pcregistration p WHERE p.center = e.center) AS registered
         FROM examcenterdb e WHERE e.center = ?`,
        [student.center]
    );
    const registeredPcs = pc ? Number(pc.registered) : 0;

    const [audioRows] = await db.query(
        `SELECT qset FROM audiodb
         WHERE departmentId = ? AND subjectId = ? AND passage1 IS NOT NULL AND passage2 IS NOT NULL
         ORDER BY qset`,
        [student.departmentId, student.subjectsId]
    );
    const availableQsets = audioRows.map(r => Number(r.qset));

    const [batches] = await db.query(
        `SELECT b.batchNo, DATE_FORMAT(b.batchdate, '%Y-%m-%d') AS batchdate, b.reporting_time, b.start_time, b.end_time, b.batchstatus,
                TIMESTAMP(b.batchdate, b.end_time) < NOW() AS isOver,
                (SELECT COUNT(*) FROM students s
                 WHERE s.departmentId = b.departmentId AND s.batchNo = b.batchNo AND s.center = ?) AS pcsTaken,
                (SELECT COUNT(*) FROM controllerdb c
                 WHERE c.departmentId = b.departmentId AND c.batchNo = b.batchNo AND c.center = ?) > 0 AS hasControllerPass
         FROM batchdb b
         WHERE b.departmentId = ?
         ORDER BY b.batchdate, b.start_time, b.batchNo`,
        [student.center, student.center, student.departmentId]
    );

    const [qsetRows] = await db.query(
        `SELECT batchNo, qset, COUNT(*) AS n FROM students
         WHERE departmentId = ? AND center = ? AND subjectsId = ?
         GROUP BY batchNo, qset`,
        [student.departmentId, student.center, student.subjectsId]
    );

    return {
        center: { center: student.center, registeredPcs, maxPc: pc ? pc.max_pc : null },
        availableQsets,
        batches: batches.map(b => {
            const pcsTaken = Number(b.pcsTaken);
            const qsetCounts = {};
            qsetRows.filter(q => q.batchNo === b.batchNo).forEach(q => { qsetCounts[q.qset] = Number(q.n); });
            return {
                batchNo: b.batchNo,
                batchdate: b.batchdate,
                reporting_time: b.reporting_time,
                start_time: b.start_time,
                end_time: b.end_time,
                batchstatus: b.batchstatus,
                isOver: Boolean(b.isOver),
                isCurrent: b.batchNo === student.batchNo,
                hasControllerPass: Boolean(b.hasControllerPass),
                pcsTaken,
                pcsFree: registeredPcs - pcsTaken,
                sameSubjectStudentsByQset: qsetCounts
            };
        })
    };
}

exports.getBatchChangeOptions = async (req, res) => {
    const { studentId } = req.params;

    try {
        const student = await getStudent(connection, studentId);
        if (!student) {
            return res.status(404).json({ success: false, message: 'Student not found' });
        }

        const options = await getBatchOptions(connection, student);
        const progress = await getProgress(connection, studentId);

        res.status(200).json({
            success: true,
            data: { student, progress, ...options }
        });
    } catch (error) {
        console.error('Error fetching batch change options:', error);
        res.status(500).json({ success: false, message: 'Error fetching batch change options', error: error.message });
    }
};

// Body: { studentId, batchNo, qset, clearProgress, force, dryRun }
//  clearProgress - required when the student already has exam progress; it is cleared (and backed up)
//  force         - move even when the batch is full, already over, or the student has finished
//  dryRun        - run every check and report what would happen, without changing anything
exports.changeStudentBatch = async (req, res) => {
    const { studentId, clearProgress = false, force = false, dryRun = false } = req.body;
    const batchNo = Number(req.body.batchNo);
    const qset = Number(req.body.qset);

    if (!studentId || !batchNo || !qset) {
        return res.status(400).json({ success: false, message: 'studentId, batchNo and qset are required' });
    }

    const db = await connection.getConnection();
    try {
        const student = await getStudent(db, studentId);
        if (!student) {
            return res.status(404).json({ success: false, message: 'Student not found' });
        }

        const { center, availableQsets, batches } = await getBatchOptions(db, student);
        const target = batches.find(b => b.batchNo === batchNo);

        // problems block the move; warnings can be overridden with force
        const problems = [];
        const warnings = [];
        if (!target) {
            problems.push(`Batch ${batchNo} does not exist for department ${student.departmentId}`);
        } else {
            if (!target.hasControllerPass) problems.push(`No controller password for center ${student.center} batch ${batchNo}`);
            if (target.isCurrent && qset === student.qset) problems.push(`Student is already in batch ${batchNo} with qset ${qset}`);
            if (!target.isCurrent && target.pcsFree <= 0) {
                warnings.push(`Center ${student.center} has ${center.registeredPcs} registered PCs and ${target.pcsTaken} students already in batch ${batchNo}`);
            }
            if (target.isOver) warnings.push(`Batch ${batchNo} has already ended`);
        }
        if (!availableQsets.includes(qset)) {
            problems.push(`No audio for subject ${student.subjectsId} qset ${qset} (available: ${availableQsets.join(', ') || 'none'})`);
        }
        if (student.done) warnings.push('Student has already finished the exam');

        if (problems.length > 0) {
            return res.status(400).json({ success: false, message: problems.join('; '), problems, warnings });
        }

        const progress = await getProgress(db, studentId);
        const hasProgress = Object.keys(progress).length > 0;

        if (warnings.length > 0 && !force) {
            return res.status(409).json({ success: false, message: `${warnings.join('; ')}. Send force: true to move anyway.`, warnings, progress });
        }
        if (hasProgress && !clearProgress) {
            return res.status(409).json({
                success: false,
                message: 'Student already has exam progress. Send clearProgress: true to clear it and start fresh in the new batch.',
                progress
            });
        }

        const plan = {
            studentId: student.student_id,
            fullname: student.fullname,
            center: student.center,
            subject: student.subjectsId,
            from: { batchNo: student.batchNo, qset: student.qset },
            to: { batchNo, qset, batchdate: target.batchdate, reporting_time: target.reporting_time, start_time: target.start_time, end_time: target.end_time },
            clearedProgress: progress
        };

        if (dryRun) {
            return res.status(200).json({ success: true, dryRun: true, message: 'All checks passed. Nothing was changed.', data: plan, warnings });
        }

        const backup = { movedAt: new Date().toISOString(), movedBy: req.session ? req.session.adminid : null, plan, rows: {} };

        await db.beginTransaction();
        try {
            for (const [table, column] of PROGRESS_TABLES) {
                try {
                    const [rows] = await db.query('SELECT * FROM ?? WHERE ?? = ?', [table, column, studentId]);
                    if (rows.length === 0) continue;
                    backup.rows[table] = rows;
                    await db.query('DELETE FROM ?? WHERE ?? = ?', [table, column, studentId]);
                } catch (err) {
                    if (!isMissingTable(err)) throw err;
                }
            }

            const [[peer]] = await db.query(
                'SELECT day FROM students WHERE departmentId = ? AND batchNo = ? AND student_id <> ? LIMIT 1',
                [student.departmentId, batchNo, studentId]
            );

            // Timings come from batchdb so hall ticket, attendance and seating sheets show the new batch
            await db.query(
                `UPDATE students s
                 JOIN batchdb b ON b.departmentId = s.departmentId AND b.batchNo = ?
                 SET s.batchNo = b.batchNo, s.qset = ?, s.batchdate = b.batchdate, s.reporting_time = b.reporting_time,
                     s.start_time = b.start_time, s.end_time = b.end_time, s.day = COALESCE(?, s.day),
                     s.loggedin = 0, s.done = 0
                 WHERE s.student_id = ?`,
                [batchNo, qset, peer ? peer.day : null, studentId]
            );

            // Log the student out of any open session
            const [sessions] = await db.query('SELECT session_id, data FROM sessions WHERE data LIKE ?', ['%"studentId"%']);
            const studentSessions = sessions
                .filter(s => {
                    try { return String(JSON.parse(s.data).studentId) === String(studentId); } catch (e) { return false; }
                })
                .map(s => s.session_id);
            if (studentSessions.length > 0) {
                await db.query('DELETE FROM sessions WHERE session_id IN (?)', [studentSessions]);
            }

            fs.mkdirSync(BACKUP_DIR, { recursive: true });
            const backupFile = path.join(BACKUP_DIR, `${studentId}_${Date.now()}.json`);
            fs.writeFileSync(backupFile, JSON.stringify(backup));

            await db.commit();

            console.log(`Batch change: student ${studentId} moved from batch ${student.batchNo} qset ${student.qset} to batch ${batchNo} qset ${qset} by admin ${backup.movedBy}`);

            res.status(200).json({
                success: true,
                message: `Student ${studentId} moved to batch ${batchNo}, qset ${qset}`,
                data: { ...plan, sessionsRemoved: studentSessions.length, backupFile: path.basename(backupFile) },
                warnings
            });
        } catch (err) {
            await db.rollback();
            throw err;
        }
    } catch (error) {
        console.error('Error changing student batch:', error);
        res.status(500).json({ success: false, message: 'Error changing student batch', error: error.message });
    } finally {
        db.release();
    }
};
