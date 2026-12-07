const parkHillMeasuredRanges = [
    ['A', 1, [33, 47, 60, 75, 87, 87, 70, 85, 86, 85]],
    ['B', 1, [7.5, 22, 33, 42, 47, 57, 70, 92, 91, 94, 94, 94, 94, 94, 94]],
    ['C', 6, [110, 115, 110, 115, 115, 113, 116, 114, 117, 96, 75, 52, 30, 12]],
    ['D', 4, [91, 86, 77, 77, 106, 110, 111, 112, 113, 64, 77.5, 88, 101, 115, 126, 125, 121, 107, 86, 61.5, 37.5, 13.5, 169, 75.5, 112, 96, 77.5, 50, 32.5, 19, 9]],
    ['E', 1, [47, 38, 30, 22, 16, 70, 70, 70, 70, 70, 75, 80, 80, 82, 82, 82, 82, 82, 52, 71, 71, 104, 104]],
    ['F', 1, [13.5, 26, 48, 72, 79.5, 93, 67, 75.5, 80, 88.5, 93.5, 98, 69, 112, 116, 70, 115.5, 115, 115, 76, 36.5, 73, 75, 78]],
    ['G', 1, [81, 168, 164, 147, 132, 115, 115, 115, 115, 115, 116, 117, 117, 117, 117, 116.5, 112, 80, 80, 79, null, 78, 77, 78, 76, 76, 54]],
    ['H', 1, [102, 119, 115, 87, 76.5, 66, 59, 53, 47, 41.5, 36.5, 30, 23.5, 17]],
    ['I', 1, [61, 124, 130.5, 96, 92.5, 84, 75, 54, 54, 44.5, 36, 21, 19, 17]],
    ['J', 1, [13.5, 26.5, 27, 24, 24]],
    ['K', 1, [30, 39, 39, 39, 39]],
    ['L', 1, [101, 101, 101, 101, 101, 101, 101, 101]],
];

/** @param {string} location Drive Mode location or block search term. @returns {string} Canonical block or an empty value. */
function normalizeDriveBedBlock(location) {
    const value = String(location ?? '').trim().toUpperCase();
    const forward = value.match(/^([A-Z])[ .-]*(\d{1,2})(?:[ .-](?:\d{1,3}|EAST))?$/);
    const reverse = value.match(/^(\d{1,2})[ .-]*([A-Z])$/);
    const [alpha, number] = forward ? forward.slice(1) : reverse ? [reverse[2], reverse[1]] : [];
    return alpha ? alpha + '.' + number.padStart(2, '0') + '.000' : '';
}

/** @param {string} farm Confirmed farm. @returns {Map<string,number>} Measured parent blocks, excluding aliases and unmeasured blocks. */
function parkHillMeasuredBedTable(farm) {
    const beds = new Map();
    if (farm !== '10-PH') return beds;
    for (const [alpha, start, counts] of parkHillMeasuredRanges) {
        counts.forEach((total,index)=>{
            if (total !== null) beds.set(normalizeDriveBedBlock(alpha + (start + index)),total);
        });
    }
    return beds;
}
