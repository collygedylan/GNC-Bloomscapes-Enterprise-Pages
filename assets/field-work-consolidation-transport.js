/**
 * @param {object} item Exact item displayed in the selected farm.
 * @param {number|string} year Sale year.
 * @param {AbortSignal} signal
 * @returns {Promise<object>} Same-farm capacity and move options.
 */
async function readFieldWorkConsolidation(item,year,signal) {
    if (!canViewFieldWorkConsolidation()) throw new Error('Field Work Consolidation access is required.');
    const owner = getSupabaseReadIdentityScope();
    const subject = activeConsolidationUser()?.username;
    const farm = getBloomscapesFarm();
    const headers = getPassiveNativeAuthRequestHeaders();
    if (!headers?.Authorization) throw new Error('Sign in to check live bed capacity.');
    const result = await readConsolidationCapacityResource({p_farm:farm,p_itemcode:item.code,p_saleyear:Number(year)},headers,signal);
    if (signal.aborted || farm!==getBloomscapesFarm() || owner!==getSupabaseReadIdentityScope()
        || !canViewFieldWorkConsolidation() || subject!==activeConsolidationUser()?.username) {
        throw new DOMException('Consolidation scope changed','AbortError');
    }
    if (result?.farm!==farm || !Array.isArray(result.suggestions)) {
        throw new Error('The live capacity response did not match the selected farm.');
    }
    return result;
}

async function readConsolidationCapacityResource(body,headers,signal) {
    const send = authorization => fetchWithTimeout(SUPABASE_URL+'/rest/v1/rpc/read_bloom_move_capacity_v1',{
        method:'POST',headers:authorization,signal,body:JSON.stringify(body),cache:'no-store',referrerPolicy:'no-referrer'
    },6000,'Field Work Consolidation');
    const response = await sendPassiveNativeRead(send,headers,signal);
    if (!response.ok) throw new Error('Live bed capacity is unavailable ('+response.status+').');
    return response.json();
}
