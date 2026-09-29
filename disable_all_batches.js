/**
 * Disable ALL batches (batchstatus = 0) across every department.
 * Prints the currently-active batches first (so they can be re-enabled later),
 * then disables all, then verifies none remain active.
 */
const connection = require('./config/db1');

async function main() {
    const [[{ db }]] = await connection.query('SELECT DATABASE() AS db');
    console.log(`Database: ${db}\n`);

    const [active] = await connection.query(
        'SELECT batchNo, departmentId, batchdate FROM batchdb WHERE batchstatus = 1 ORDER BY departmentId, batchNo');
    console.log(`Currently ACTIVE batches (${active.length}) — record these to re-enable later:`);
    active.forEach(b => console.log(`  dept ${b.departmentId}  batch ${b.batchNo}  ${b.batchdate || ''}`));

    const [res] = await connection.query('UPDATE batchdb SET batchstatus = 0 WHERE batchstatus <> 0');
    console.log(`\nDisabled ${res.affectedRows} batch(es).`);

    const [[{ stillActive }]] = await connection.query(
        'SELECT COUNT(*) AS stillActive FROM batchdb WHERE batchstatus = 1');
    console.log(`Active batches remaining (should be 0): ${stillActive}`);
    process.exit(0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
