// controllers/department/departmentController.js
const connection = require('../../config/db1');
const StudentTrackDTO = require("../../dto/studentProgress");
const { decrypt } = require("../../config/encrypt");
const moment = require('moment-timezone');

exports.departementLogin = async (req, res) => {
    console.log("Trying Department admin login");
    const { departmentId, password } = req.body;
    console.log(req.body);
    const departmentdbQuery = 'SELECT departmentId, departmentPassword, departmentStatus FROM departmentdb WHERE departmentId = ?';

    try {
        const [results] = await connection.query(departmentdbQuery, [departmentId]);
        console.log(results);
        if (results.length > 0) {
            const admin = results[0];
            if (Number(admin.departmentStatus) !== 1) {
                return res.status(403).send({ "message": 'This department is not active' });
            }
            console.log("data: " + admin);
            console.log(admin)
            let decryptedStoredPassword = await decrypt(admin.departmentPassword);
            console.log(decryptedStoredPassword);
            try {
                // console.log("admin pass: " + admin.departmentPassword + " provide pass: " + password);
            } catch (error) {
                console.log(error);
            }

            if (decryptedStoredPassword === password) {
                // Set institute session
                req.session.departmentId = admin.departmentId;
                console.log("Logged in successfully as an department admin!")
                res.status(200).send({ "message": 'Logged in successfully as an department admin!' });
            } else {
                res.status(401).send('Invalid credentials for center admin');
            }
        } else {
            res.status(404).send({ "message": 'department not found' });
        }
    } catch (err) {
        res.status(500).send(err.message);
    }
}

// CRITICAL FIX: Send raw datetime strings to frontend without timezone conversion
function formatDate(dateString) {
    if (!dateString) return null;
    try {
        // Return the datetime string as-is, let frontend handle formatting
        return dateString;
    } catch (error) {
        console.error('Error formatting date:', error);
        return null;
    }
}

function formatDateTime(dateTimeString) {
    if (!dateTimeString) return null;
    try {
        // Return the datetime string as-is, let frontend handle formatting
        return dateTimeString;
    } catch (error) {
        console.error('Error formatting datetime:', error);
        return null;
    }
}

function formatTime(timeString) {
    if (!timeString) return null;
    try {
        // Return the time string as-is, let frontend handle formatting
        return timeString;
    } catch (error) {
        console.error('Error formatting time:', error);
        return null;
    }
    return null;
}

function formatDateTimeIST(dateString) {
    if (!dateString) return null;
    const date = moment(dateString);
    if (!date.isValid()) return null;
    return date.tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss');
}

function formatDateIST(dateString) {
    if (!dateString) return null;
    const date = moment(dateString);
    if (!date.isValid()) return null;
    return date.tz('Asia/Kolkata').format('YYYY-MM-DD');
}

function convertDateFormat(dateString) {
    if (!dateString) return null;
    try {
        // Handle DD/MM/YYYY format
        if (dateString.includes('/')) {
            const [day, month, year] = dateString.split('/');
            return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
        }
        // Handle YYYY-MM-DD format
        return dateString;
    } catch (error) {
        console.error('Error converting date format:', error);
        return null;
    }
}

exports.getStudentsTrackDepartmentwise = async (req, res) => {
    if (!req.session.departmentId) {
        return res.status(401).json({ "message": "Department admin is not logged in" });
    }
    const departmentId = req.session.departmentId.toString();
    console.log('Starting getStudentsTrack function', departmentId);
    let { subject_name, loginStatus, batchDate, batchNo, center, exam_type } = req.body;
    console.log("Exam departmentId", departmentId);
    console.log("Batch no:", batchNo);
    console.log("Subject:", subject_name);
    console.log("Login status:", loginStatus);
    console.log("exam type:", exam_type);
    console.log("Center no:", center);
    console.log("Original Batch date:", batchDate);

    if (!departmentId) {
        return res.status(404).json({ "message": "Center admin is not logged in" });
    }

    const queryParams = [departmentId];
    let query = `SELECT 
        s.student_id,
        s.center,
        s.fullname, 
        s.subjectsId,
        sub.subject_name,
        sub.subject_name_short,
        s.courseId,
        s.loggedin,
        s.batchNo,
        s.batchdate,
        s.done,
        s.Reporting_Time,
        s.start_time,
        s.end_time,
        s.batchdate,
        s.IsShorthand,
        s.IsTypewriting,
        s.departmentId,
        a.trial,
        a.passageA,
        a.passageB,
        sl.loginTime,
        sl.login,
        sl.trial_time,
        sl.audio1_time,
        sl.passage1_time,
        sl.audio2_time,
        sl.passage2_time,
        sl.trial_passage_time,
        sl.typing_passage_time,
        sl.feedback_time
    FROM
        students s
    LEFT JOIN
        departmentdb d ON s.departmentId = d.departmentId
    LEFT JOIN
        subjectsdb sub ON s.subjectsId = sub.subjectId AND d.examType = sub.examType
    LEFT JOIN (
        SELECT student_id, MAX(trial) as trial, MAX(passageA) as passageA, MAX(passageB) as passageB
        FROM audiologs
        GROUP BY student_id
    ) a ON s.student_id = a.student_id
    LEFT JOIN (
        SELECT
            student_id,
            MAX(loginTime) as loginTime,
            MAX(login) as login,
            MAX(trial_time) as trial_time,
            MAX(audio1_time) as audio1_time,
            MAX(passage1_time) as passage1_time,
            MAX(audio2_time) as audio2_time,
            MAX(passage2_time) as passage2_time,
            MAX(trial_passage_time) as trial_passage_time,
            MAX(typing_passage_time) as typing_passage_time,
            MAX(feedback_time) as feedback_time
        FROM
            studentlogs
        GROUP BY
            student_id
    ) sl ON s.student_id = sl.student_id
    WHERE s.departmentId = ? AND d.departmentStatus = 1`;

    if (batchNo) {
        query += ' AND s.batchNo = ?';
        queryParams.push(batchNo);
    }

    if (subject_name) {
        query += ' AND sub.subject_name = ?';
        queryParams.push(subject_name);
    }

    if (center) {
        query += ' AND s.center = ?';
        queryParams.push(center);
    }

    if (loginStatus) {
        if (loginStatus === 'loggedin') {
            // Logged in AND has not submitted feedback
            query += ' AND s.loggedin = 1 AND sl.feedback_time IS NULL';
        } else if (loginStatus === 'loggedout') {
            // Logged out OR (Logged in BUT has submitted feedback)
            query += ' AND (s.loggedin = 0 OR (s.loggedin = 1 AND sl.feedback_time IS NOT NULL))';
        }
    }

    if (exam_type) {
        if (exam_type === 'GCC') {
            query += " AND d.examType = 'GCC'";
        }
        else if (exam_type === 'SKILL') {
            query += " AND d.examType = 'SKILL'";
        }
        else if (exam_type === 'shorthand') {
            query += ' AND s.IsShorthand = 1 AND s.IsTypewriting = 0';
        }
        else if (exam_type === 'typewriting') {
            query += ' AND s.IsTypewriting = 1 AND s.IsShorthand = 0';
        }
        else if (exam_type === 'both') {
            query += ' AND s.IsShorthand = 1 AND s.IsTypewriting = 1';
        }
    }

    if (batchDate) {
        const formattedBatchDate = convertDateFormat(batchDate);
        if (formattedBatchDate) {
            console.log("Formatted Batch date:", formattedBatchDate);
            query += ' AND DATE(s.batchdate) = ?';
            queryParams.push(formattedBatchDate);
        }
    }

    try {
        const [results] = await connection.query(query, queryParams);
        console.log('Query result:', results);

        if (results.length > 0) {
            const studentTrackDTOs = results.map(result => {
                // Don't format - pass raw data to frontend
                const formattedResult = {
                    ...result,
                    batchdate: result.batchdate,
                    Reporting_Time: result.Reporting_Time,
                    start_time: result.start_time,
                    end_time: result.end_time,
                    loginTime: result.loginTime,
                    trial_time: result.trial_time,
                    audio1_time: result.audio1_time,
                    passage1_time: result.passage1_time,
                    audio2_time: result.audio2_time,
                    passage2_time: result.passage2_time,
                    trial_passage_time: result.trial_passage_time,
                    typing_passage_time: result.typing_passage_time,
                    feedback_time: result.feedback_time
                };

                const studentTrack = new StudentTrackDTO(
                    formattedResult.student_id,
                    formattedResult.center,
                    formattedResult.fullname,
                    formattedResult.batchNo,
                    formatDateTimeIST(formattedResult.loginTime),
                    formattedResult.login,
                    formattedResult.done,
                    formattedResult.Reporting_Time,
                    formattedResult.start_time,
                    formattedResult.end_time,
                    formattedResult.trial,
                    formattedResult.passageA,
                    formattedResult.passageB,
                    formatDateTimeIST(formattedResult.trial_time),
                    formatDateTimeIST(formattedResult.audio1_time),
                    formatDateTimeIST(formattedResult.passage1_time),
                    formatDateTimeIST(formattedResult.audio2_time),
                    formatDateTimeIST(formattedResult.passage2_time),
                    formatDateTimeIST(formattedResult.feedback_time),
                    formattedResult.subject_name,
                    formattedResult.subject_name_short,
                    formatDateIST(formattedResult.batchdate),
                    formattedResult.departmentId,
                    formatDateTimeIST(formattedResult.trial_passage_time),
                    formatDateTimeIST(formattedResult.typing_passage_time)
                );

                if (typeof studentTrack.fullname === 'string') {
                    studentTrack.fullname = decrypt(studentTrack.fullname);
                }
                return studentTrack;
            });

            res.status(200).json(studentTrackDTOs);
        } else {
            res.status(404).json({ message: 'No records found!' });
        }
    } catch (err) {
        console.error("Database query error:", err);
        res.status(500).json({ message: err.message });
    }
}

// ... rest of the controller methods remain the same
exports.getDepartmentDetails = async (req, res) => {
    const department = req.session.departmentId ? req.session.departmentId.toString() : null;
    console.log(department);
    if (!department) {
        return res.status(400).json({ message: "Department admin not logged in" });
    }

    let query = 'SELECT departmentName, logo, examType FROM departmentdb WHERE departmentId = ?';

    try {
        const [response] = await connection.query(query, [department]);
        if (response.length === 0) {
            return res.status(404).json({ message: "Department not found" });
        }
        res.status(201).json({ "message": "Department details found", departmentDetails: response[0] });
    } catch (error) {
        console.error("Database query error:", error);
        res.status(500).json({ message: error.message });
    }
}

exports.getCurrentStudentDetailsCenterwise = async (req, res) => {
    try {
        const department = req.session.departmentId;
        const center = req.query.center;
        const batchNo = req.query.batchNo;

        let filter = '';
        const queryParams = [department];

        if (batchNo) {
            filter += ' AND s.batchNo = ?';
            queryParams.push(batchNo);
        }
        if (center) {
            filter += ' AND s.center = ?';
            queryParams.push(center);
        }

        // First, get all subject IDs and names
        const [subjects] = await connection.query('SELECT subjectId, MAX(subject_name) as subject_name FROM subjectsdb GROUP BY subjectId');

        // Construct dynamic parts of the query
        const subjectCounts = subjects.map(sub => `
            COUNT(DISTINCT CASE WHEN s.subjectsId = ${sub.subjectId} THEN s.student_id END) AS subject_${sub.subjectId}_count,
            COUNT(DISTINCT CASE WHEN s.subjectsId = ${sub.subjectId} AND sl.login = TRUE THEN s.student_id END) AS subject_${sub.subjectId}_logged_in,
            COUNT(DISTINCT CASE WHEN s.subjectsId = ${sub.subjectId} AND sl.feedback_time IS NOT NULL THEN s.student_id END) AS subject_${sub.subjectId}_completed
        `).join(', ');

        const subjectNames = subjects.map(sub =>
            `'${sub.subject_name}' AS subject_${sub.subjectId}_name`
        ).join(', ');

        let query = `
        SELECT 
            s.center,
            s.batchNo, 
            COUNT(DISTINCT s.student_id) AS total_students, 
            COUNT(DISTINCT CASE WHEN sl.login = TRUE THEN s.student_id END) AS logged_in_students,
            COUNT(DISTINCT CASE WHEN sl.feedback_time IS NOT NULL THEN s.student_id END) AS completed_student, 
            b.start_time, 
            s.batchdate,
            ${subjectCounts},
            ${subjectNames}
        FROM 
            students s
        LEFT JOIN batchdb b ON b.batchNo = s.batchNo AND b.departmentId = s.departmentId
        LEFT JOIN studentlogs sl ON s.student_id = sl.student_id
        WHERE 
            s.departmentId = ? AND s.departmentId IN (SELECT departmentId FROM departmentdb WHERE departmentStatus = 1) ${filter}
        GROUP BY  
            s.batchNo, b.start_time, s.batchdate, s.center
        ORDER BY 
            s.batchNo, s.center;
    `;

        const [results] = await connection.query(query, queryParams);

        results.forEach(result => {
            if (result.batchdate) {
                result.batchdate = formatDateIST(result.batchdate);
            }
            // Restructure subject data for easier consumption
            result.subjects = subjects.map(sub => ({
                id: sub.subjectId,
                name: result[`subject_${sub.subjectId}_name`],
                count: Number(result[`subject_${sub.subjectId}_count`]),
                loggedIn: Number(result[`subject_${sub.subjectId}_logged_in`]),
                completed: Number(result[`subject_${sub.subjectId}_completed`])
            }));

            // Remove individual subject fields
            subjects.forEach(sub => {
                delete result[`subject_${sub.subjectId}_name`];
                delete result[`subject_${sub.subjectId}_count`];
                delete result[`subject_${sub.subjectId}_logged_in`];
                delete result[`subject_${sub.subjectId}_completed`];
            });
        });

        res.status(200).json({ results });
    } catch (error) {
        console.log(error);
        res.status(500).json({ "message": "Internal Server Error!!" });
    }
};

exports.getDepartmentswithstudents = async (req, res) => {
    try {
        let query = `select d.departmentId ,d.departmentName, d.departmentStatus from departmentdb d join students s on s.departmentId = d.departmentId group by d.departmentId;`;

        const [results] = await connection.query(query);
        if (results.length === 0) return res.status(404).json({ "message": "No deparments found" });
        res.status(201).json(results);
    } catch (error) {
        console.log(error);
        res.status(500).json({ "message": "Internal Server Error!!" });
    }
}

exports.updateDepartmentStatus = async (req, res) => {
    const { department, status } = req.body;

    if (department === undefined || status === undefined) {
        return res.status(400).json({ "message": "Missing required parameters" });
    }

    try {
        let query = `UPDATE departmentdb SET departmentStatus = ? WHERE departmentId = ?`;

        const [result] = await connection.query(query, [status, department]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ "message": "Department not found" });
        }

        res.status(200).json({
            "message": "Department status updated successfully",
            "affectedRows": result.affectedRows
        });

    } catch (error) {
        console.log("Error", error);
        res.status(500).json({ "message": "Internal server error" });
    }
};

exports.getStageCounts = async (req, res) => {
    if (!req.session.departmentId) {
        return res.status(401).json({ "message": "Department admin is not logged in" });
    }
    const departmentId = req.session.departmentId.toString();
    let { subject_name, loginStatus, batchDate, batchNo, center, exam_type } = req.body;

    let query = `SELECT 
        COUNT(CASE WHEN sl.loginTime IS NOT NULL THEN 1 END) as login_count,
        COUNT(CASE WHEN sl.trial_time IS NOT NULL THEN 1 END) as trial_count,
        COUNT(CASE WHEN sl.audio1_time IS NOT NULL THEN 1 END) as audio1_count,
        COUNT(CASE WHEN sl.passage1_time IS NOT NULL THEN 1 END) as passage1_count,
        COUNT(CASE WHEN sl.audio2_time IS NOT NULL THEN 1 END) as audio2_count,
        COUNT(CASE WHEN sl.passage2_time IS NOT NULL THEN 1 END) as passage2_count,
        COUNT(CASE WHEN sl.feedback_time IS NOT NULL THEN 1 END) as feedback_count
    FROM
        students s
    LEFT JOIN
        departmentdb d ON s.departmentId = d.departmentId
    LEFT JOIN
        subjectsdb sub ON s.subjectsId = sub.subjectId AND d.examType = sub.examType
    LEFT JOIN 
        studentlogs sl ON s.student_id = sl.student_id
    WHERE s.departmentId = ? AND d.departmentStatus = 1`;

    const queryParams = [departmentId];

    if (batchNo) {
        query += ' AND s.batchNo = ?';
        queryParams.push(batchNo);
    }

    if (subject_name) {
        query += ' AND sub.subject_name = ?';
        queryParams.push(subject_name);
    }

    if (center) {
        query += ' AND s.center = ?';
        queryParams.push(center);
    }

    if (loginStatus) {
        if (loginStatus === 'loggedin') {
            query += ' AND s.loggedin = 1 AND sl.feedback_time IS NULL';
        } else if (loginStatus === 'loggedout') {
            query += ' AND (s.loggedin = 0 OR (s.loggedin = 1 AND sl.feedback_time IS NOT NULL))';
        }
    }

    if (exam_type) {
        if (exam_type === 'GCC') {
            query += " AND d.examType = 'GCC'";
        }
        else if (exam_type === 'SKILL') {
            query += " AND d.examType = 'SKILL'";
        }
        else if (exam_type === 'shorthand') {
            query += ' AND s.IsShorthand = 1 AND s.IsTypewriting = 0';
        }
        else if (exam_type === 'typewriting') {
            query += ' AND s.IsTypewriting = 1 AND s.IsShorthand = 0';
        }
        else if (exam_type === 'both') {
            query += ' AND s.IsShorthand = 1 AND s.IsTypewriting = 1';
        }
    }

    if (batchDate) {
        const formattedBatchDate = convertDateFormat(batchDate);
        if (formattedBatchDate) {
            query += ' AND DATE(s.batchdate) = ?';
            queryParams.push(formattedBatchDate);
        }
    }

    try {
        const [results] = await connection.query(query, queryParams);
        res.status(200).json(results[0]);
    } catch (err) {
        console.error("Database query error:", err);
        res.status(500).json({ message: err.message });
    }
}