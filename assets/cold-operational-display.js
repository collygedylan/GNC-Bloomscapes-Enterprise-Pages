const coldOperationalDisplayReads = new Map();
const coldOperationalDisplayKeys = new Set(['master', 'requests', 'suspendTag', 'soc']);
let coldLargeSourceHydration;

/** @returns {boolean} Whether native Bloomscapes farm state owns the complete master. */
function nativeFarmOwnsMasterReads() {
    return typeof nativeAuthSessionActive !== 'undefined' && nativeAuthSessionActive
        && typeof bloomscapesFarmState !== 'undefined'
        && !document.documentElement.hasAttribute('data-agmetric-shadow');
}

/** @param {string} key Dataset key. @returns {boolean} Whether the native farm snapshot publishes the complete dataset. */
function nativeFarmOwnsCompleteDataset(key) {
    return ['master','avOpen','reserves','warehouseAssignedItems'].includes(key) && nativeFarmOwnsMasterReads();
}

/** @param {string} key Dataset published by the farm. @param {object} options Refresh and visit options.
 * @returns {Promise<boolean>} Whether the active farm published the canonical dataset. */
async function ensureNativeFarmDataset(key,options) {
    const farm = getBloomscapesFarm();
    const state = bloomscapesFarmState;
    if (!state.confirmed || options.docksVisit?.aborted) return false;
    if (state.busy) await state.selection;
    else if (state.readyFarm !== farm || !getBloomscapesWarmFarm(farm)
        || !getDatasetState(key).fullLoaded) await selectBloomscapesFarm(farm);
    else if (options.force) await refreshBloomscapesWarmFarm(farm,null);
    return !options.docksVisit?.aborted && state === bloomscapesFarmState && farm === state.readyFarm
        && farm === getBloomscapesFarm() && getDatasetState(key).fullLoaded;
}

/** @param {string} viewId Active authorized view. @param {object|null} docksVisit Optional Docks read lifetime. @returns {void} Starts scoped cold reads. */
function ensureColdOperationalHydration(viewId = '', docksVisit = null) {
    if (!canUseProductionLiveSync() || !['home', 'drive', 'av', 'docks', 'request', 'managers', 'detail'].includes(viewId)) return;
    const sideDatasets = ['requests','suspendTag','warehouseAssignedItems'];
    for (const key of sideDatasets) {
        if (!nativeFarmOwnsCompleteDataset(key)) void hydrateColdSource(key,docksVisit);
    }
    if (!nativeFarmOwnsStartupReads(viewId)) stageColdLargeSources(viewId, docksVisit);
}

/** @param {string} viewId Active view. @returns {boolean} Whether the native farm loader owns master startup. */
function nativeFarmOwnsStartupReads(viewId) {
    if (typeof nativeAuthSessionActive === 'undefined' || !nativeAuthSessionActive) return false;
    if (viewId === 'home' || viewId === 'managers') return !bloomscapesFarmState.confirmed || bloomscapesFarmState.busy;
    return (viewId === 'drive' || viewId === 'av') && bloomscapesFarmState.busy;
}

/** @param {string} view Active view. @returns {boolean} Whether the active surface requires SOC rows. */
function isBloomscapesSocForeground(view) {
    return view === 'docks' || view === 'request' && typeof activeReqTab !== 'undefined' && activeReqTab === 'suspend-tag';
}

function stageColdLargeSources(viewId, docksVisit) {
    const owner = getSupabaseReadIdentityScope();
    if (!owner || (coldLargeSourceHydration?.owner === owner && !coldLargeSourceHydration.docksVisit?.aborted)) return;
    const flight = {owner, docksVisit};
    coldLargeSourceHydration = flight;
    const foregroundSoc = isBloomscapesSocForeground(viewId);
    const scopedIdle = typeof nativeAuthSessionActive !== 'undefined' && nativeAuthSessionActive && !foregroundSoc;
    const keys = foregroundSoc ? ['soc', 'master'] : scopedIdle ? ['master'] : ['master','soc'];
    if (nativeFarmOwnsMasterReads()) keys.splice(keys.indexOf('master'),1);
    void readColdLargeSources(flight, keys).then(() => {
        if (scopedIdle) scheduleIdleSocHydration(owner);
    }).finally(() => {
        if (coldLargeSourceHydration === flight) coldLargeSourceHydration = undefined;
    });
}

function scheduleIdleSocHydration(owner) {
    const current = () => owner === getSupabaseReadIdentityScope() && !bloomscapesFarmState.busy;
    if (current()) scheduleBloomscapesIdleTask('offscreen-soc',()=>hydrateColdSource('soc'),current,4500);
}

async function readColdLargeSources(flight, keys) {
    for (const key of keys) {
        if (flight !== coldLargeSourceHydration || flight.docksVisit?.aborted
            || flight.owner !== getSupabaseReadIdentityScope()) return;
        await hydrateColdSource(key, flight.docksVisit);
    }
}

/** @param {string} key Dataset key. @param {object|null} docksVisit Optional Docks read lifetime. @returns {Promise<boolean>} Complete hydration for the active owner. */
async function hydrateColdSource(key = '', docksVisit = null) {
    const owner = resetPendingRowPatchesForOwner();
    if (!key || docksVisit?.aborted || !canUseProductionLiveSync()) return false;
    const state = getDatasetState(key);
    if (state.fullLoaded && state.rowCompleteness === 'complete'
        && (state.expectedRowCount === 0 || getDatasetRenderRowCount(key) > 0)) return true;
    const current = coldSourceHydrations.get(key);
    if (current && (!current.docksVisit || current.docksVisit === docksVisit)) return current;
    const promise = ensureDatasetLoaded(key, 'full', { bypassLiveSyncCoordinator: true,
        force: getDatasetRenderRowCount(key) === 0, preserveRequestedMode: true, retryOnCancellation: true,
        retainOnGenerationChange: true, ...(docksVisit ? { docksVisit, signal: docksVisit } : {}) })
        .then(loaded => {
            if (docksVisit?.aborted || owner !== getSupabaseReadIdentityScope()) return false;
            if (loaded) {
                replayHydratedRowPatches();
                rebuildMasterInventoryIndexes();
                invalidateResolvedViewStateCaches({ preserveAvPreparation: true });
                TRACKED_VIEW_IDS.forEach(markViewDirty);
                if (key === 'requests' || key === 'suspendTag') paintFooterRequestBadgeOnly();
                scheduleProductionLiveSyncRender(true);
            }
            return loaded;
        }).catch(() => false).finally(() => {
            if (coldSourceHydrations.get(key) === promise) coldSourceHydrations.delete(key);
        });
    Object.defineProperty(promise, 'ownerIdentity', { value: owner, configurable: true });
    Object.defineProperty(promise, 'docksVisit', { value: docksVisit });
    coldSourceHydrations.set(key, promise);
    return promise;
}

function isColdOperationalDisplayCurrent(key, context) {
    return context.readIdentity === getSupabaseReadIdentityScope()
        && context.dataPermissionVersion === String(appAccessSnapshotState.snapshot?.dataPermissionVersion || '')
        && !document.hidden && !hasConfirmedCurrentAccountRevocation()
        && !getDatasetState(key).fullLoaded && getDatasetRenderRowCount(key) === 0;
}

async function readColdOperationalDisplay(adapter, key, context) {
    const read = candidate => readProductionDisplaySnapshot(candidate, { contractVersion: 1, scope: context.scope,
        adapterId: candidate.id, cacheKey: candidate.cacheKey, dataPermissionVersion: context.dataPermissionVersion });
    const saved = await read(adapter);
    if (saved || key !== 'master' || !isColdOperationalDisplayCurrent(key, context)) return saved;
    const alternate = createProductionCoreLiveAdapter(key, adapter.projection === 'full' ? 'browse' : 'full');
    return read(alternate);
}

function applyColdOperationalDisplay(key, saved, context) {
    if (!saved?.payload || saved.rowCompleteness !== 'complete' || !saved.rowCount
        || !isColdOperationalDisplayCurrent(key, context) || hasProductionLiveSyncDraft()) return false;
    processAndLoadData({ ...saved.payload, _fromCache: true, _verifiedLiveSync: true });
    if (key === 'master') {
        productionDisplayMasterReceipt = { rows: fullInventory, readScope: context.readIdentity,
            permission: context.dataPermissionVersion };
    }
    if (key === 'requests' || key === 'suspendTag') paintFooterRequestBadgeOnly();
    scheduleProductionLiveSyncRender(true, { cachedPreview: true });
    return true;
}

function warmColdOperationalDisplayAdapter(adapter, context) {
    const key = adapter.id.startsWith('core:') ? adapter.id.slice(5) : '';
    if (!coldOperationalDisplayKeys.has(key) || !isColdOperationalDisplayCurrent(key, context)) return false;
    const owner = JSON.stringify([context.readIdentity, context.dataPermissionVersion]);
    const previous = coldOperationalDisplayReads.get(key);
    if (previous?.owner === owner) return previous.promise;
    const task = { owner, promise: readColdOperationalDisplay(adapter, key, context)
        .then(saved => applyColdOperationalDisplay(key, saved, context))
        .catch(error => { window.GncRuntimeWatchdog?.capture?.(error, 'operational-display-cache'); return false; })
        .finally(() => { if (coldOperationalDisplayReads.get(key) === task) coldOperationalDisplayReads.delete(key); }) };
    coldOperationalDisplayReads.set(key, task);
    return task.promise;
}

/** @returns {false|Promise<boolean[]>} Results of same-account cached display warmup. */
function warmColdOperationalDisplay() {
    if (!canUseProductionLiveSync()) return false;
    const context = getProductionLiveSyncContext();
    if (!context.visible || !context.authenticated || context.accessDenied || !context.dataPermissionVersion) return false;
    return Promise.all(context.adapters.concat(context.backgroundAdapters)
        .map(adapter => warmColdOperationalDisplayAdapter(adapter, context)));
}
