/**
 * @param {object} item Exact item displayed in the selected farm.
 * @param {number|string} year Sale year.
 * @param {AbortSignal} signal
 * @param {string} period Requested sales-year partition.
 * @returns {Promise<object>} Same-farm capacity and move options.
 */
async function readFieldWorkConsolidation(item,year,signal,period) {
    const result = period
        ? await readDriveBedAdvisor({p_item:item.code,p_year:Number(year),p_period:period},signal)
        : await readScopedConsolidation('read_bloom_move_capacity_v1',{p_itemcode:item.code,p_saleyear:Number(year)},signal);
    if ((period && result.period!==period) || !Array.isArray(result.suggestions)) {
        throw new Error('The live capacity response did not match the selected sales year.');
    }
    return result;
}

/** @param {object} parameters Exact block, item period, or empty summary scope. @param {AbortSignal} signal Active read.
 * @returns {Promise<object>} Farm-scoped Drive Mode advisory data. */
async function readDriveBedAdvisor(parameters,signal) {
    const result = await readScopedConsolidation('read_bloom_drive_bed_advisor_v1',parameters,signal);
    if (parameters.p_block && (result.block!==parameters.p_block || !Array.isArray(result.items))) {
        throw new Error('The live capacity response did not match the selected block.');
    }
    return result;
}

/** @param {string} block Target block. @param {string} itemcode Source ItemCode.
 * @param {string} contsize Source container size. @param {AbortSignal} signal Active read.
 * @returns {Promise<object>} Same-farm stock and outstanding planting evidence for the exact block. */
async function readBloomWorkBedSpace(block,itemcode,contsize,signal) {
    const result = await readScopedConsolidation('read_bloom_work_bed_space_v1',
        {p_block:block,p_itemcode:itemcode ?? null,p_contsize:contsize ?? null},signal);
    if (result.block!==block || !Array.isArray(result.inventory) || !Array.isArray(result.plantings)) {
        throw new Error('The bed-space response did not match the selected block.');
    }
    return result;
}

async function readScopedConsolidation(rpc,parameters,signal) {
    if (!canViewFieldWorkConsolidation()) throw new Error('Field Work Consolidation access is required.');
    const owner = getSupabaseReadIdentityScope();
    const subject = activeConsolidationUser()?.username;
    const farm = getBloomscapesFarm();
    const headers = getPassiveNativeAuthRequestHeaders();
    if (!headers?.Authorization) throw new Error('Sign in to check live bed capacity.');
    const result = await readConsolidationCapacityResource(rpc,{...parameters,p_farm:farm},headers,signal);
    if (signal.aborted || farm!==getBloomscapesFarm() || owner!==getSupabaseReadIdentityScope()
        || !canViewFieldWorkConsolidation() || subject!==activeConsolidationUser()?.username) {
        throw new DOMException('Consolidation scope changed','AbortError');
    }
    if (result?.farm!==farm) {
        throw new Error('The live capacity response did not match the selected farm.');
    }
    return result;
}

async function readConsolidationCapacityResource(rpc,body,headers,signal) {
    const timeoutMs = rpc==='read_bloom_drive_bed_advisor_v1' ? 30000 : 6000;
    const send = authorization => fetchWithTimeout(SUPABASE_URL+'/rest/v1/rpc/'+rpc,{
        method:'POST',headers:authorization,signal,body:JSON.stringify(body),cache:'no-store',referrerPolicy:'no-referrer'
    },timeoutMs,'Field Work Consolidation');
    const response = await sendPassiveNativeRead(send,headers,signal);
    if (!response.ok) throw new Error('Live bed capacity is unavailable ('+response.status+').');
    return response.json();
}
