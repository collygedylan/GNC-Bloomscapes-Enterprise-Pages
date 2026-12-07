/** @param {object[]} rows Farm-scoped summary receipt. @param {string} farm Confirmed farm. @returns {object[]} Validated block summaries. */
function validateDriveBedSummary(rows,farm) {
    if (!Array.isArray(rows) || new Set(rows.map(row=>row.block)).size !== rows.length) throw Error('Invalid bed summary.');
    const authority = parkHillMeasuredBedTable(farm);
    if (authority.size && (rows.length!==authority.size || rows.some(row=>authority.get(row.block)!==Number(row.total)))) {
        throw Error('The Park Hill bed summary does not match the measured block table.');
    }
    return rows;
}

/** @param {object[]} rows Confirmed block summaries. @param {string} query Header filter. @returns {object[]} Matching measured blocks. */
function filterDriveBedBlocks(rows,query) {
    const search = query.trim().toUpperCase();
    const block = normalizeDriveBedBlock(search);
    return rows.filter(row=>block ? row.block===block : row.block.includes(search));
}
