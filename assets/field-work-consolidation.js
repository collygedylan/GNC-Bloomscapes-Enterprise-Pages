const consolidationWorkspaces = new WeakMap();
let consolidationOpenedFromStudio = false;

/** @param {string} view @param {string} phase @returns {boolean} Whether the requested route was denied. */
function denyFieldWorkConsolidationRoute(view,phase) {
    if (!isFieldWorkConsolidationRoute(view,phase) || canViewFieldWorkConsolidation()) return false;
    syncFieldWorkConsolidationVisibility();
    return true;
}

/** @param {string} view @param {string} phase @returns {boolean} Whether navigation targets the advisor. */
function isFieldWorkConsolidationRoute(view, phase) {
    return view === 'field-work-consolidation' || phase === 'consolidation' || phase === 'consolidate'
        || bloomscapesStudioRoute(view) === 'consolidate';
}

/** @returns {boolean} Whether the authorized production tab was selected. */
function prepareFieldWorkConsolidationNavigation() {
    if (!canViewFieldWorkConsolidation()) return false;
    consolidationOpenedFromStudio = getCurrentVisibleViewId() === 'production';
    bloomscapesDepartmentTabs.set(bloomscapesDepartmentKey('production'),'bloomscapes-consolidation');
    markViewDirty('production');
    return true;
}

/** @returns {boolean} Whether Studio opened this advisor. */
function canReturnToFieldWorkStudio() {
    return consolidationOpenedFromStudio;
}

/** @param {HTMLElement} frame @returns {boolean} Whether the mounted advisor belongs to the active subject. */
function isCurrentFieldWorkConsolidationFrame(frame) {
    const state = consolidationWorkspaces.get(frame);
    return !!state && state.owner === getSupabaseReadIdentityScope() && fieldWorkConsolidationSubjectMatches(state);
}

/** @returns {void} Reconciles the mounted advisor with the current access grant. */
function syncFieldWorkConsolidationVisibility() {
    if (typeof canViewFieldWorkConsolidation!=='function') return;
    const allowed = canViewFieldWorkConsolidation();
    const frame = document.querySelector('#view-production > [data-department-workspace]');
    if (!frame) return;
    if (frame.dataset.departmentWorkspace==='bloomscapes-studio') return renderFieldWorkConsolidationEntry(frame);
    const state = consolidationWorkspaces.get(frame);
    if (!state || isCurrentFieldWorkConsolidationFrame(frame)) return;
    unmountFieldWorkConsolidation(frame);
    frame.remove();
    if (!allowed) bloomscapesDepartmentTabs.set(bloomscapesDepartmentKey('production'),'bloomscapes-studio');
    if (getCurrentVisibleViewId()==='production') renderBloomscapesDepartmentWorkspace('production');
}

/** @param {HTMLElement} frame @returns {void} Binds the authorized Studio entry. */
function renderFieldWorkConsolidationEntry(frame) {
    const button = frame.querySelector('[data-studio-modules] [data-open-module="consolidate"]');
    if (!button) return;
    const hidden = !canViewFieldWorkConsolidation();
    if (button.hidden !== hidden) button.hidden = hidden;
    button.onclick = event => {
        event.stopPropagation();
        if (canViewFieldWorkConsolidation()) switchView('field-work-consolidation');
    };
}

/** @param {HTMLElement} frame @returns {void} Initializes the advisor for the active subject. */
function mountFieldWorkConsolidation(frame) {
    if (!canViewFieldWorkConsolidation()) return;
    const host = frame.querySelector('[data-field-work-consolidation]');
    if (!host) return;
    mountFieldWorkConsolidationSubview(frame);
    const state = {host,frame,mode:'common',path:[],query:'',split:true,items:[],owner:getSupabaseReadIdentityScope(),subject:activeConsolidationUser()?.username};
    consolidationWorkspaces.set(frame,state);
    host.onclick = event => dispatchFieldWorkConsolidation(state,event);
    setupFieldWorkBedInspector(state);
    bindOperationalHeaderSearch(host,{placeholder:'Search item code, common name, or block...',
        query:()=>state.query,input:value=>searchFieldWorkConsolidation(state,value)});
    host.querySelector('[data-consolidation-mode]').onchange = event => {
        state.mode = event.target.value;
        state.path = [];
        paintFieldWorkConsolidationPicker(state);
    };
    if (!isMasterFullProjectionReady()) void loadFieldWorkConsolidationInventory(state);
    paintFieldWorkConsolidationPicker(state);
}
function searchFieldWorkConsolidation(state,value) {
    if (!fieldWorkConsolidationActive(state)) return;
    if (state.item) closeSelectedConsolidationItem(state);
    state.query = value;
    if (state.inspector) paintFieldWorkBedInspector(state);
    else paintFieldWorkConsolidationPicker(state);
}

async function loadFieldWorkConsolidationInventory(state) {
    if (state.inventoryLoading) return;
    state.inventoryLoading = true;
    try {
        const ready = await ensureDatasetLoaded('master','full',{preserveRequestedMode:true,
            retryOnCancellation:true,retainOnGenerationChange:true});
        if (!ready && !bloomscapesWorkBrowserRows().length) state.inventoryError = true;
    } catch {
        state.inventoryError = true;
    } finally {
        state.inventoryLoading = false;
        paintFieldWorkConsolidationPicker(state);
    }
}

function fieldWorkConsolidationActive(state) {
    return state.host.isConnected && getCurrentVisibleViewId()==='production'
        && state.owner===getSupabaseReadIdentityScope() && fieldWorkConsolidationSubjectMatches(state);
}

function fieldWorkConsolidationSubjectMatches(state) {
    const subject = activeConsolidationUser();
    return state.subject === subject?.username && canViewFieldWorkConsolidation(subject);
}

function paintFieldWorkConsolidationPicker(state) {
    if (!fieldWorkConsolidationActive(state)) return;
    const rows = bloomscapesWorkBrowserRows();
    const year = 2000 + Number(getConfiguredCurrentSalesYearCode());
    state.items = getCanonicalDriveProjection(rows,'consolidation-index-'+year,()=>buildFieldWorkConsolidationIndex(rows,undefined,year));
    paintFieldWorkConsolidationOptions(state);
}

function dispatchFieldWorkConsolidation(state,event) {
    const button = event.target.closest('[data-consolidation-action]');
    if (!button || !fieldWorkConsolidationActive(state)) return;
    const action = button.dataset.consolidationAction;
    if (action==='retry') {
        state.inventoryError = false;
        return void loadFieldWorkConsolidationInventory(state);
    }
    if (action==='back') return backFieldWorkConsolidation(state.frame);
    if (action==='pick') return chooseFieldWorkConsolidationItem(state,state.choices[Number(button.dataset.pick)]);
    if (action==='year') return void selectFieldWorkConsolidationYear(state,button.dataset.year);
    if (action==='beds') {
        state.inspector = true;
        paintConsolidationBrowseMode(state);
        return void showFieldWorkBedInspector(state);
    }
    state.inspector = false;
    state.painted = null;
    state.split = action==='split';
    paintFieldWorkConsolidationPicker(state);
}

function chooseFieldWorkConsolidationItem(state,choice) {
    if (typeof choice==='string') {
        state.path.push(choice);
        return paintFieldWorkConsolidationPicker(state);
    }
    if (!choice) return;
    state.item = choice;
    state.host.querySelector('[data-consolidation-picker]').hidden = true;
    const item = state.host.querySelector('[data-consolidation-item]');
    item.hidden = false;
    const periods = new Map([['PAST_SY','Past sales years'],['CURRENT_SY','Current sales year'],['FUTURE_SY','Future sales years']]);
    const years = [...periods.keys()].map(period=>choice.years.get(period)).filter(Boolean);
    item.innerHTML = '<h4>'+esc(choice.name)+' · '+esc(choice.code)+'</h4><div class="consolidation-years" role="group" aria-label="Sales year">'
        +years
            .map(group=>'<button type="button" aria-pressed="false" data-consolidation-action="year" data-year="'+group.year+'">'
                +periods.get(group.year)+' · '+consolidationCans.format(group.cans)+' cans</button>').join('')+'</div>'
        +(years.length ? '' : '<p>No positive on-hand stock with a recorded sales year.</p>');
    const planningYear = choice.years.get('PAST_SY') || years[0];
    if (planningYear) void selectFieldWorkConsolidationYear(state,planningYear.year);
}

async function selectFieldWorkConsolidationYear(state,year) {
    if (state.group?.year === year && (state.data || state.request && !state.error)) return;
    state.request?.abort();
    const request = state.request = new AbortController();
    state.group = state.item.years.get(year);
    state.data = null;
    state.error = '';
    for (const button of state.host.querySelectorAll('[data-year]')) button.setAttribute('aria-pressed',String(button.dataset.year===year));
    paintFieldWorkConsolidationYear(state);
    try {
        const data = await readFieldWorkConsolidation(state.item,state.group.activeYear,request.signal,year);
        if (state.request!==request || !fieldWorkConsolidationActive(state)) return;
        state.data = data;
    } catch (error) {
        if (state.request!==request || request.signal.aborted || !fieldWorkConsolidationActive(state)) return;
        state.error = error.message;
    }
    paintFieldWorkConsolidationYear(state);
}

/** @param {HTMLElement} frame @returns {boolean} Whether the advisor handled Back. */
function backFieldWorkConsolidation(frame) {
    const state = consolidationWorkspaces.get(frame);
    if (!state || !fieldWorkConsolidationActive(state)) return false;
    if (state.item) closeSelectedConsolidationItem(state);
    else if (!backFieldWorkConsolidationPicker(state)) return false;
    paintFieldWorkConsolidationPicker(state);
    return true;
}

function backFieldWorkConsolidationPicker(state) {
    if (state.query.trim()) {
        state.query = '';
        syncGlobalHeaderChrome({reason:'consolidation-search-clear',force:true});
    } else if (state.inspector) {
        state.inspector = false;
        state.painted = null;
    } else if (state.path.length) {
        state.path.pop();
    } else return false;
    return true;
}

function closeSelectedConsolidationItem(state) {
    state.request?.abort();
    Object.assign(state,{request:null,item:null,group:null,data:null});
    state.host.querySelector('[data-consolidation-result]').replaceChildren();
    state.host.querySelector('[data-consolidation-item]').hidden = true;
    state.host.querySelector('[data-consolidation-picker]').hidden = false;
}

/** @param {HTMLElement} frame @returns {void} Releases the pending read and the owned card window. */
function unmountFieldWorkConsolidation(frame) {
    const state = consolidationWorkspaces.get(frame);
    state?.request?.abort();
    disposeDriveBedInspector(state);
    window.GncCardWindow?.destroy(state?.host.querySelector('[data-consolidation-options]'));
}
