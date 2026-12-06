'use strict';
let bloomscapesReclassLayoutApi;
{
const reclassReportColumns = [
    ['lotcode', 'Lotcode'], ['locationcode', 'Location'], ['source', 'SOURCE'],
    ['priority', 'Priority'], ['ptronhand', 'OH'], ['ptrreviewed', 'PTRREVIEWED'],
    ['locationnotedate', 'Loc Note Date'], ['locationptn1', 'LOCATIONPTN1'], ['locationnote', 'Location Note'],
];
const reclassReportSeasons = ['F1', 'S1', 'U1', 'U2', 'U3', 'X', 'Y'];
const reclassReportIdentityFields = [['Common Name','commonname'], ['Item Code','itemcode'], ['Size','contsize'], ['Source','source']];

function reclassReportText(value) {
    return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function reclassReportYear(value) {
    const digits = String(value ?? '').trim();
    if (!/^(?:\d{2}|20\d{2})$/.test(digits)) return null;
    return 2000 + Number(digits.slice(-2));
}

/** Resolve the report badge against the configured season and the physical row. */
function reclassReportInquiryBadge(row, header = {}) {
    if (!['H', 'S'].includes(header.code)) return '';
    const lot = /^(\d{2}|20\d{2})\.(F1|S1|U1|U2|U3|X|Y)$/i.exec(String(row.lotcode || '').trim());
    const rowYear = reclassReportYear(row.saleyear || lot?.[1]);
    const activeYear = reclassReportYear(header.salesYear);
    const activeRank = reclassReportSeasons.indexOf(String(header.season || '').toUpperCase());
    const rank = reclassReportSeasons.indexOf(String(row.season || lot?.[2] || '').toUpperCase());
    if (rowYear === null || activeYear === null || activeRank < 0 || rank < 0) return '';
    return rowYear < activeYear || (rowYear === activeYear && rank <= activeRank) ? header.code : '';
}

/** Keep every move on the original physical row. */
function reclassReportInquiryOhLines(original, moves) {
    const first = String(original ?? '');
    if (!moves.length) return [first];
    const full = moves.length === 1 && Number(first.replaceAll(',', '')) === Number(moves[0].quantity);
    return moves.map((move, index) => {
        const count = full ? '' : '(' + move.quantity + ') ';
        return (index === 0 ? first + ' ' : '') + count + '--> ' + move.destinationSeason;
    });
}

function reclassReportPlannedMoves(actions = {}) {
    return ['moveup', 'movedown'].flatMap(key => {
        const splits = actions[key + 'splits'];
        if (Array.isArray(splits)) return splits;
        if (!actions[key + 'quantity']) return [];
        return [{quantity: actions[key + 'quantity'], destinationSeason: actions[key + 'season']}];
    });
}

function reclassReportCompletedBySource(moves = []) {
    const byId = new Map();
    for (const move of moves) {
        const key = move.source?.unique_id || move.source?.uniqueId;
        if (!key) continue;
        if (!byId.has(key)) byId.set(key, []);
        byId.get(key).push({quantity: move.quantity, destinationSeason: move.destination?.season});
    }
    return byId;
}

function reclassReportReportCells(entry, model, completed, header) {
    const values = entry.values || {};
    const applied = completed.get(entry.unique_id) || [];
    const moves = applied.length ? applied : reclassReportPlannedMoves(entry.actionValues);
    const oh = applied.length && !model.reportRowsPreEdit ? Number(values.ptronhand) +
        applied.reduce((sum, move) => sum + Number(move.quantity), 0) : values.ptronhand;
    const badge = reclassReportInquiryBadge(values, header);
    const inventory = model.v7InventoryFields?.find(change => change.unique_id === entry.unique_id);
    const changed = new Set([...(entry.changedFields || []), ...(inventory?.changedFields || [])]);
    const explanation = model.reclassExplanations?.[entry.unique_id];
    const cells = reclassReportColumns.map(([key]) => {
        let content = reclassReportText(values[key] ?? '');
        if (key === 'lotcode' && badge) content += ' <strong>[' + badge + ']</strong>';
        if (key === 'ptronhand') content = reclassReportInquiryOhLines(oh, moves).map(reclassReportText).join('<br>');
        if (key === 'ptrreviewed' && !content) content = '0';
        if (key === 'locationnote' && explanation) content += '<div>Reclass Explanation&#58; ' + reclassReportText(explanation) + '</div>';
        const moved = key === 'ptronhand' && moves.length > 0;
        if (moved) content = '<strong>' + content + '</strong>';
        const color = moved || changed.has(key) ? '#fef08a' : (badge ? '#eef6f0' : '#ffffff');
        return '<td' + (moved ? ' class="changed"' : '') + ' style="border:1px solid #888;padding:4px;overflow-wrap:anywhere;background-color:' + color + '">' + content + '</td>';
    });
    return '<tr>' + cells.join('') + '</tr>';
}

/** Render the common identity block for the worksheet and the email. */
function reclassReportInquiryIdentity(identity = {}) {
    return reclassReportIdentityFields.map(([label, key]) => '<div><strong>' + label + '</strong> ' + reclassReportText(identity[key]) + '</div>').join('');
}

/** Render the body passed to the signed MIME builder. */
function reclassReportInquiryEmailHtml(model = {}) {
    const header = model.transaction?.inquiryHeader || {};
    const code = ['H','S'].includes(header.code) ? header.code : '';
    const completed = reclassReportCompletedBySource(model.completedMoveSummary);
    const head = reclassReportColumns.map(([, label]) => '<th scope="col">' + label + '</th>').join('');
    const rows = (model.rows || []).map(row => reclassReportReportCells(row, model, completed, header));
    return '<h2>GNC PH Reclass Item Inquiry</h2>' + reclassReportInquiryIdentity(model.identity) +
        '<div><strong>H/S</strong> ' + code + '</div><div><strong>H/S Reason</strong> ' + reclassReportText(header.reason) + '</div>' +
        '<table style="width:100%;border-collapse:collapse"><thead><tr>' + head + '</tr></thead><tbody>' +
        rows.join('') + '</tbody></table>';
}

bloomscapesReclassLayoutApi = Object.freeze({
    inquiryBadge:reclassReportInquiryBadge,
    inquiryOhLines:reclassReportInquiryOhLines,
    inquiryIdentity:reclassReportInquiryIdentity,
    inquiryEmailHtml:reclassReportInquiryEmailHtml
});
}
globalThis.BloomscapesReclassLayout = bloomscapesReclassLayoutApi;
