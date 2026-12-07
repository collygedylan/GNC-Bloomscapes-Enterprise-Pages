function canWakeRequestQueueLiveData() {
    if (typeof isParkHillOrderPuller === 'function' && isParkHillOrderPuller()) return false;
    try {
        if (!currentUser || navigator.onLine === false || document.hidden) return false;
        const access = getRoleAccessState();
        const allowedViews = access && access.allowedViews && typeof access.allowedViews.has === 'function'
            ? access.allowedViews
            : new Set(access && access.allowedViews || []);
        return !!(canAccessView('request') || allowedViews.has('reports') || canUseRequestRepScopedAccess());
    } catch {
        return false;
    }
}

async function runRequestViewLiveSync(options = {}) {
    const navigationSeq = navTransitionSeq;
    if (typeof canUseProductionLiveSync === 'function' && canUseProductionLiveSync()) return getProductionLiveSyncCoordinator().check('request-check');
    const safeOptions = options && typeof options === 'object' ? options : {};
    if (isRequestViewReadTerminalForCurrentIdentity() && safeOptions.manualRetry !== true) return false;
    if (safeOptions.manualRetry === true) {
        clearSupabaseReadTerminalDenialsForIdentity();
        requestViewTerminalReadIdentityScope = '';
        clearRequestViewReadFailure();
    }
    if (requestViewLiveSyncInFlight) return false;
    if (!shouldRunRequestViewLiveSync(safeOptions)) {
        if (!safeOptions.once) clearRequestViewLiveSync();
        return false;
    }
    const readCooldown = requestViewReadCooldownRemaining();
    if (readCooldown > 0) {
        if (!safeOptions.once) syncRequestViewLiveSync(Math.max(readCooldown, getRequestViewLiveSyncInterval(safeOptions)), safeOptions);
        return false;
    }
    const pauseDelay = requestViewLiveSyncPausedUntil - Date.now();
    if (pauseDelay > 0) {
        if (!safeOptions.once) syncRequestViewLiveSync(pauseDelay + 120, safeOptions);
        return false;
    }
    if (!safeOptions.allowWhileInteractive && shouldDeferInteractiveBackgroundWork()) {
        if (!safeOptions.once) syncRequestViewLiveSync(INTERACTION_REFRESH_DEFER_MS, safeOptions);
        return false;
    }
    const minInterval = Math.max(0, Number(safeOptions.minIntervalMs) || 0);
    const now = Date.now();
    if (!safeOptions.force && minInterval && lastRequestViewSignatureSyncAt && (now - lastRequestViewSignatureSyncAt) < minInterval) return false;
    lastRequestViewSignatureSyncAt = now;
    requestViewLiveSyncInFlight = true;
    try {
        return await refreshBloomscapesPendingRequestState(safeOptions,navigationSeq);
    } catch (error) {
        recordRequestViewReadFailure(error);
        return false;
    } finally {
        requestViewLiveSyncInFlight = false;
        if (!safeOptions.once && !isRequestViewReadTerminalForCurrentIdentity() && shouldRunRequestViewLiveSync(safeOptions)) syncRequestViewLiveSync(getRequestViewLiveSyncInterval(safeOptions), safeOptions);
    }
}

async function refreshBloomscapesPendingRequestState(safeOptions,navigationSeq) {

    const signatureRows = await fetchActiveRequestLiveRows(REQUEST_LIVE_SIGNATURE_SELECT_FIELDS);
    if (!safeOptions.allowWhileInteractive && shouldDeferInteractiveBackgroundWork()) {
        if (!safeOptions.once) syncRequestViewLiveSync(INTERACTION_REFRESH_DEFER_MS, safeOptions);
        return false;
    }
    const nextSignature = buildRequestLiveSyncSignature(signatureRows);
    if (nextSignature === requestViewLiveSyncSignature) return refreshBloomscapesUnchangedPendingQueue(navigationSeq);
    const formattedSignatureRows = formatFetchedRows(signatureRows || [], ACTIVE_REQUEST_TABLE);
    applyRequestStatusHintsToLocalRows(formattedSignatureRows.filter((row) => hasRequestCompletionState(row) || !!row.REQ_ARCHIVED), {
        reason: 'request-signature-status-hint',
        skipRefresh: !isCurrentNavigationTransition(navigationSeq, 'request')
    });
    const rows = await fetchActiveRequestLiveRows('*', { force_fresh: true, cache: 'no-store' });
    if (!safeOptions.allowWhileInteractive && shouldDeferInteractiveBackgroundWork()) {
        if (!safeOptions.once) syncRequestViewLiveSync(INTERACTION_REFRESH_DEFER_MS, safeOptions);
        return false;
    }
    const formattedRows = buildDatasetPayload('requests', rows).requestsData;
    requestViewRetryAttempts = 0;
    clearRequestViewReadFailure();
    if (requestViewForceRefreshRetryTimer) clearTimeout(requestViewForceRefreshRetryTimer);
    requestViewForceRefreshRetryTimer = null;
    processAndLoadData({ requestsData: formattedRows });
    await refreshActiveRequestQueueSideData('request-live-sync', {
        allowWhileInteractive: true,
        minIntervalMs: REQUEST_QUEUE_SIDE_REFRESH_MIN_INTERVAL_MS
    });
    const state = getDatasetState('requests');
    state.initialLoaded = true;
    state.fullLoaded = true;
    state.lastLoadedAt = new Date().toISOString();
    requestViewLiveSyncSignature = buildRequestLiveSyncSignature(formattedRows);
    updateFooterRequestBadge();
    refreshLocalRequestViewState('request-live-sync', {
        renderVisible: isCurrentNavigationTransition(navigationSeq, 'request'),
        forceRender: true,
        forceReportsRender: isCurrentNavigationTransition(navigationSeq, 'reports'),
        preferImmediate: true,
        typingDelay: REQUEST_REALTIME_UI_DELAY_MS
    });
    touchSyncTimestamp();
    return true;
}

async function refreshBloomscapesUnchangedPendingQueue(navigationSeq) {
    requestViewRetryAttempts = 0;
    clearRequestViewReadFailure();
    const sideDataChanged = await refreshActiveRequestQueueSideData('request-live-sync-unchanged', {
        allowWhileInteractive: true,
        minIntervalMs: REQUEST_QUEUE_SIDE_REFRESH_MIN_INTERVAL_MS
    });
    updateFooterRequestBadge();
    if (sideDataChanged) {
        refreshLocalRequestViewState('request-live-sync-side-data', {
            renderVisible: isCurrentNavigationTransition(navigationSeq, 'request'),
            forceRender: true,
            preferImmediate: true,
            typingDelay: REQUEST_REALTIME_UI_DELAY_MS
        });
    }
    return true;
}

async function fetchRequestCustomerMapRows() {
    if (!hasAuthenticatedOperationalReadIdentity()) {
        throw Object.assign(new Error('Customer mappings need an authenticated session.'), {code:'DATASET_AUTH_REQUIRED'});
    }
    const identity = getSupabaseReadIdentityScope();
    const key = JSON.stringify([identity, getDatasetLoadSignature('customerRepMap')]);
    const inflight = fetchRequestCustomerMapRows.inflight || (fetchRequestCustomerMapRows.inflight = new Map());
    if (inflight.has(key)) return inflight.get(key);
    const pending = supabaseRpc('gnc_request_customer_directory', {}, {timeoutMs:20000}).then(result => {
        if (identity !== getSupabaseReadIdentityScope()) throw new Error('Request customer account changed.');
        const rows = result?.rows;
        if (!result?.complete || !Array.isArray(rows) || result.total !== rows.length
            || !rows.every(isActiveRequestCustomerMapping) || new Set(rows.map(row => row.unique_id)).size !== rows.length) {
            throw new Error('Customer mapping snapshot is incomplete.');
        }
        for (const row of rows) row.salesrep_canonical_key = String(row.salesrepid).trim().toLowerCase();
        Object.defineProperty(rows, 'mappingRevision', {value:result.revision});
        return rows;
    }).finally(() => { if (inflight.get(key) === pending) inflight.delete(key); });
    inflight.set(key, pending);
    return pending;
}

function hasVerifiedRequestRepCanonicalDirectory(entry, owner = getRequestModalLookupOwnerSignature()) {
    if (!entry || entry.owner !== owner || entry.universal === true || !Array.isArray(entry.rows)) return false;
    const canonicalKey = String(entry.salesrepCanonicalKey || entry.rows[0]?.salesrep_canonical_key || '').trim().toLowerCase();
    if (!canonicalKey) return false;
    return entry.rows.filter(row => !isRequestNaCustomerValue(getCustomerRepMapCustomerValue(row))).every(row => {
        const rowKey = String(firstNonEmptyValue(row.SALESREP_CANONICAL_KEY, row.salesrep_canonical_key, '')).trim().toLowerCase();
        return rowKey === canonicalKey;
    });
}

const requestRepSnapshotLimit = 8;
const requestRepSnapshotTtl = 24 * 60 * 60 * 1000;
const requestRepRefreshTtl = 5 * 60 * 1000;

function requestRepDirectoryStorageKey(owner) {
    return 'gnc.request-rep-directory.v1:'+owner;
}

function readStoredRequestRepDirectories(owner) {
    if (!owner) return [];
    try {
        const saved = JSON.parse(globalThis.localStorage?.getItem(requestRepDirectoryStorageKey(owner)) || 'null');
        return saved?.owner === owner && Array.isArray(saved.entries) ? saved.entries : [];
    } catch {
        return [];
    }
}

/** @param {string} owner Revoked identity or previous read scope. @returns {void} */
function clearStoredRequestRepDirectory(owner) {
    if (!owner) return;
    try {
        globalThis.localStorage?.removeItem(requestRepDirectoryStorageKey(owner));
    } catch {
        globalThis.reportHandledRuntimeIssue?.('request_rep_cache_clear','STORAGE_UNAVAILABLE');
    }
}

function validStoredRequestDirectory(snapshot,id,now) {
    const {rep,entry,savedAt} = snapshot || {};
    if (rep !== id || !Array.isArray(entry?.rows) || !entry.rows.length || !Number.isSafeInteger(savedAt)
        || savedAt > now || now-savedAt > requestRepSnapshotTtl) return false;
    if (entry.universal === true) return id === JD_EXECUTIVE_SALESREP_ID;
    if (id === JD_EXECUTIVE_SALESREP_ID || !entry.salesrepCanonicalKey) return false;
    return entry.rows.every(row => isActiveRequestCustomerMapping(row) &&
        String(row.SALESREP_CANONICAL_KEY || row.salesrep_canonical_key || '').toLowerCase() === entry.salesrepCanonicalKey.toLowerCase());
}

/** @param {string} id Exact selected sales-rep ID. @param {string} owner Current authorized read scope.
 * @returns {object|null} In-memory directory or a stale saved snapshot. */
function restoreRequestRepDirectory(id,owner) {
    const current = requestMappingRpcCache.get(id);
    if (current?.owner === owner) return current;
    if (!id || !owner || !currentUser) return null;
    const now = Date.now();
    const snapshot = readStoredRequestRepDirectories(owner).find(entry=>validStoredRequestDirectory(entry,id,now));
    if (!snapshot) return null;
    const restored = {...snapshot.entry,owner,stale:true};
    requestMappingRpcCache.set(id,restored);
    return restored;
}

function storeRequestRepDirectory(id,entry) {
    const {owner} = entry;
    if (!id || !owner || entry.stale || !entry.rows.length) return;
    const entries = readStoredRequestRepDirectories(owner).filter(snapshot=>snapshot?.rep!==id);
    const saved = {owner,entries:[{rep:id,savedAt:Date.now(),entry},...entries].slice(0,requestRepSnapshotLimit)};
    try {
        const encoded = JSON.stringify(saved);
        if (encoded.length <= 1_500_000) globalThis.localStorage?.setItem(requestRepDirectoryStorageKey(owner),encoded);
    } catch {
        globalThis.reportHandledRuntimeIssue?.('request_rep_cache_write','STORAGE_UNAVAILABLE');
    }
}

/** @param {object} [entry] Cached directory entry. @returns {boolean} Whether a server refresh can be deferred. */
function isRequestRepDirectoryFresh(entry) {
    return Boolean(entry && entry.stale!==true && (!entry.fetchedAt || Date.now()-entry.fetchedAt<requestRepRefreshTtl));
}

function readLocalRequestRepRows(salesrepId,canonicalName) {
    return salesrepId && salesrepId !== JD_EXECUTIVE_SALESREP_ID
        ? (Array.isArray(customerRepMapRows) ? customerRepMapRows : []).filter(row => {
            const rowId = String(firstNonEmptyValue(row.SALESREPID, row.salesrepid, '') || '').trim();
            return isActiveRequestCustomerMapping(row)
                && matchSalesRepIdentity(getCustomerRepMapRepValue(row), canonicalName, rowId, salesrepId);
        }) : [];
}

function fallbackRequestRepRows(salesrepId,canonicalName,localRows,cachedRows) {
    if (salesrepId === JD_EXECUTIVE_SALESREP_ID) return [];
    return (localRows.length ? localRows : cachedRows).filter(row => {
        const rowId = String(firstNonEmptyValue(row.SALESREPID, row.salesrepid, '') || '').trim();
        const customerName = getCustomerRepMapCustomerValue(row);
        const consigneeName = getCustomerRepMapConsigneeValue(row);
        return !!salesrepId && isActiveRequestCustomerMapping(row)
            && !(isRequestNaCustomerValue(consigneeName) && !isRequestNaCustomerValue(customerName))
            && matchSalesRepIdentity(getCustomerRepMapRepValue(row), canonicalName, rowId, salesrepId);
    });
}

async function fetchVerifiedRequestRepRows(requestedRepName,salesrepId,executiveDirectory) {
    const remote = await fetchRequestUniversalCustomerOptions(requestedRepName, salesrepId);
    const resolvedId = String(remote.salesrepId || salesrepId || '').trim();
    if (remote.universal !== executiveDirectory) throw new Error('The customer directory scope did not match the selected rep.');
    const selectedCanonicalKey = String(remote.salesrepCanonicalKey || '').trim();
    if (!executiveDirectory && !selectedCanonicalKey) throw new Error('The customer directory did not identify the selected rep profile.');
    const remoteRows = remote.rows.filter(row => {
        if (!isActiveRequestCustomerMapping(row)) return false;
        const customerName = getCustomerRepMapCustomerValue(row);
        const consigneeName = getCustomerRepMapConsigneeValue(row);
        if (isRequestNaCustomerValue(consigneeName) && !isRequestNaCustomerValue(customerName)) return false;
        if (executiveDirectory) return true;
        const rowId = String(firstNonEmptyValue(row.SALESREPID, row.salesrepid, '') || '').trim();
        const rowCanonicalKey = String(firstNonEmptyValue(row.SALESREP_CANONICAL_KEY, row.salesrep_canonical_key, '') || '').trim();
        const sameCanonicalProfile = !!rowCanonicalKey && rowCanonicalKey.toLowerCase() === selectedCanonicalKey.toLowerCase();
        return !!resolvedId && !!rowId && sameCanonicalProfile;
    }).map(row => buildRequestModalCustomerSearchOption(
        getCustomerRepMapCustomerValue(row), getCustomerRepMapConsigneeValue(row), row
    )).filter(Boolean);
    const rows = executiveDirectory
        ? mergeRequestModalCustomerOptions(buildSalesRepCustomerDirectory(requestedRepName, resolvedId), remoteRows)
            .filter(option => !(isRequestNaCustomerValue(option.consigneeName) && !isRequestNaCustomerValue(option.customerName)))
        : mergeRequestModalCustomerOptions(remoteRows);
    if (!resolvedId || (!executiveDirectory && !rows.length)) throw new Error('No customer and consignee pairs are mapped to the selected sales rep.');
    return {rows,salesrepId:resolvedId,salesrepCanonicalKey:selectedCanonicalKey,verified:true};
}

function bindResolvedRequestRep(repName,salesrepId,rows,signature) {
    const mappingPairKey = row => JSON.stringify([
            String(firstNonEmptyValue(row.SALESREPID, row.salesrepid, row.request_selected_salesrep_id, '') || '').trim().toUpperCase(),
            String(firstNonEmptyValue(row.CUSTOMERIDENTITYID, row.customeridentityid, '') || '').trim().toUpperCase(),
            String(firstNonEmptyValue(row.CONSIGNEEID, row.consigneeid, row.consigneeidentityid, '') || '').trim().toUpperCase()
    ]);
    const mergedRows = new Map((Array.isArray(customerRepMapRows) ? customerRepMapRows : []).map(row => [mappingPairKey(row), row]));
    (getRequestMappedRepDirectory().rowsBySalesrepId.get(salesrepId) || []).forEach(row => mergedRows.set(mappingPairKey(row), row));
    rows.forEach(row => mergedRows.set(mappingPairKey(row), row));
    customerRepMapRows = Array.from(mergedRows.values());
    Object.defineProperty(customerRepMapRows, 'mappingRevision', { value: signature });
    requestMappedRepSource = null;
    if (normalizeRepMatchToken(normalizeRepDisplayOrder(tempSelectedReqRep))
        === normalizeRepMatchToken(normalizeRepDisplayOrder(repName))) tempSelectedReqSalesrepId = salesrepId;
}

async function prepareRequestRepDirectory(context) {
    const {requestedRepName,canonicalName,executiveDirectory,cached} = context;
    const id = context.salesrepId;
    const localRows = readLocalRequestRepRows(id,canonicalName);
    try {
        return await fetchVerifiedRequestRepRows(requestedRepName,id,executiveDirectory);
    } catch (error) {
        if (isRequestModalCustomerAuthorizationFailure(error)) throw error;
        const rows = cached?.stale ? cached.rows : fallbackRequestRepRows(id,canonicalName,localRows,cached?.rows || []);
        if (!rows.length) throw error;
        return {rows,salesrepId:id,salesrepCanonicalKey:cached?.salesrepCanonicalKey || '',verified:false};
    }
}

function publishRequestRepDirectory(context,result) {
    const {repName,signature,owner,executiveDirectory} = context;
    const {rows,salesrepId,salesrepCanonicalKey,verified} = result;
    if (!rows.every(isActiveRequestCustomerMapping)) throw new Error('Customer mapping response did not match the selected rep.');
    const identities = rows.map(row=>JSON.stringify([
        salesrepId || row.salesrepid,row.customeridentityid,firstNonEmptyValue(row.consigneeidentityid,row.consigneeid,'')
    ]));
    if (new Set(identities).size!==rows.length) throw new Error('Customer mapping identities are ambiguous.');
    if (!context.salesrepId && salesrepId && !executiveDirectory) bindResolvedRequestRep(repName,salesrepId,rows,signature);
    const entry = {rows,revision:signature,signature,owner,salesrepCanonicalKey,
        universal:executiveDirectory,stale:!verified,fetchedAt:Date.now()};
    requestMappingRpcCache.set(salesrepId,entry);
    requestModalCustomerOptionRowsCache.delete(salesrepId);
    requestModalCustomerGroupCacheKey = '';
    requestExistingFolderGroupsCacheKey = '';
    getRequestModalCustomerOptionsForRep(repName);
    buildExistingRequestFolderCustomerGroups(repName);
    storeRequestRepDirectory(salesrepId,entry);
    return entry;
}

async function refreshRequestRepDirectory(context,isCurrent) {
    try {
        const result = await prepareRequestRepDirectory(context);
        if (!isCurrent() || context.epoch!==requestMappingSecurityEpoch || context.owner!==getRequestModalLookupOwnerSignature()) return null;
        if (context.signature!==getRequestModalCustomerMappingCacheSignature()) throw new Error('Customer mappings changed during loading. Refresh to retry.');
        return publishRequestRepDirectory(context,result);
    } catch (error) {
        if (context.owner===getRequestModalLookupOwnerSignature() && isRequestModalCustomerAuthorizationFailure(error)) {
            clearRequestModalCustomerMappingOwnerState();
        }
        throw error;
    }
}

/** @param {string} [repName] Selected rep. @param {boolean} [force] Refresh even when warm.
 * @param {Function} [isCurrent] Current wizard generation. @returns {Promise<object|null>} Authorized rep directory. */
function loadRequestModalCustomerOptionsForRep(repName = '', force = false, isCurrent = () => true) {
    const owner = syncRequestModalCustomerMappingOwner();
    const signature = getRequestModalCustomerMappingCacheSignature();
    const salesrepId = getRequestSelectedSalesrepId(repName);
    const requestedRepName = String(repName || '').trim();
    if (!salesrepId && !requestedRepName) return Promise.resolve({rows:[],revision:customerRepMapRows.mappingRevision || '0',signature,owner,stale:true});
    const cached = restoreRequestRepDirectory(salesrepId,owner);
    const executiveDirectory = salesrepId===JD_EXECUTIVE_SALESREP_ID && isUniversalRequestDirectoryRep(requestedRepName);
    if (!force && isRequestRepDirectoryFresh(cached)
        && (executiveDirectory ? cached.universal===true : hasVerifiedRequestRepCanonicalDirectory(cached,owner))) return Promise.resolve(cached);
    const loads = loadRequestModalCustomerOptionsForRep.inflight ||= new Map();
    const key = JSON.stringify([salesrepId || normalizeRepMatchToken(normalizeRepDisplayOrder(requestedRepName)),signature]);
    if (loads.has(key)) return loads.get(key);
    const context = {repName,requestedRepName,canonicalName:resolveCanonicalRequestRepName(requestedRepName) || requestedRepName,
        salesrepId,owner,signature,epoch:requestMappingSecurityEpoch,executiveDirectory,cached};
    const pending = refreshRequestRepDirectory(context,isCurrent).finally(()=>{
        if (loads.get(key)===pending) loads.delete(key);
    });
    loads.set(key,pending);
    return pending;
}

/** @param {string} rep Selected rep. @param {string} actor Original account name. @param {number} modalGeneration Active modal generation.
 * @param {object} attempt Directory read generation. @param {Function} pending Returns the owned pending load. @returns {Promise<object|null>} Current verified directory. */
async function loadCurrentRequestRepDirectory(rep,actor,modalGeneration,attempt,pending) {
    const sameModal = () => modalGeneration===requestModalAsyncGeneration && rep===tempSelectedReqRep;
    const current = () => sameModal() && attempt.generation===requestMappingReadGeneration;
    const owner = getRequestModalLookupOwnerSignature();
    const epoch = requestMappingSecurityEpoch;
    const entry = await loadRequestModalCustomerOptionsForRep(rep,false,current);
    if (entry || !sameModal() || !actor || actor!==normalizePushUsername(currentUser || nativeAuthProfile?.username || '')) return entry;
    if (owner===getRequestModalLookupOwnerSignature() && epoch===requestMappingSecurityEpoch) return null;
    // Rebind once after a same-account permission refresh.
    syncRequestModalCustomerMappingOwner();
    attempt.generation = requestMappingReadGeneration;
    requestModalCustomerOptionsLoading = true;
    requestModalCustomerOptionsLoadPromise = pending();
    return loadRequestModalCustomerOptionsForRep(rep,false,current);
}
