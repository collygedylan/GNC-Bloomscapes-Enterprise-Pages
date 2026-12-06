'use strict';
let gncReclassInquiryViewApi;
{
const { inquiryBadge, inquiryEmailHtml, inquiryIdentity } = globalThis.BloomscapesReclassLayout;

function escapeValue(value) {
    return String(value ?? '').replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

function draftHeader(state, scope) {
    return {code:'', reason:'', ...state?.inquiryHeader, ...scope};
}

function selectCode(code) {
    return ['', 'H', 'S'].map(value => '<option value="' + value + '"' +
        (value === code ? ' selected' : '') + '>' + value + '</option>').join('');
}

function identityFor(state) {
    return {...state.inquiryModel.identity, source: state.snapshot?.source || ''};
}

function modalHeader(state, scope) {
    if (!state?.inquiryModel) return '';
    const header = draftHeader(state, scope);
    const reasons = new Set(["5' H", ...state.inquiryModel.locationRows.map(row => row.values?.holdstopreason).filter(Boolean)]);
    const presets = Array.from(reasons, reason => '<option value="' + escapeValue(reason) + '"></option>').join('');
    return '<fieldset class="argos-reclass-report-header"><legend>Inquiry header</legend>' + inquiryIdentity(identityFor(state)) +
        '<label>H/S <select data-inquiry-header="code" onchange="GncReclassInquiry.edit(argosInventoryTransactionState,this,renderArgosInventoryTransactionInquiryModel,generateArgosInventoryTransactionId)">' + selectCode(header.code) + '</select></label>' +
        '<label>H/S Reason <input data-inquiry-header="reason" list="reclass-inquiry-reasons" maxlength="1000" value="' +
        escapeValue(header.reason) + '" oninput="GncReclassInquiry.edit(argosInventoryTransactionState,this,renderArgosInventoryTransactionInquiryModel,generateArgosInventoryTransactionId)"></label>' +
        '<datalist id="reclass-inquiry-reasons">' + presets + '</datalist><details ontoggle="GncReclassInquiry.preview(this,argosInventoryTransactionState,getArgosReclassRowProposalMap,getArgosReclassScopeSettings)"><summary>Email preview</summary><div style="overflow-x:auto"></div></details></fieldset>';
}

function updateHeader(state, control) {
    if (!state || state.submitting || state.pendingReclassMove) return false;
    const field = control.dataset.inquiryHeader;
    if (field !== 'code' && field !== 'reason') return false;
    if (field === 'code' && !['','H','S'].includes(control.value)) return false;
    state.inquiryHeader = {...state.inquiryHeader, [field]: control.value};
    return true;
}

function worksheetBadge(entry, header) {
    return inquiryBadge({...entry.values, season:entry.sourceRow?.SEASON || entry.sourceRow?.season || entry.values?.season,
        saleyear:entry.sourceRow?.SALEYEAR || entry.sourceRow?.saleyear || entry.values?.saleyear}, header);
}

function previewRow(entry, overlay) {
    const values = {...entry.values};
    const actionValues = {};
    const changedFields = [];
    for (const edit of overlay?.fieldEdits || []) {
        values[edit.field] = edit.value ?? values[edit.field];
        changedFields.push(edit.field);
    }
    for (const proposal of overlay?.proposals || []) {
        if (proposal.action === 'move_up') actionValues.moveupsplits = proposal.splits;
        if (proposal.action === 'move_down') actionValues.movedownsplits = proposal.splits;
        if (proposal.action === 'priority_change') {
            values.priority = proposal.priority;
            changedFields.push('priority');
        }
    }
    values.season ||= entry.sourceRow?.SEASON || entry.sourceRow?.season;
    values.saleyear ||= entry.sourceRow?.SALEYEAR || entry.sourceRow?.saleyear;
    return {unique_id:entry.unique_id, values, actionValues, changedFields};
}

function emailPreview(state, payload) {
    const overlays = new Map(payload.rowOverlays.map(row => [row.unique_id, row]));
    const rows = state.inquiryModel.locationRows.map(entry => previewRow(entry, overlays.get(entry.unique_id)));
    return inquiryEmailHtml({identity:identityFor(state), rows, transaction:payload.transaction, reclassExplanations:payload.reclassExplanations});
}

function edit(state, control, render, token) {
    if (!updateHeader(state, control)) return;
    state.idempotencyToken = token('reclass_inquiry');
    if (control.dataset.inquiryHeader === 'code') render(state);
    const details = control.closest('fieldset')?.querySelector('details');
    if (details) details.open = false;
}

function preview(details, state, proposals, scope) {
    if (!details.open || !state || !details.isConnected) return;
    const rowOverlays = state.inquiryModel.locationRows.map(entry => ({
        unique_id:entry.unique_id, proposals:Object.values(proposals(entry.unique_id, false) || {}),
    }));
    details.lastElementChild.innerHTML = emailPreview(state, {rowOverlays, transaction:{inquiryHeader:draftHeader(state, scope())}});
}

function rowMetrics(values) {
    const fields = [['OH',values.ptronhand],['REV',values.ptrreviewed || 0],['AVL',values.ptravailable],['PRI',values.priority]];
    return fields.map(([label,value]) => '<span>' + label + ' ' + escapeValue(value === '' || value == null ? 'â€”' : value) + '</span>').join('');
}

gncReclassInquiryViewApi = Object.freeze({modalHeader, draftHeader, edit, worksheetBadge, emailPreview, preview, rowMetrics});
}
globalThis.GncReclassInquiry = gncReclassInquiryViewApi;
