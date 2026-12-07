/** @param {string} operation Registered Work Projects command. @param {object} parameters Farm-scoped command.
 * @returns {Promise<object|object[]>} Project rows or a receipt. */
async function sendBloomWorkProjectCommand(operation,parameters) {
    const {client,owner} = await requireBloomscapesSession();
    const reading = operation==='list_bloom_work_projects_v1';
    const current = () => parameters.p_farm===getBloomscapesFarm() && (reading || !borrowedHelpPreview());
    if (!current()) throw new Error('Work Projects access changed.');
    const response = await client.rpc(operation,parameters).abortSignal(AbortSignal.timeout(reading ? 6000 : 18000));
    await requireBloomscapesOwner(owner);
    if (!current()) throw new Error('Work Projects access changed.');
    return bloomscapesData(response);
}

/** @param {object} receipt Reclass command result. @param {object} state Current farm and identity.
 * @param {object} row Exact pending project. @returns {boolean} Whether the receipt matches this approval. */
function isBloomWorkApprovalReceipt(receipt,state,row) {
    const move = receipt?.movements?.[0];
    return receipt?.ok===true && receipt.workProjectId===row.id && receipt.warehouse_id===state.farm
        && receipt.workProjectStatus==='approved_reclassed' && receipt.commandId==='work-project:'+row.id
        && /^[1-9][0-9]*$/.test(receipt.revision) && Array.isArray(receipt.rows)
        && move?.sourceUniqueId===row.row_uid && move.sourceWarehouse===state.farm
        && receipt.rows.some(entry=>entry.row?.unique_id===move.destinationUniqueId);
}
