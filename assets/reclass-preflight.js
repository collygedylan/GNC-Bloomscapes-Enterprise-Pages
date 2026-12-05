/** Checks whether this worksheet still belongs to the authorized session.
 * @param {object|null} state The open worksheet.
 * @returns {void}
 */
function ensureArgosReclassSubmissionVerification(state = null) {
    const identityKey = getArgosReclassLiveEditIdentityKey();
    if (!state || !canUseProductionLiveSync() || !getSupabaseReadIdentityScope()
        || state.verificationIdentityKey && state.verificationIdentityKey !== identityKey
        || state.verifiedInquiryGroup && state.verifiedInquiryGroup.identityKey !== identityKey) {
        throw Object.assign(new Error('Reclass access changed. Sign in to the original account before submitting this draft.'),
            { code: 'RECLASS_SESSION_REQUIRED' });
    }
}

function readReclassConfirmationPayload() {
    return applyArgosInventoryTransactionSourceContext(buildArgosInventoryTransactionPayload());
}

function reclassExceptionReason(error) {
    const identifier = /^(?:INVENTORY_RECLASS|DRIVE_RECLASS|RECLASS)_[A-Z0-9_]{2,70}$/;
    const message = String(error?.message || error?.code || '');
    const code = String(error?.code || '');
    if (identifier.test(message)) return message;
    if (identifier.test(code)) return code;
    if (/The draft changed\./i.test(message)) return 'RECLASS_DRAFT_CHANGED';
    if (/choose at least one|reclass explanation|quantity|requires a hold\/stop reason/i.test(message)) {
        return 'RECLASS_DRAFT_VALIDATION_REQUIRED';
    }
    if (/is not defined|before initialization/.test(message)) return 'RECLASS_RUNTIME_REFERENCE_ERROR';
    if (/is not a function|cannot read properties/i.test(message)) return 'RECLASS_RUNTIME_TYPE_ERROR';
    return 'RECLASS_OPERATION_FAILED';
}

/** Publishes a bounded exception reason without copying worksheet text into Watchdog. */
function reportReclassOperationException(error, operation) {
    const reason = reclassExceptionReason(error);
    if (!['RECLASS_DRAFT_CHANGED', 'RECLASS_DRAFT_VALIDATION_REQUIRED'].includes(reason)) {
        globalThis.GncRuntimeWatchdog?.record?.('OPERATIONAL_FAILURE', {
            severity: 'high',
            sub_module: 'reclass',
            error_message: 'Reclass ' + operation + ' failed: ' + reason,
            suspected_functions: [operation]
        });
    }
}

function reportReclassPreflightFailure(error) {
    reportReclassOperationException(error, 'preflight');
    const message = String(error?.message || error?.code || 'Review the Reclass worksheet before submitting.');
    showToast('Review Reclass', message, true, { requestInputGuidance: true });
}

function dispatchConfirmedReclassDraft(state, identity, fingerprint, payload, mode) {
    if (argosInventoryTransactionState !== state || identity !== getArgosReclassLiveEditIdentityKey()
        || state.submitting || state.pendingReclassMove) return;
    try {
        ensureArgosReclassSubmissionVerification(state);
        if (fingerprint !== JSON.stringify(readReclassConfirmationPayload())) {
            throw new Error('The draft changed. Review the updated changes before submitting.');
        }
        if (mode === 'review') void openEvalWorkSetupFromReclass(payload);
        else void submitArgosInventoryTransaction(null, payload);
    } catch (error) {
        reportReclassPreflightFailure(error);
    }
}

function describeReclassProposal(proposal, sourceLot) {
    const label = ARGOS_INVENTORY_TRANSACTION_REQUEST_LABELS[proposal.action]
        || getReclassActionWorkflowV5Config(proposal.action)?.label || proposal.action;
    if (proposal.splits) {
        const lotPrefix = String(sourceLot || '').replace(/[.][^.]+$/, '');
        return label + ': ' + proposal.splits
            .map(split => split.quantity + ' → Lot ' + lotPrefix + '.' + split.destinationSeason).join(', ');
    }
    if (proposal.action === 'priority_change') return 'Priority Change: PRI ' + (proposal.priority || 'clear');
    if (proposal.action === 'sheared') return 'Sheared to #: ' + proposal.quantity;
    return label;
}

function describeReclassFieldEdit(edit) {
    const label = edit.field === 'locationnote' ? 'Location Note' : edit.field;
    return label + ': ' + (edit.expected || 'blank') + ' → ' + (edit.value ?? edit.decision ?? 'blank');
}

function describeReclassRowChanges(row, holds) {
    const proposals = row.proposals || [];
    const changes = proposals.map(proposal => describeReclassProposal(proposal, row.expected.lotcode));
    const moved = proposals.flatMap(proposal => proposal.splits || []).reduce((sum, split) => sum + Number(split.quantity), 0);
    if (moved) changes.push('Remaining: ' + (Number(row.expected.ptronhand) - moved));
    for (const hold of holds) {
        if (hold.sourceUid !== row.unique_id) continue;
        const rule = getReclassActionWorkflowV5Config(hold.action);
        changes.push(rule.label + ': Code ' + rule.code + (hold.reason ? ' — ' + hold.reason : '') + ' (server-authorized scope)');
    }
    changes.push(...(row.fieldEdits || []).map(describeReclassFieldEdit));
    if (row.resolution) changes.push('Review: ' + row.resolution);
    return changes;
}

function buildArgosReclassSubmissionSummary(payload = {}) {
    const holds = payload.transaction?.holdStopProposals || [];
    return (payload.rowOverlays || []).map(row => {
        const changes = describeReclassRowChanges(row, holds);
        if (!changes.length) return '';
        changes.push('Reclass Explanation: ' + (payload.reclassExplanations?.[row.unique_id] || '(Optional for Admin — not provided)'));
        const identity = escapeHtml(row.expected.locationcode) + ' · Lot ' + escapeHtml(row.expected.lotcode);
        return '<li><strong>' + identity + '</strong><br>' + changes.map(escapeHtml).join('<br>') + '</li>';
    }).join('');
}

/** Confirms a new worksheet or recovers the exact previously confirmed move.
 * @param {Event|null} event The worksheet form event.
 * @param {string} mode Apply or send as review.
 * @returns {false} Prevents default form submission.
 */
function requestArgosReclassSubmission(event = null, mode = 'apply') {
    event?.preventDefault?.();
    const state = argosInventoryTransactionState;
    if (!state || state.submitting) return false;
    try {
        ensureArgosReclassSubmissionVerification(state);
        if (state.pendingReclassMove) {
            if (mode === 'apply') void submitArgosInventoryTransaction();
            return false;
        }
        const payload = readReclassConfirmationPayload();
        const fingerprint = JSON.stringify(payload);
        const identity = getArgosReclassLiveEditIdentityKey();
        const item = document.getElementById('argos-inventory-transaction-title')?.textContent || '';
        const summary = '<p><strong>Item:</strong> ' + escapeHtml(item) + '</p><ul>' + buildArgosReclassSubmissionSummary(payload) + '</ul>';
        return showArgosReclassConfirmation('Confirm Reclass Submission?', summary,
            () => dispatchConfirmedReclassDraft(state, identity, fingerprint, payload, mode));
    } catch (error) {
        reportReclassPreflightFailure(error);
        return false;
    }
}

function reclassInquiryWriteRows(payload) {
    const overlays = payload.rowOverlays || [];
    const holdRows = payload.transaction?.holdStopProposals || [];
    return [...new Set([payload.source?.unique_id, ...overlays.map(row => row.unique_id),
        ...holdRows.map(row => row.sourceUid)].filter(Boolean))].sort();
}

function sendReclassInquiry(operation, payload, options) {
    return postReclassCommand({ ...payload, action: 'drive_reclass_inquiry', operation }, {
        timeoutMs: Math.max(3000, Number(options.timeoutMs) || 18000),
        label: 'Drive Reclass ' + operation,
        signal: options.signal,
        idempotencyKey: String(options.idempotencyKey || payload.idempotencyToken || '').trim()
    });
}

/** Uses the same ordered per-row queue for each overlapping inquiry write.
 * @param {string} operation The requested inquiry operation.
 * @param {object} payload The inquiry command or lookup.
 * @param {object} options Authenticated transport options.
 * @returns {Promise<unknown>} The API response.
 */
function driveReclassApi(operation = 'create', payload = {}, options = {}) {
    const command = String(operation || '').trim().toLowerCase();
    const body = payload && typeof payload === 'object' ? payload : {};
    const send = () => sendReclassInquiry(command, body, options);
    if (command !== 'create' || !body.idempotencyToken) return send();
    const writeKey = 'reclass|' + body.idempotencyToken;
    // Acquire row locks in the same order for each overlapping inquiry.
    const enqueue = reclassInquiryWriteRows(body).reduceRight(
        (next, id) => () => serializeSuspendTagRowWrite({ UNIQUE_ID: id }, next, writeKey), send);
    return enqueue();
}
