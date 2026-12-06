const FARM_SNAPSHOT_PAGE_SIZE = 1000;
const INTERACTIVE_SOC_READ_WIDTH = 3;

function bloomscapesFarmSnapshotSignal(background) {
    return background ? background.signal() : window.BloomscapesBatteryGovernor.viewSignal();
}

/** @param {string} farm Farm code. @param {object} background Read lifecycle. @returns {Promise<object>} Farm and dataset revisions. */
async function readBloomscapesFarmRevision(farm,background) {
    if (background) await background.checkpoint();
    const signal = bloomscapesFarmSnapshotSignal(background);
    const {data,error} = await getSupabaseBrowserClient().rpc('gnc_read_farm_snapshot_revision',{p_farm:farm}).abortSignal(signal);
    if (error) throw error;
    if (data?.farm_code!==farm || typeof data.revision!=='string') throw new Error('Farm revision scope was not confirmed.');
    if (typeof data.erp_revision === 'string') {
        const datasets = data.dataset_revisions || null;
        return {key:JSON.stringify([data.revision,data.erp_revision,datasets]),datasets};
    }
    const status = await readBloomscapesFarmPage('gnc_00_core_erp_sync_status',
        'select=target_key,last_synced_at&farm_code=eq.'+farm+'&order=target_key.asc',false,signal,background,farm);
    if (!status) throw new Error('ERP snapshot revision was not confirmed.');
    return {key:JSON.stringify([data.revision,status.rows]),datasets:null};
}

/** @param {string} farm Farm code. @param {Function} assertCurrent Checks ownership. @param {object} background Read lifecycle. @param {Function} publishOwners Verified assignment publisher. @param {object} refresh Previously published rows and current revision. @returns {Promise<object>} Complete stable snapshot. */
async function readBloomscapesFarmSnapshot(farm,assertCurrent,background,publishOwners,refresh) {
    for (let attempt=0;attempt<3;attempt++) {
        assertCurrent();
        try { return await readOneFarmSnapshot(farm,assertCurrent,background,publishOwners,refresh,attempt); }
        catch (error) {
            if (error.code!=='FARM_SNAPSHOT_REVISION_CHANGED') throw error;
            if (attempt===2) throw Object.assign(new Error('Farm snapshot changed on all three reads.'),{code:'FARM_SNAPSHOT_UNSTABLE',cause:error});
        }
    }
}

function reusableFarmDataset(key,previous,receipt) {
    const revision = receipt.datasets?.[key];
    return typeof revision === 'string' && revision === previous?.datasetRevisions?.[key]
        && (key === 'owners' ? !!previous.owners : Array.isArray(previous[key]));
}

async function readOneFarmSnapshot(farm,assertCurrent,background,publishOwners,refresh,attempt) {
    if (background) await background.checkpoint();
    const [lastSyncRevisionAt,receipt] = await Promise.all([
        readBatteryRevisionPulse(farm,bloomscapesFarmSnapshotSignal(background)),
        (!attempt && refresh?.receipt) || readBloomscapesFarmRevision(farm,background)
    ]);
    assertCurrent();
    const previous = refresh?.previous;
    const reuse = key => reusableFarmDataset(key,previous,receipt);
    const [entries,owners] = await Promise.all([
        readBloomscapesFarmSnapshotTables(farm,assertCurrent,background,reuse),
        reuse('owners') ? previous.owners : readVerifiedBloomscapesFarmOwners(farm,receipt.key,assertCurrent,background,publishOwners)
    ]);
    assertCurrent();
    const confirmed = await readBloomscapesFarmRevision(farm,background);
    assertCurrent();
    if (confirmed.key!==receipt.key) throw Object.assign(
        new Error('Inventory was updated during the snapshot read.'),{code:'FARM_SNAPSHOT_REVISION_CHANGED'});
    return {...previous,farm,revision:receipt.key,datasetRevisions:receipt.datasets,lastSyncRevisionAt,
        ...Object.fromEntries(entries),owners};
}

async function readVerifiedBloomscapesFarmOwners(farm,revision,assertCurrent,background,publish) {
    if (typeof appAccessSnapshotLoadPromise !== 'undefined' && appAccessSnapshotLoadPromise) {
        await appAccessSnapshotLoadPromise;
    }
    assertCurrent();
    const saved = publish && reusableBloomscapesOwnerReceipt(farm,revision);
    if (saved) return saved;
    const owners = await readBloomscapesAssignedOwnerSnapshot(farm,bloomscapesFarmSnapshotSignal(background),background);
    assertCurrent();
    publish?.(farm,owners,revision);
    return owners;
}

async function readBloomscapesFarmSnapshotTables(farm,assertCurrent,background,reuse) {
    const contracts = getErpFarmReadContracts(farm).filter(([key])=>key!=='assigned' && key!=='defaults' && !reuse(key));
    const read = async ([key,table,column,order])=>{
        if (key==='soc' && !background?.isSpeculative?.()) await waitForBloomscapesSocWindow(assertCurrent);
        return [key,await readBloomscapesFarmTable(table,column,order,farm,assertCurrent,undefined,background)];
    };
    const soc = contracts.findIndex(([key])=>key==='soc');
    if (soc>=0 && !hasImmediateFarmSocDemand()) contracts.push(...contracts.splice(soc,1));
    const completed = [];
    for (let index=0;index<contracts.length;index++) {
        completed.push(await read(contracts[index]));
        if (index + 1 < contracts.length) await new Promise(resolve=>setTimeout(resolve,150));
    }
    return completed;
}

function hasImmediateFarmSocDemand() {
    return typeof getCurrentVisibleViewId !== 'function' || isBloomscapesSocForeground(getCurrentVisibleViewId());
}

async function waitForBloomscapesSocWindow(assertCurrent) {
    if (hasImmediateFarmSocDemand()) return;
    const arrived = Date.now();
    for (let check=0;check<32;check++) {
        assertCurrent();
        if (hasImmediateFarmSocDemand()) return;
        const settled = Date.now() - Math.max(arrived,lastViewSwitchAt) >= 4000;
        if (settled && !shouldDeferInteractiveBackgroundWork()) return;
        await new Promise(resolve=>setTimeout(resolve,250));
    }
    assertCurrent();
}

/** @param {string} farm Farm code. @param {AbortSignal} signal Active scope. @param {object} background Read lifecycle. @returns {Promise<object>} Verified farm owners. */
async function readBloomscapesAssignedOwnerSnapshot(farm,signal,background) {
    if (!bloomscapesFarmState.confirmed) throw new DOMException('Session farm is not confirmed.','AbortError');
    if (background) await background.checkpoint();
    const active = background?.signal() || signal;
    const permission = getPassiveNativeReadPermissionVersion();
    return runDedupeSupabaseRead('farm-assigned-owners:'+farm+':'+permission,
        ({signal: shared}) => fetchBloomscapesAssignedOwners(farm,shared),{signal:active,maxAttempts:1});
}

async function fetchBloomscapesAssignedOwners(farm,signal) {
    const headers = getPassiveNativeAuthRequestHeaders() || await getNativeAuthRequestHeaders();
    if (!headers?.Authorization) throw nativeSessionRecoveryError();
    signal.throwIfAborted();
    const rpc = 'gnc_read_assigned_owner_snapshot';
    const send = authorization => window.GncDatabase.fetchRpc(SUPABASE_URL,rpc,{
        method:'POST',headers:authorization,body:JSON.stringify({p_farm:farm}),signal,
        cache:'no-store',referrerPolicy:'no-referrer'
    },10000,rpc);
    const response = await sendPassiveNativeRead(send,headers,signal);
    if (!response.ok) throw await createSupabaseReadResponseError(response,'Farm assigned owners unavailable');
    const data = await response.json();
    if (data?.farm!==farm || !Array.isArray(data.defaults) || !Array.isArray(data.blocks) || !Array.isArray(data.overrides)) {
        throw new Error('Farm owner snapshot was not confirmed.');
    }
    return data;
}

async function readBloomscapesFarmTable(table,column,order,farm,assertCurrent,signal = window.BloomscapesBatteryGovernor.viewSignal(),background) {
    const read = offset => readBloomscapesFarmPage(table,erpFarmReadQuery(table,column,order,farm,offset),offset===0,signal,background,farm);
    assertCurrent();
    const first = await read(0);
    assertCurrent();
    const total = first?.total;
    if (!Number.isSafeInteger(total) || total < 0 || total > 100000) {
        throw new Error('Farm snapshot count was not confirmed.');
    }
    if (!isCompleteFarmSnapshotPage(first,0,total)) throw changingFarmPage();
    const rows=first.rows.slice(0,0), keys=new Set();
    appendSnapshotKeys(rows,keys,first.rows,order);
    for (let offset=FARM_SNAPSHOT_PAGE_SIZE;offset<total;) {
        const width = table === 'gnc_all_soc_master' && !background?.isSpeculative() ? INTERACTIVE_SOC_READ_WIDTH : 1;
        const count = Math.min(width,Math.ceil((total-offset)/FARM_SNAPSHOT_PAGE_SIZE));
        const offsets = Array.from({length:count},(_,index)=>offset+index*FARM_SNAPSHOT_PAGE_SIZE);
        const pages = await Promise.all(offsets.map(read));
        assertCurrent();
        if (!pages.every((page,index)=>isCompleteFarmSnapshotPage(page,offsets[index],total))) {
            throw changingFarmPage();
        }
        for (const page of pages) appendSnapshotKeys(rows,keys,page.rows,order);
        offset += count * FARM_SNAPSHOT_PAGE_SIZE;
    }
    if (rows.length!==total) throw changingFarmPage();
    return rows;
}

function changingFarmPage() {
    return Object.assign(new Error('Complete farm snapshot could not be verified; previous inventory retained.'),{code:'FARM_SNAPSHOT_REVISION_CHANGED'});
}

function appendSnapshotKeys(records,keys,rows,key) {
    for (const row of rows) {
        const id=typeof row==='object'?row?.[key]:row;
        if (id==null || id==='') throw new Error('Missing farm row identity.');
        if (keys.has(id)) throw changingFarmPage();
        keys.add(id);
        records.push(row);
    }
}

function isCompleteFarmSnapshotPage(page,offset,total) {
    return Array.isArray(page?.rows) && (page.total==null || page.total===total) && page.rows.length === Math.min(FARM_SNAPSHOT_PAGE_SIZE,total-offset);
}

function captureBloomscapesFarmPageOwner(farm,signal) {
    const identity=getSupabaseReadIdentityScope(),epoch=nativeAuthRecoveryEpoch;
    const permission=appAccessSnapshotState.snapshot?.dataPermissionVersion || '';
    return ()=>!signal?.aborted && nativeAuthSessionActive && epoch===nativeAuthRecoveryEpoch
        && identity===getSupabaseReadIdentityScope() && permission===(appAccessSnapshotState.snapshot?.dataPermissionVersion || '')
        && farm===getBloomscapesFarm() && getBloomscapesAllowedFarms().includes(farm);
}

async function readBloomscapesFarmPage(table,query,count,signal,background,farm) {
    if (background) await background.checkpoint();
    const activeSignal = background ? background.signal() : signal;
    const current = captureBloomscapesFarmPageOwner(farm,activeSignal);
    const read = () => fetchDirectPostgrestReadPage(table,query,{count,signal:background ? background.signal() : signal},false);
    try { return await read(); }
    catch (error) {
        if (activeSignal?.aborted) {
            const promoted = background?.signal();
            if (!promoted || promoted === activeSignal) activeSignal.throwIfAborted();
            await background.checkpoint();
            return read();
        }
        if (background && error.code==='DATASET_READ_SCOPE_CHANGED') {
            await background.checkpoint();
            return read();
        }
        if (!isRetryableFarmReadTransport(error) || background?.isSpeculative() || !current()
            || error.status===401 || error.status===403) throw error;
        const page=await read();
        if (!current()) throw staleSupabaseReadScopeError();
        return page;
    }
}

/** @param {Error} error Transport failure. @returns {boolean} Whether the active farm read may retry. */
function isRetryableFarmReadTransport(error) {
    if (error?.name === 'AbortError' || [401,403].includes(Number(error?.status))) return false;
    return error?.code === 'TRANSPORT_TIMEOUT' || (!Number(error?.status) && /failed to fetch|networkerror|load failed/i.test(error?.message || ''));
}

const bloomscapesReferenceColumns = {
    ph_item_cpb:'itemcode,cpb,cpb_source',
    ph_location_beds:'locationcode,total_beds,reserved_2027_beds'
};
const bloomscapesCapacityReferenceKeys = Object.freeze(['ph_item_cpb','ph_location_beds']);

/** @param {string[]} keys Reference relations. @param {AbortSignal} signal Active read scope. @returns {Promise<object>} Confirmed reference revisions. */
async function readBloomscapesReferenceVersions(keys,signal) {
    const owner = getSupabaseReadIdentityScope();
    const permission = getAppAccessSnapshot()?.dataPermissionVersion;
    if (!permission) return {};
    let response;
    try {
        const request = [...keys].sort().map(key=>'reference:'+key);
        response = await supabaseRpc('get_my_dataset_revisions_v1',{p_dataset_keys:request},
            {navigationBatch:true,timeoutMs:6000,signal});
    } catch (error) {
        if (signal?.aborted || owner!==getSupabaseReadIdentityScope() || [401,403].includes(Number(error?.status))
            || error?.code==='42501') throw error;
        return {};
    }
    signal?.throwIfAborted();
    if (owner!==getSupabaseReadIdentityScope() || permission!==getAppAccessSnapshot()?.dataPermissionVersion
        || response?.permissionVersion && response.permissionVersion!==permission) {
        throw new DOMException('Reference permission scope changed','AbortError');
    }
    return Object.fromEntries(keys.filter(key=>/^[a-f0-9]{32}$/.test(response?.referenceVersions?.[key] || ''))
        .map(key=>[key,response.referenceVersions[key]]));
}

/** @param {object} cached Verified cached revision map. @param {object} versions Current revisions. @param {string} key Exact relation. @returns {boolean} Whether to reuse its rows. */
function matchesBloomscapesReferenceVersion(cached,versions,key) {
    return typeof versions?.[key]==='string' && versions[key]===cached?.[key];
}

async function readBloomscapesReferencePages(client,table,signal) {
    const [identity] = bloomscapesReferenceColumns[table].split(',');
    const rows = [];
    for (let offset=0;offset<20000;offset+=1000) {
        let query = client.from(table).select(bloomscapesReferenceColumns[table]).order(identity);
        if (table === 'ph_location_beds') query = query.eq('active',true).eq('bay','000');
        const page = bloomscapesData(await query.range(offset,offset+999).abortSignal(signal));
        rows.push(...page);
        if (page.length < 1000) return rows;
    }
    throw new Error('Reference snapshot exceeds its read limit.');
}

async function readBloomscapesCapacityReferences(client,prior,signal) {
    const keys = bloomscapesCapacityReferenceKeys;
    const cached = [prior?.cpb,prior?.beds];
    const versions = await readBloomscapesReferenceVersions(keys,signal);
    const reusable = keys.map((key,index)=>Array.isArray(cached[index]) && matchesBloomscapesReferenceVersion(prior?.versions,versions,key));
    if (reusable.every(Boolean)) return {cpb:cached[0],beds:cached[1],versions};
    const replies = await Promise.allSettled(keys.map((table,index)=>reusable[index] ? cached[index]
        : readBloomscapesReferencePages(client,table,signal)));
    const confirmed = Object.keys(versions).length ? await readBloomscapesReferenceVersions(keys,signal) : {};
    const rows = keys.map((key,index)=>replies[index].status==='fulfilled'
        && (!versions[key] || versions[key]===confirmed[key]) ? replies[index].value : null);
    const accepted = Object.fromEntries(keys.filter((key,index)=>rows[index] && confirmed[key]===versions[key] && confirmed[key])
        .map(key=>[key,confirmed[key]]));
    return {cpb:rows[0],beds:rows[1],versions:accepted};
}

/** @param {object|null} prior Previously verified capacity rows. @returns {Promise<object>} Current authorized capacity reference. */
async function readBloomscapesReferenceSnapshot(prior=null) {
    const {client,owner} = await requireBloomscapesSession();
    const signal = AbortSignal.timeout(15000);
    const capacity = await readBloomscapesCapacityReferences(client,prior,signal);
    await requireBloomscapesOwner(owner);
    return capacity;
}
