/**
 * @param {object} item Exact item displayed in the selected farm.
 * @param {number|string} year Sale year.
 * @param {AbortSignal} signal
 * @param {string} period Requested sales-year partition.
 * @returns {Promise<object>} Same-farm capacity and move options.
 */
async function readFieldWorkConsolidation(item,year,signal,period) {
    if (!canViewFieldWorkConsolidation()) throw new Error('Field Work Consolidation access is required.');
    const owner = getSupabaseReadIdentityScope();
    const subject = activeConsolidationUser()?.username;
    const farm = getBloomscapesFarm();
    const headers = getPassiveNativeAuthRequestHeaders();
    if (!headers?.Authorization) throw new Error('Sign in to check live bed capacity.');
    const request = {p_farm:farm,p_itemcode:item.code,p_saleyear:Number(year)};
    if (period) request.p_period = period;
    const result = await readConsolidationCapacityResource(request,headers,signal);
    if (signal.aborted || farm!==getBloomscapesFarm() || owner!==getSupabaseReadIdentityScope()
        || !canViewFieldWorkConsolidation() || subject!==activeConsolidationUser()?.username) {
        throw new DOMException('Consolidation scope changed','AbortError');
    }
    if (result?.farm!==farm || (period && result.period!==period) || !Array.isArray(result.suggestions)) {
        throw new Error('The live capacity response did not match the selected farm.');
    }
    return result;
}

async function readConsolidationCapacityResource(body,headers,signal) {
    const rpc = body.p_period ? 'read_bloom_move_capacity_v2' : 'read_bloom_move_capacity_v1';
    const send = authorization => fetchWithTimeout(SUPABASE_URL+'/rest/v1/rpc/'+rpc,{
        method:'POST',headers:authorization,signal,body:JSON.stringify(body),cache:'no-store',referrerPolicy:'no-referrer'
    },6000,'Field Work Consolidation');
    const response = await sendPassiveNativeRead(send,headers,signal);
    if (!response.ok) throw new Error('Live bed capacity is unavailable ('+response.status+').');
    return response.json();
}
