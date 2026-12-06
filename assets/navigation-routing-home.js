const scheduleGrantProbeId = '00000000-0000-0000-0000-000000000000';
let scheduleGrantState;

const scheduleShellRoutes = Object.freeze([
    ['prod-schedule', 'view_prod_schedule', 'Production Schedule'],
    ['interco-po', 'view_intercompany_po', 'Intercompany PO']
]);

/** @param {string} type Matrix subject type. @param {string} key Matrix subject identity.
 * @returns {string} Fixed access level for the isolated schedule modules. */
function scheduleModuleLevel(type, key) {
    return type === 'USER' && key === 'dylan_collyge' ? 'FULL_EDIT' : 'HIDDEN';
}

/** @param {object} profile Bound native actor. @param {string} username Current account.
 * @param {boolean} preview Whether View As is active. @param {string} flag Module column.
 * @param {boolean} [confirmed] A verified response from the staging module gate.
 * @returns {boolean} Whether the effective identity can enter the staging shell. */
function canOpenStagingSchedule(profile, username, preview, flag, confirmed = false) {
    return isStagingScheduleOwner(profile,username,preview)
        && (profile[flag] ?? (confirmed ? 'Y' : 'N')) === 'Y';
}

/** @param {string} view Primary route. @returns {boolean|null} Explicit schedule route decision. */
function stagingScheduleRouteGrant(view) {
    const route = scheduleShellRoutes.find(([id]) => id === view);
    if (!route) return null;
    const profile = boundStagingScheduleProfile();
    const preview = Boolean(borrowedHelpPreview());
    const confirmed = scheduleGrantState?.views.get(view) === true && scheduleGrantState.owner === getSupabaseReadIdentityScope();
    return canOpenStagingSchedule(profile,currentUser,preview,route[1],confirmed);
}

/** @param {string} view Primary route. @returns {string|undefined} Registered title. */
function stagingScheduleRouteTitle(view) {
    return scheduleShellRoutes.find(([id]) => id === view)?.[2];
}

function isStagingScheduleOwner(profile,username,preview) {
    return !preview && profile?.username === username && profile?.role === 'super-admin'
        && !profile.disabled_at && !profile.must_change_password && scheduleModuleLevel('USER',username) === 'FULL_EDIT';
}

function boundStagingScheduleProfile() {
    return nativeAuthSessionActive && nativeAuthProfile?.id === nativeAuthSessionUserId ? nativeAuthProfile : null;
}

async function confirmScheduleRoute(state,port,view) {
    const warehouseId = Number.parseInt(getBloomscapesFarm(),10);
    try {
        const page = view === 'prod-schedule'
            ? await createProdScheduleApi(port).readSchedule(warehouseId,{schedLineId:scheduleGrantProbeId})
            : await createIntercoPoApi(port).readOrders({po_id:scheduleGrantProbeId});
        if (page.source === 'network' && port.readScope()) state.views.set(view,true);
    } catch (error) {
        if ((error.status === 401 || error.status === 403) && port.readScope()) state.views.set(view,false);
        else if (port.readScope()) state.retryAt = Date.now()+15000;
    }
}

/** @param {Function} paint Drawer refresh that reads the verified grants. @returns {void} Checks each staging gate once per active scope. */
function checkStagingScheduleRouteGrants(paint) {
    const profile = boundStagingScheduleProfile();
    if (!isStagingScheduleOwner(profile,currentUser,Boolean(borrowedHelpPreview()))) return;
    const owner = getSupabaseReadIdentityScope();
    if (scheduleGrantState?.owner !== owner) scheduleGrantState = {owner,views:new Map(),retryAt:0};
    const state = scheduleGrantState;
    if (state.flight || Date.now() < state.retryAt) return;
    const routes = scheduleShellRoutes.filter(([view,flag])=>profile[flag] == null && !state.views.has(view));
    if (!routes.length) return;
    const port = {
        readScope: () => owner === getSupabaseReadIdentityScope() && !borrowedHelpPreview() ? owner : '',
        postAppFunction: (body,options)=>postAppFunctionJson(APP_API_FUNCTION_URL,body,{...options,timeoutMs:10000,label:'Schedule access'})
    };
    state.flight = Promise.all(routes.map(([view])=>confirmScheduleRoute(state,port,view))).finally(()=>{
        state.flight = null;
        if (port.readScope()) paint();
    });
}

/** @returns {void} Registers the isolated empty sections alongside the primary app views. */
function ensureStagingScheduleMounts() {
    const wrapper = document.getElementById('view-wrapper');
    if (!wrapper) return;
    for (const [route,,label] of scheduleShellRoutes) {
        const id = 'view-'+route;
        if (document.getElementById(id)) continue;
        const mount = document.createElement('section');
        mount.id = id;
        mount.className = 'hidden';
        mount.setAttribute('aria-label',label);
        wrapper.append(mount);
    }
}

const BLOOMSCAPES_SHELL_ROUTE_ALIASES = Object.freeze({__proto__:null, office:'moves', 'inventory-office':'moves', qc:'request'});

const BLOOMSCAPES_FIELD_ENTRY_ROLES = Object.freeze({__proto__:null,manager:true,supervisor:true,foreman:true,crew:true});
const BLOOMSCAPES_HOME_MODULES = Object.freeze([
    {view:'drive', label:'Drive Mode', icon:'ph-car', action:"switchView('drive')"},
    {view:'av', label:'AV', icon:'ph-notebook', action:"switchView('av')"},
    {view:'studio', label:'Field Work Studio', icon:'ph-plant', action:'openBloomscapesFieldWorkStudio()'},
    {view:'field-work-consolidation', label:'Consolidate Inventory', icon:'ph-arrows-in-cardinal', action:"switchView('field-work-consolidation')"},
    {view:'production-schedule', label:'Production Schedule', icon:'ph-calendar-check', action:"openBloomscapesAreaManagerView('production-schedule')"},
    {view:'disease-pest', label:'QC', icon:'ph-shield-check', action:"switchView('disease-pest')"},
    {view:'inventory-office', label:'Inventory Office', icon:'ph-buildings', action:'openInventoryOfficeView()'},
    {view:'shipping', label:'Shipping', icon:'ph-truck-trailer', action:"switchView('shipping')"},
    {view:'docks', label:'Docks', icon:'ph-truck', action:"switchView('docks')"},
    {view:'hl-order', label:'PO Management', icon:'ph-package', action:"openBloomscapesDepartmentModule('hl-order','bloomscapes-replenishment')"},
    {view:'sales', label:'Sales & Marketing Studio', icon:'ph-handshake', action:"switchView('sales')"},
    {view:'historical-requests', label:'Historical Requests', icon:'ph-clock-counter-clockwise', action:"switchView('historical-requests')"},
    {view:'smart-moves', label:'Smart Sales & Move Intelligence', icon:'ph-trend-up', action:"switchView('smart-moves')"},
    {view:'borrowed-work', label:'Borrowed Help', icon:'ph-users', action:"switchView('borrowed-work')"},
    {view:'time-cards', label:'Time Cards', icon:'ph-clock', action:"switchView('time-cards')"},
    {view:'managers', label:'Managers', icon:'ph-users-three', action:"switchView('managers')"},
    {view:'messages', label:'Messages', icon:'ph-chat-circle-text', action:'openBloomscapesMessages()'},
    {view:'walkie', label:'Push to Talk', icon:'ph-microphone', action:"openBloomscapesComm('voice')"},
    {view:'request', label:'Que', icon:'ph-list-checks', action:"switchView('request')"},
    {view:'reports', label:'Reports', icon:'ph-chart-bar', action:'openBloomscapesHomeReports()'},
    {view:'grower-inspections', label:'Production', icon:'ph-plant', action:"switchView('grower-inspections')"}
]);

/** @returns {unknown} Opens the active Reports destination. */
function openBloomscapesHomeReports() {
    return getActiveEvalReportsAccess().scope === 'legacy'
        ? openBloomscapesAreaManagerView('eval2') : switchView('reports');
}

/** @returns {void} Mounts the shared selector and reconciles available farms. */
function mountBloomscapesFarmSelector() {
    if (typeof refreshHomeAfterFarmReady === 'function') window.addEventListener('bloomscapes-farm-ready',refreshHomeAfterFarmReady);
    void ensureBloomscapesFarmAccess().then(() => {
        syncBloomscapesFarmSelector();
        return resumeRequestPhotoGalleryDeepLink();
    }).catch(error=>
        globalThis.reportHandledRuntimeIssue?.('farm_access',error?.code || 'FARM_ACCESS_UNAVAILABLE'));
    const mounted = document.getElementById('bloomscapes-farm-selector');
    if (mounted) { mounted.value = getBloomscapesFarm(); return; }
    const header = document.getElementById('global-header-search-row');
    if (!header) return;
    const label = document.createElement('label');
    label.className = 'bloomscapes-farm-selector';
    const select = label.appendChild(document.createElement('select'));
    select.id = 'bloomscapes-farm-selector';
    select.setAttribute('aria-label','Farm');
    const choices = getBloomscapesAllowedFarms().map(farm=>[farm,farm]);
    for (const [farm,title] of choices) {
        const option = select.appendChild(document.createElement('option'));
        option.value = farm;
        option.textContent = title;
    }
    select.value = getBloomscapesFarm();
    select.addEventListener('change',()=>changeBloomscapesFarmSelection(select));
    header.appendChild(label);
    select.disabled = choices.length === 1;
}


/** @param {HTMLSelectElement} select @returns {void} Dispatches the selected permitted farm. */
function changeBloomscapesFarmSelection(select) {
    if (select.disabled) return;
    const next = select.value;
    if (next === getBloomscapesFarm() || getBloomscapesAllowedFarms().length <= 1) return;
    const state = bloomscapesFarmState;
    const selection = selectBloomscapesFarm(next);
    const token = state.selectionToken;
    const current = () => isBloomscapesWarehouseSwitchCurrent(state,token);
    void selection.then(result => {
        if (!result || !current()) return;
        if (getCurrentVisibleViewId() === 'grower-inspections') switchView('home');
        refreshBloomscapesFarmPanel();
    }).catch(error => {
        if (current()) showToast('Farm selection',error.message,true);
    }).finally(() => {
        if (current() && select.isConnected) select.value = getBloomscapesFarm();
    });
}

function refreshHomeAfterFarmReady() {
    if (getCurrentVisibleViewId() === 'home') {
        syncBloomscapesHomeTileVisibility(document.getElementById('home-dashboard-grid'));
    }
}

function refreshBloomscapesFarmPanel() {
    refreshHomeAfterFarmReady();
    const container = document.getElementById('managers-content');
    const panel = container?.querySelector('[data-bloomscapes-workflow]');
    if (!panel || document.getElementById('view-managers')?.classList.contains('hidden')) return;
    panel.dispatchEvent(new Event('bloomscapes-farm-change'));
}

/** @param {string} user @returns {string|undefined} The permitted Sales route. */
function resolveBloomscapesSalesStudioView(user = '') {
    return ['sales', 'sales-office'].find(view => canAccessView(view, user));
}

/** @param {HTMLElement} view @returns {void} Mounts the Docks filter disclosure around existing controls. */
function mountDocksFilterDisclosure(view) {
    const controls = view.querySelector('.freeze-panel #docks-filter-controls');
    if (!controls || controls.parentElement.matches('.docks-filter-disclosure')) return;
    const disclosure = document.createElement('details');
    disclosure.className = 'docks-filter-disclosure';
    const summary = document.createElement('summary');
    summary.textContent = 'Filters';
    controls.before(disclosure);
    disclosure.append(summary, controls);
}

/** @param {object[]} base @param {object} smartMoves @returns {object[]} The Home registry for the current shell. */
function getNavigationHomeModuleRegistry(base, smartMoves) {
    if (nativeAuthSessionActive) return BLOOMSCAPES_HOME_MODULES;
    const retired = new Set(['sales-office', 'office', 'qc', 'production', 'sales-inventory']);
    const modules = base.filter(module => !retired.has(module.view)).map(module =>
        module.view === 'sales' ? { ...module, label:'Sales & Marketing Studio' } : module);
    if (canAccessView('moves')) modules.push({
        view:'inventory-office', label:'Inventory Office', icon:'ph-storefront', action:'openInventoryOfficeView()'
    });
    if (hasFullNavigationVisibility() || isAuthenticatedExecutiveUser('view_smart_moves')) modules.push(smartMoves);
    const role = getNavigationVisibilityIdentity()?.role;
    const dockRole = window.GncUserAccessControl?.normalizeRole?.(String(role || '').toLowerCase() === 'docks' ? 'dock' : role) === 'dock_office';
    if (!dockRole || hasFullNavigationVisibility()) return modules;
    return [...modules, { view: 'docks', label: 'Docks', icon: 'ph-truck', action: "switchView('docks')" }];
}

/** @param {object[]} adapters @param {string} view @param {string[]} surfaces @returns {object} Foreground and background data adapters. */
function partitionSalesOfficeLiveAdapters(adapters = [], view = '', surfaces = []) {
    const source = Array.isArray(adapters) ? adapters : [];
    if (view === 'moves' && nativeAuthSessionActive) {
        return { foreground: source.filter(adapter => adapter?.id !== 'core:salesOffice'), background: [] };
    }
    const hasDialog = (Array.isArray(surfaces) ? surfaces : []).some(surface => String(surface || '').startsWith('dialog:'));
    if (view !== 'sales-office' || hasDialog) return { foreground: source, background: [] };
    const foreground = source.filter(adapter => adapter?.id === 'core:salesOffice');
    if (!foreground.length) return { foreground: source, background: [] };
    return { foreground, background: source.filter(adapter => adapter?.id !== 'core:salesOffice') };
}

/** @returns {void} Mounts the current Queue category control. */
function mountHomeQueueCategoryControl() {
    const toolbar = document.getElementById('request-filter-toolbar');
    if (!toolbar || toolbar.querySelector('[data-module-subview-trigger]')) return;
    const counts = requestTabQueueCountsSnapshotScope === getSupabaseReadIdentityScope()
        ? requestTabQueueCountsSnapshot : null;
    if (counts) syncQueCategoryControl(toolbar, counts);
    else mountQueCategoryControl();
}

/** @returns {void} Schedules visible authorized Queue counts. */
function scheduleHomeQueueCategoryCounts() {
    if (!nativeAuthSessionActive || !canShowBloomscapesHomeTile('request')) return;
    const owner = getSupabaseReadIdentityScope();
    if (requestTabQueueCountsSnapshot && requestTabQueueCountsSnapshotScope === owner) return;
    scheduleUiRender('view-enter:home:que-counts', () => {
        if (getCurrentVisibleViewId() !== 'home' || owner !== getSupabaseReadIdentityScope()
            || !canShowBloomscapesHomeTile('request')) return;
        if (!requestTabQueueCountsSnapshot || requestTabQueueCountsSnapshotScope !== owner) syncRequestTabButtons();
    });
}

/** @returns {unknown} Opens Inventory Office and schedules its scoped directory. */
function openInventoryOfficeView() {
    if (!canAccessView('moves')) return switchView('home');
    activeMovesTab = 'office';
    activeInventoryOfficeApprovalType = normalizeInventoryOfficeApprovalType(activeInventoryOfficeApprovalType);
    movesViewLevel = 0;
    selectedMovesBlock = null;
    selectedMovesLocation = null;
    markViewDirty('moves');
    const result = switchView('moves');
    const sequence = navTransitionSeq;
    afterNavigationPaint('moves', sequence, () => void refreshInventoryOfficeDirectory(sequence));
    return result;
}

async function refreshInventoryOfficeDirectory(sequence) {
    try {
        await ensureAssignableAppUsers();
        if (isCurrentNavigationTransition(sequence, 'moves')) scheduleMovesRender(true);
    } catch (error) {
        if (isCurrentNavigationTransition(sequence, 'moves')) {
            globalThis.reportHandledRuntimeIssue?.('inventory-office-directory', error.code || 'DIRECTORY_READ_FAILED');
        }
    }
}

/** @returns {boolean} Whether native navigation policy applies. */
function usesBloomscapesEffectiveNavigation() {
    return nativeAuthSessionActive;
}

/** @returns {boolean} Whether navigation is rendering the verified lens. */
function isBloomscapesNavigationPreview() {
    return nativeAuthSessionActive && Boolean(borrowedHelpPreview());
}

/** @param {string} viewId @param {object} options @param {number} navigationSeq @returns {object} The scoped navigation context. */
function beginPrimaryViewNavigation(viewId, options, navigationSeq) {
    if (viewId !== 'bunch-note') window.BunchNote?.disposeView();
    if (viewId !== 'request' && !(viewId === 'detail' && window.BunchQueueShell?.isDetailOpen())) window.BunchQueueShell?.destroy();
    if (String(viewId || '').trim() !== 'managers') cancelManagerSeasonPriorityRead();
    const viewSwitchStartedAt = beginInternalPerfMeasure();
    persistAppFilterStateNow();
    if (driveQuickFiltersModalOpen) closeDriveQuickFiltersModal();
    if (String(viewId || '').trim() !== 'tasks') closeTaskDropdowns(false);
    if (isDrawerOpen()) setMenuOpenState(false);
    beginDirectNavigationActivity();
    const switchOptions = (options && typeof options === 'object') ? options : {};
    const fromHistory = !!switchOptions.fromHistory;
    const requestedViewId = String(viewId || 'home').trim();
    if (typeof syncRequestSalesImpactOwnership === 'function') syncRequestSalesImpactOwnership();
    if (requestedViewId === 'request-sales-impact') ensureRequestSalesImpactViewElement();
    if (requestedViewId === 'request' && switchOptions.managerSalesReps !== true && requestSalesRepsManagerMode) {
        requestSalesRepsManagerMode = false;
        if (activeReqTab === 'reps') activeReqTab = 'pending';
        markViewDirty('request');
    }
    const nextViewId = canAccessView(requestedViewId) ? requestedViewId : 'home';
    const currentViewId = getCurrentVisibleViewId();
    return { navigationSeq, viewSwitchStartedAt, switchOptions, fromHistory, requestedViewId, nextViewId, currentViewId };
}


/** @param {string} view @param {string} user @returns {boolean} Whether the effective account can open the communications route. */
function canOpenCommunicationView(view, user) {
    if (!nativeAuthSessionActive || (user && user !== currentUser)) return false;
    const preview = borrowedHelpPreview();
    if (preview) return previewShowsAreaView(preview,view === 'messages' ? 'messages' : 'walkie');
    const key = view === 'messages' ? 'view_messages' : 'view_walkie';
    const grant=getAppAccessSnapshot()?.permissionMap?.[key];
    return grant ? grant.allowed===true : hasExplicitViewPermission(view,user);
}
