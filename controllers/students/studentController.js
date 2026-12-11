const connection = require('../../config/db1');
const fs = require('fs').promises;
const xl = require('excel4node');

const path = require('path');
const fs1 = require('fs');
const Buffer = require('buffer').Buffer;
const archiver = require('archiver');
const moment = require('moment-timezone');

const { encrypt, decrypt } = require('../../config/encrypt');
const { request } = require('http');
const { json } = require('body-parser');

// Login attempts are limited per PC (MAC address), not per IP: many lab PCs
// report the same IP (e.g. 192.168.56.1, the VirtualBox host-only adapter),
// so counting per IP blocked every PC of a centre after 30 logins.
const LOGIN_ATTEMPT_LIMIT = 30; // per PC per hour

// login_requests stores both ip_address and mac_address. Older databases have
// only ip_address, so add the column once per process when it is missing.
let loginRequestsMacColumnReady = null;
function ensureLoginRequestsMacColumn() {
    if (!loginRequestsMacColumnReady) {
        loginRequestsMacColumnReady = (async () => {
            const [cols] = await connection.query("SHOW COLUMNS FROM login_requests LIKE 'mac_address'");
            if (cols.length > 0) return;
            try {
                await connection.query(
                    'ALTER TABLE login_requests ADD COLUMN mac_address VARCHAR(64) NULL AFTER ip_address, ' +
                    'ADD INDEX idx_login_requests_mac (mac_address, request_time)'
                );
            } catch (err) {
                // Another server process added it first.
                if (err.code !== 'ER_DUP_FIELDNAME' && err.code !== 'ER_DUP_KEYNAME') throw err;
            }
        })().catch((err) => {
            loginRequestsMacColumnReady = null; // retry on the next login
            throw err;
        });
    }
    return loginRequestsMacColumnReady;
}

exports.loginStudent = async (req, res) => {
    const { userId, password, ipAddress, diskIdentifier, macAddress } = req.body;
    // console.log(userId);

    const defaultIpAddress = ipAddress || "default";
    const defaultDiskIdentifier = diskIdentifier || "default";
    const defaultMacAddress = macAddress || "default";

    try {
        // Insert login request (IP and MAC address of the PC)
        await ensureLoginRequestsMacColumn();
        const requestMac = macAddress ? String(macAddress).trim() : '';
        const insertLoginRequestQuery = `
            INSERT INTO login_requests (ip_address, mac_address, request_time)
            VALUES (?, ?, NOW())
        `;
        await connection.query(insertLoginRequestQuery, [defaultIpAddress, requestMac || null]);

        // Check for excessive login attempts from this PC: by MAC address,
        // or by IP address if the client sent no MAC address.
        const checkLoginAttemptsQuery = requestMac
            ? `SELECT COUNT(*) as attempt_count
               FROM login_requests
               WHERE mac_address = ? AND request_time > DATE_SUB(NOW(), INTERVAL 1 HOUR)`
            : `SELECT COUNT(*) as attempt_count
               FROM login_requests
               WHERE ip_address = ? AND mac_address IS NULL AND request_time > DATE_SUB(NOW(), INTERVAL 1 HOUR)`;
        const [loginAttempts] = await connection.query(checkLoginAttemptsQuery, [requestMac || defaultIpAddress]);

        if (loginAttempts[0].attempt_count > LOGIN_ATTEMPT_LIMIT) {
            return res.status(429).send('Too many login attempts. Please try again later.');
        }

        const query1 = 'SELECT * FROM students WHERE student_id = ?';
        const [results] = await connection.query(query1, [userId]);

        if (results.length === 0) {
            return res.status(404).send('invalid credentials 1');
        }

        const student = results[0];

        // Check if the student is already logged in
        if (student.loggedin === 1) {
            return res.status(403).send('Student is already logged in');
        }

        if (!student.IsShorthand) {
            return res.status(403).send('Access denied. Student is not eligible for shorthand exam.');
        }

        const batchNo = student.batchNo;
        const studentDepartmentId = student.departmentId;

        const checkBatchStatusQuery = 'SELECT batchstatus FROM batchdb WHERE batchNo = ? AND departmentId = ?';
        const [batchResults] = await connection.query(checkBatchStatusQuery, [batchNo, studentDepartmentId]);

        if (batchResults.length === 0) {
            return res.status(404).send('invalid credentials 2');
        }

        const batchStatus = batchResults[0].batchstatus;

        if (batchStatus !== 1) {
            return res.status(401).send('invalid credentials 3');
        }

        const examCenterCode = student.center;

        // Centers 211151, 211251, 211351 are the same physical center.
        // If a PC is registered under any one of them, allow login for all three.
        const LINKED_CENTER_GROUPS = [
            ['211151', '211251', '211351']
        ];
        const linkedGroup = LINKED_CENTER_GROUPS.find(g => g.includes(String(examCenterCode)));
        const centersToCheck = linkedGroup || [String(examCenterCode)];
        
        const placeholders = centersToCheck.map(() => '?').join(', ');
        const query4 = `SELECT * FROM pcregistration WHERE center IN (${placeholders}) AND mac_address=?`;
        const [registrations] = await connection.query(query4, [...centersToCheck, macAddress]);
        // console.log(registrations)

        if (registrations.length === 0) {
            return res.status(401).send('pc not registered');
        }

        let decryptedStoredPassword, decryptedStoredPassword1;
        try {
            decryptedStoredPassword = decrypt(student.password);
            decryptedStoredPassword1 = decrypt(password);
        } catch (error) {
            console.log(decryptedStoredPassword, password);
            return res.status(500).send('invalid credentials 4');
        }

        const decryptedStoredPasswordStr = String(decryptedStoredPassword).trim();
        const providedPasswordStr = String(decryptedStoredPassword1).trim();
        console.log(decryptedStoredPasswordStr, providedPasswordStr);

        if (decryptedStoredPasswordStr !== providedPasswordStr) {
            return res.status(401).send('invalid credentials 5');
        }

        // Set student session
        req.session.studentId = student.student_id;

        // Get the current time in Kolkata, India
        const loginTime = moment().tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss');

        // Insert login log
        const insertLogQuery = `
            INSERT INTO loginlogs (student_id, login_time, mac_address, ip_address, disk_id)
            VALUES (?, ?, ?, ?, ?)
        `;
        await connection.query(insertLogQuery, [userId, loginTime, defaultMacAddress, defaultIpAddress, defaultDiskIdentifier]);

        // Insert or update student login details
        const insertStudentLogsQuery = `
            INSERT INTO studentlogs (student_id, center, loginTime, login)
            VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE loginTime = ?, login = ?
        `;
        await connection.query(insertStudentLogsQuery, [userId, examCenterCode, loginTime, 1, loginTime, 1]);

        // Update the loggedin status to 1
        const updateLoggedInStatusQuery = `
            UPDATE students SET loggedin = 1 WHERE student_id = ?
        `;
        await connection.query(updateLoggedInStatusQuery, [userId]);

        res.send('Logged in successfully as a student!');
    } catch (err) {
        console.log('Database query error:', err);
        res.status(500).send('Internal server error');
    }
};

exports.logoutStudent = async (req, res) => {
    const studentId = req.session.studentId;

    if (!studentId) {
        return res.status(401).send('No active session found');
    }

    try {
        // Update the loggedin status to 0
        const updateLoggedInStatusQuery = `
            UPDATE students SET loggedin = 0 WHERE student_id = ?
        `;
        await connection.query(updateLoggedInStatusQuery, [studentId]);

        // Get the current time in Kolkata, India
        const logoutTime = moment().tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss');

        // Update student logout details
        const updateStudentLogsQuery = `
            UPDATE studentlogs SET logoutTime = ?, login = 0 WHERE student_id = ?
        `;
        await connection.query(updateStudentLogsQuery, [logoutTime, studentId]);

        // Clear the session
        req.session.destroy((err) => {
            if (err) {
                console.log('Session destruction error:', err);
                return res.status(500).send('Error during logout process');
            }
            res.send('Logged out successfully');
        });
    } catch (err) {
        console.log('Database query error:', err);
        res.status(500).send('Internal server error');
    }
};

exports.getStudentDetails = async (req, res) => {
    // console.log('Starting getStudentDetails function');
    const { studentId } = req.body;
    // console.log(studentId);
    // console.log('Student ID from :', studentId);

    const studentQuery = 'SELECT * FROM students WHERE student_id = ?';
    const subjectsQuery = 'SELECT * FROM subjectsdb WHERE subjectId = ? AND examType = ?';
    const batchQuery = 'SELECT * FROM batchdb WHERE batchNo = ? AND departmentId = ?';
    const deptQuery = 'SELECT examType FROM departmentdb WHERE departmentId = ?';

    try {
        // console.log('Querying student data');
        const [students] = await connection.query(studentQuery, [studentId]);

        if (students.length === 0) {
            console.log('Student not found');
            return res.status(404).send('Student not found');
        }
        const student = students[0];
        // console.log('Student data retrieved');
        const batch = student.batchNo

        // Batch numbers repeat across departments, so the department must be part of the lookup
        const [batchs] = await connection.query(batchQuery, [batch, student.departmentId]);

        const batch1 = batchs[0]
        const batchDate1 = batch1 ? batch1.batchdate : student.batchdate

        let subjectsId;
        try {
            // console.log('Parsing subjectsId');
            subjectsId = JSON.parse(student.subjectsId);
            // console.log('Parsed subjectsId:', subjectsId);
        } catch (err) {
            console.error('Error parsing subjectsId:', err);
            return res.status(500).send('Invalid subjectsId format');
        }

        const subjectId = subjectsId;
        // console.log('Parsed batchdate:',batchDate1);

        // console.log('Querying subject data');
        const [depts] = await connection.query(deptQuery, [student.departmentId]);
        const examType = depts.length > 0 ? depts[0].examType : 'GCC';
        const [subjects] = await connection.query(subjectsQuery, [subjectId, examType]);
        // console.log(subjects)

        if (subjects.length === 0) {
            console.log('Subject not found');
            return res.status(404).send('Subject not found');

        }
        const subject = subjects[0];

        const responseData = {
            ...student,
            ...subject,
            photo: student.base64,
            batchdate: batchDate1
        };


        // console.log('Encrypting response data');
        // const encryptedResponseData = {};
        // for (let key in responseData) {
        //     if (responseData.hasOwnProperty(key)) {
        //         if (responseData[key] === null) {
        //             encryptedResponseData[key] = encrypt('null');
        //         } else {
        //             encryptedResponseData[key] = encrypt(responseData[key].toString());
        //         }
        //     }
        // }
        // console.log('Response data encrypted');

        // console.log('Sending encrypted response');
        // res.send(encryptedResponseData);
        res.status(201).json({ responseData })
    } catch (err) {
        console.error('Error in getStudentDetails:', err);
        res.status(500).send('Failed to fetch student details');
    }
    // console.log('Ending getStudentDetails function');
};

exports.totalLoginCounts = async (req, res) => {
    let { center, batchNo, department, subject_name, exam_type, batchDate } = req.body;

    // Determine departmentId from body or session
    let departmentId = department;
    if (!departmentId && req.session.departmentId) {
        departmentId = req.session.departmentId;
    }

    try {
        let query = 'SELECT COUNT(s.student_id) as total_count FROM students s ';
        let queryParams = [];

        // Join subjectsdb if filtering by subject
        if (subject_name && subject_name.trim()) {
            query += ' JOIN subjectsdb sub ON s.subjectsId = sub.subjectId ';
        }

        query += ' WHERE s.loggedin = 1 AND s.departmentId IN (SELECT departmentId FROM departmentdb WHERE departmentStatus = 1) ';

        if (departmentId) {
            query += ' AND s.departmentId = ?';
            queryParams.push(departmentId);
        }
        if (center && center.trim()) {
            query += ' AND s.center = ?';
            queryParams.push(center);
        }
        if (batchNo && batchNo.trim()) {
            query += ' AND s.batchNo = ?';
            queryParams.push(batchNo);
        }
        if (subject_name && subject_name.trim()) {
            query += ' AND sub.subject_name = ?';
            queryParams.push(subject_name);
        }

        if (exam_type) {
            if (exam_type === 'shorthand') {
                query += ' AND s.IsShorthand = 1 AND s.IsTypewriting = 0';
            } else if (exam_type === 'typewriting') {
                query += ' AND s.IsTypewriting = 1 AND s.IsShorthand = 0';
            } else if (exam_type === 'both') {
                query += ' AND s.IsShorthand = 1 AND s.IsTypewriting = 1';
            }
        }

        if (batchDate && batchDate.trim()) {
            let formattedDate = batchDate.trim();
            // Simple format conversion if needed (DD/MM/YYYY -> YYYY-MM-DD)
            if (formattedDate.includes('/')) {
                const [day, month, year] = formattedDate.split('/');
                formattedDate = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
            }
            // If it contains 'T', take the date part
            if (formattedDate.includes('T')) {
                formattedDate = formattedDate.split('T')[0];
            }

            query += ' AND DATE(s.batchdate) = ?';
            queryParams.push(formattedDate);
        }

        const [result] = await connection.query(query, queryParams);
        res.status(200).json(result[0])

    } catch (error) {
        console.log(error);
        res.status(500).json({})
    }
}

exports.getStudentResetRequests = async (req, res) => {
    const { student_id, reason, controller_password } = req.body;

    const reset_type = 're-login student';
    const currentTime = moment().tz('Asia/Kolkata').format('YYYY-MM-DD HH:mm:ss');

    if (!student_id || !reason || !controller_password) {
        return res.status(400).send('Bad Request: Missing required parameters');
    }

    try {
        // First, get the student's information including center, batch, and departmentId
        const [students] = await connection.query(
            'SELECT center, batchNo, departmentId, loggedin FROM students WHERE student_id = ?',
            [student_id]
        );

        if (students.length === 0) {
            return res.status(404).send('Student not found');
        }

        const student = students[0];
        const centerId = student.center;
        const batchNo = student.batchNo;
        const departmentId = student.departmentId;

        if (student.loggedin === 0) {
            return res.status(400).send('Student is already logged out');
        }

        // Verify the controller password using center, batchNo, and departmentId
        const controllerQuery = `
            SELECT controllerdb.controller_pass, batchdb.Start_time, batchdb.batchdate
            FROM controllerdb 
            INNER JOIN batchdb ON controllerdb.batchNo = batchdb.batchNo 
            WHERE controllerdb.center = ? AND controllerdb.batchNo = ? AND controllerdb.departmentId = ?
        `;

        const [controllerResults] = await connection.query(controllerQuery, [centerId, batchNo, departmentId]);

        if (controllerResults.length === 0) {
            return res.status(404).send('Controller data not found');
        }

        const controllerData = controllerResults[0];

        // Verify the controller password
        let decryptedStoredPassword = controllerData.controller_pass;
        try {
            // Attempt to decrypt if it looks encrypted (contains ':')
            if (decryptedStoredPassword && decryptedStoredPassword.includes(':')) {
                decryptedStoredPassword = decrypt(decryptedStoredPassword);
            }
        } catch (err) {
            console.log("Controller password decryption failed:", err.message);
        }

        // Ensure we are comparing strings
        if (String(decryptedStoredPassword) !== String(controller_password)) {
            return res.status(401).send('Unauthorized: Incorrect controller password');
        }

        // Update the student's logged in status and add reset request
        const updateStudentQuery = `
            UPDATE students 
            SET loggedin = 0 
            WHERE student_id = ?
        `;

        const insertResetRequestQuery = `
            INSERT INTO resetrequests 
            (student_id, center, reason, reset_type, reseted_by, approved, time) 
            VALUES (?, ?, ?, ?, ?, 'Approved', ?)
        `;

        await connection.query(updateStudentQuery, [student_id]);
        await connection.query(insertResetRequestQuery, [student_id, centerId, reason, reset_type, 'Controller', currentTime]);

        res.json({
            message: "Student can login again. Reset request approved.",
            requestTime: currentTime
        });
    } catch (err) {
        console.error('Database query error:', err);
        res.status(500).send('Internal server error');
    }
};