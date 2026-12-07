let pendingNavigationDisplay = null;

/** @returns {void} Retires any previous display-only navigation. */
function clearPendingNavigationDisplay() {
    pendingNavigationDisplay = null;
}

/**
 * @param {string} viewId Visible view identifier.
 * @param {object} options Configuration for this operation.
 * @returns {boolean} Navigation handler result after displaying cached state.
 */
function openDisplayOnlyNavigation(viewId, options = {}) {
    if (options.boot === true && shouldPreserveMountedBootView()) return false;
    const previous = getCurrentVisibleViewId();
    if (options.boot !== true && currentUser) getAppBootViewState().userHasNavigated = true;
    navTransitionSeq += 1;
    const identity = getNavigationVisibilityIdentity();
    pendingNavigationDisplay = { viewId, sequence: navTransitionSeq, owner: `${identity?.id}:${identity?.username}` };
    persistAppFilterStateNow();
    if (isDrawerOpen()) setMenuOpenState(false);
    if (previous && previous !== viewId) {
        cancelScheduledViewRenderWork(previous);
        cancelChunkRenderWorkForView(previous);
        if (previous !== 'detail') pushViewHistoryEntry(previous, getMainAreaScrollTop(), viewId);
    }
    if (previous === 'managers') cancelManagerModuleReads();
    showOnlyPrimaryView(viewId);
    const host = getViewElementById(viewId);
    syncNavigationDisplayStatus(host, ensureViewRenderState(viewId).initialized ? '' : 'Loading module access…');
    updateFooterNavState(viewId);
    syncGlobalHeaderChrome({ reason: `view-display:${viewId}`, force: true });
    repairAppShellScrollState(`view-display:${viewId}`, { resetGestureState: previous !== viewId });
    if (options.targetScrollTop != null) setMainAreaScrollTop(Math.max(0, Number(options.targetScrollTop) || 0));
    else if (previous !== viewId) queueScrollMainAreaToTop(`view:${viewId}`);
    if (viewId !== 'home') ensureNativeBackGuard();
    return false;
}

function applyNavigationDisplayPromotion(pending) {
    if (!isNavigationDisplayPromotionCurrent(pending)) return;
    const scrollTop = getMainAreaScrollTop();
    const state = ensureViewRenderState(pending.viewId);
    clearPendingNavigationDisplay();
    if (!state.initialized) {
        const token = prepareLatestViewRender(pending.viewId);
        runPrimaryNavigationTargetRender({ nextViewId: pending.viewId, navigationSeq: pending.sequence }, token);
    }
    syncNavigationDisplayStatus(getViewElementById(pending.viewId));
    scheduleViewActivationWork(pending.viewId);
    schedulePostRenderMainAreaScrollRestore(pending.viewId, 'navigation-access-ready', scrollTop);
}

function isNavigationDisplayPromotionCurrent(pending) {
    const identity = getNavigationVisibilityIdentity();
    return pendingNavigationDisplay === pending && identity
        && pending.owner === `${identity.id}:${identity.username}`
        && pending.sequence === navTransitionSeq && getCurrentVisibleViewId() === pending.viewId
        && pending.viewId !== 'detail' && canAccessView(pending.viewId);
}
/** @returns {boolean} Whether the verified view promotion was scheduled. */
function promoteNavigationDisplayAfterAccess() {
    const pending = pendingNavigationDisplay;
    if (!pending || !isNavigationDisplayPromotionCurrent(pending)) return false;
    scheduleUiRender(`navigation-access-ready:${pending.viewId}`, () => applyNavigationDisplayPromotion(pending));
    return true;
}

const stagingProductionView = 'grower-inspections';

function stagingProductionContext() {
    const username = currentUser;
    const owner = getSupabaseReadIdentityScope();
    const farm = getBloomscapesFarm();
    const active = () => Boolean(nativeAuthSessionActive && nativeAuthProfile?.username === username
        && !borrowedHelpPreview() && !bloomscapesFarmNeedsConfirmation() && !window.__agdataSessionBoundary
        && owner === getSupabaseReadIdentityScope() && farm === getBloomscapesFarm());
    async function send(body) {
        if (!active()) throw new Error('The Production session has changed.');
        return await postAppFunctionJson(APP_API_FUNCTION_URL,body,{timeoutMs:10000,label:'Production'});
    }
    return {owner,username,farm,active,client:getSupabaseBrowserClient(),
        inventory:bloomscapesWorkBrowserRows,
        pendingInventory:() => active() ? bloomscapesFarmState.selection : null,send};
}

/** @param {string} view Requested route. @returns {boolean|null} Verified Production grant or an unrelated route. */
function stagingProductionRouteGrant(view) {
    if (view !== stagingProductionView) return null;
    return window.GncStagingOperations?.stagingProductionAllowed(stagingProductionContext()) === true;
}

/** @param {HTMLElement} grid Active Home grid. @returns {void} Refreshes the farm's Production permission. */
function refreshStagingProductionTile(grid) {
    if (!grid.querySelector('#home-tile-'+stagingProductionView)) return;
    window.GncStagingOperations?.checkStagingProductionAccess(stagingProductionContext(),
        () => syncBloomscapesHomeTileVisibility(grid));
}

/** @returns {boolean} Whether the authorized Production route can open. */
function prepareStagingProductionRoute() {
    if (!stagingProductionRouteGrant(stagingProductionView)) return false;
    let root = getViewElementById(stagingProductionView);
    if (!root) {
        root = document.createElement('section');
        root.id = 'view-' + stagingProductionView;
        root.className = 'hidden';
        TRACKED_VIEW_IDS.push(stagingProductionView);
        document.getElementById('view-wrapper').append(root);
        moduleSearchSelectors[stagingProductionView] = '[data-grower-search]';
    }
    return window.GncStagingOperations.mountStagingProduction(root,stagingProductionContext());
}

/** @returns {Promise<boolean>} Mounts the current user's sales impact report. */
async function renderRequestSalesImpact() {
    if (!syncRequestSalesImpactOwnership()) return false;
    const host = document.getElementById('request-sales-impact-content');
    const owner = getRequestSalesImpactOwnerKey();
    if (!host || !owner) return false;
    if (requestSalesImpactMount && requestSalesImpactOwner === owner && requestSalesImpactModule) {
        requestSalesImpactMount.update(createRequestSalesImpactBridge());
        return false;
    }
    if (!requestSalesImpactModulePromise) {
        requestSalesImpactModulePromise = import(new URL('./assets/request-sales-impact.js?v=' + encodeURIComponent(APP_SHELL_BUILD), document.baseURI).href)
            .catch((error) => { requestSalesImpactModulePromise = null; throw error; });
    }
    host.innerHTML = '<div class="request-impact-loading"><strong>Loading Request Sales Impact…</strong></div>';
    try {
        const module = await requestSalesImpactModulePromise;
        if (!isRequestSalesImpactOwner() || owner !== getRequestSalesImpactOwnerKey() || !host.isConnected
            || getCurrentVisibleViewId() !== 'request-sales-impact') return false;
        requestSalesImpactModule = module;
        requestSalesImpactMount?.destroy();
        requestSalesImpactMount = module.mountRequestSalesImpact(host, createRequestSalesImpactBridge());
        requestSalesImpactOwner = owner;
    } catch (error) {
        if (host.isConnected) host.innerHTML = `<div class="request-impact-loading"><strong>Request Sales Impact could not load.</strong><span>${escapeHtml(error?.message || 'Retry from the menu.')}</span></div>`;
    }
    return false;
}
