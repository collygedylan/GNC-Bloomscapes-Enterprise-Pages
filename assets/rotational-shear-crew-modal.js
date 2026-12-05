const shearCrewStageLabels = {UNSHEARED:'Tier 1 Unsheared',SHEARED_NEW_GROWTH:'Tier 2 Sheared w/ New Growth (#G)',SHEARED:'Tier 3 Sheared (#v)'};

/** @param {object} target Selected physical card. @param {object[]} inventory Authorized same-item inventory.
 * @param {string} farm Verified farm. @returns {object[]} All exact, active location cohorts. */
function shearCrewLocationRows(target, inventory, farm) {
    const item = canonicalInventoryValue(target,'ITEMCODE'), location = canonicalInventoryValue(target,'LOCATIONCODE');
    return canonicalPhysicalInventoryMembers(inventory).filter(row => item && location && bloomscapesRowFarm(row,farm) === farm
        && canonicalInventoryValue(row,'ITEMCODE') === item && canonicalInventoryValue(row,'LOCATIONCODE') === location
        && row.present_in_drive !== false && row.is_drive_row !== false && !row.retired_at && !row.archived_at);
}

function canReviewShearSpill(role) {
    return ['admin','super-admin'].includes(String(role).toLowerCase().replace(/^superadmin$/,'super-admin'));
}

/** @param {object[]} rows Physical location rows. @param {object} input Percent, basis and authorized spill permission.
 * @returns {object|null} Conserved preview using the existing engine. */
function previewShearCrewPass(rows, {pct, basisMode, baseline, role, allowReviewSpill}) {
    return previewRotationalShearPass(rows, pct, {
        basisMode, cycleBaselineQty:baseline, allowReviewSpill:canReviewShearSpill(role) && allowReviewSpill === true,
    });
}

/** @param {object|null} preview Exact stage preview. @returns {string} Stage balances or a specific blocker. */
function renderShearCrewPreview(preview) {
    if (!preview) return '<p>Enter a valid cut percentage for this location.</p>';
    if (preview.code) return '<p role="alert">SHEAR_CUTS_INTO_COMMITTED_REVIEW · Max safe cut ' + preview.maxSafeCut + '</p>';
    const rows = Object.entries(preview.stageQuantities).map(([stage,parts]) => '<tr><th scope="row">' + shearCrewStageLabels[stage]
        + '</th><td>' + parts.on_hand + '</td><td>' + parts.review + '</td><td>' + parts.available + '</td></tr>');
    return '<table><thead><tr><th>Stage</th><th>On Hand</th><th>Review</th><th>Available</th></tr></thead><tbody>'
        + rows.join('') + '</tbody></table>';
}

function shearCrewFormMarkup(role) {
    return '<form class="space-y-3"><button class="app-shear-preset" type="button" data-pct="33">1/3 (33%)</button> '
        + '<button class="app-shear-preset" type="button" data-pct="50">1/2 (50%)</button>'
        + '<label>Cut % <input class="input-field" name="pct" type="number" min="0.01" max="100" step="0.01" value="33" required></label>'
        + '<label>Quantity basis <select class="input-field" name="basisMode"><option value="CYCLE_BASELINE">Cycle Baseline</option>'
        + '<option value="CURRENT_LOC_ON_HAND">Current Loc On Hand</option></select></label>'
        + (canReviewShearSpill(role) ? '<label><input name="allowReviewSpill" type="checkbox"> Confirm cut into committed review</label>' : '')
        + '<div data-shear-preview aria-live="polite"></div><p data-shear-guard role="alert"></p><p data-shear-status role="status"></p>'
        + '<button class="app-shear-preset" type="button" data-shear-queue>Add to Shear List (#?)</button> '
        + '<button class="app-shear-preset" type="submit" data-shear-record>Record Shear Pass</button></form>';
}

function getShearCrewInput(state) {
    const {pct,basisMode,allowReviewSpill} = state.form.elements;
    return {pct:pct.valueAsNumber,basisMode:basisMode.value,allowReviewSpill:Boolean(allowReviewSpill?.checked),
        role:state.context.role,baseline:state.receipt?.baseline ?? state.receipt?.shear_cycle_baseline_qty};
}

function shearCrewGddConflict(state, input) {
    const {row, rows, context} = state;
    if (!context.gdd) return null;
    const gdd = {...context.gdd,rotation:{rows,pctSheared:input.pct,basisMode:input.basisMode,
        cycleBaselineQty:input.baseline,allowReviewSpill:canReviewShearSpill(input.role) && input.allowReviewSpill}};
    return evaluateCropGddLifecycle(row,gdd).shearConflictBanner;
}

function paintShearCrewPreview(state) {
    const {form, rows, queue, record} = state;
    const input = getShearCrewInput(state);
    const preview = previewShearCrewPass(rows,input);
    const warning = shearCrewGddConflict(state,input);
    form.querySelector('[data-shear-preview]').innerHTML = renderShearCrewPreview(preview);
    form.querySelector('[data-shear-guard]').textContent = warning ?? state.context.guard ?? '';
    const pending = state.pending;
    queue.disabled = Boolean(state.busy || pending?.kind === 'pass' || state.receipt?.queued);
    record.disabled = Boolean(state.busy || pending?.kind === 'queue' || state.finished || !preview || preview.code || warning || state.context.guard);
    return {input,preview};
}

function shearCrewCommand(state, kind, {pct,basisMode,allowReviewSpill}) {
    const {row, context} = state;
    const args = {p_client_op_id:crypto.randomUUID(),p_warehouseid:Number(context.farm.split('-')[0]),
        p_itemcode:canonicalInventoryValue(row,'ITEMCODE'),p_locationcode:canonicalInventoryValue(row,'LOCATIONCODE')};
    if (kind === 'queue') return state.api.queueLocationForShearList.bind(null,args);
    return state.api.recordRotationalShearPass.bind(null,{...args,p_pct_sheared:pct,p_basis_mode:basisMode,allowReviewSpill:canReviewShearSpill(context.role) && allowReviewSpill});
}

async function submitShearCrewCommand(state,kind) {
    const {context,form,queue,record,status} = state;
    if (!context.port.readScope() || (kind === 'queue' ? queue.disabled : record.disabled)) return;
    const {input} = paintShearCrewPreview(state);
    state.pending ??= {kind,send:shearCrewCommand(state,kind,input)};
    state.busy = true;
    form.querySelectorAll('input,select,[data-pct]').forEach(node => {node.disabled = true;});
    paintShearCrewPreview(state);
    try {
        const receipt = await state.pending.send();
        if (!context.port.readScope() || !state.dialog.open) return;
        state.receipt = receipt;
        state.finished = kind === 'pass';
        state.pending = null;
        status.textContent = kind === 'queue' ? 'On Shear List · Cycle baseline ' + (receipt.baseline ?? receipt.shear_cycle_baseline_qty) : 'Shear pass confirmed.';
        context.onReceipt(receipt);
    } catch (error) {
        if (state.dialog.open && context.port.readScope()) status.textContent = error.message;
    } finally {
        state.busy = false;
        if (!state.pending && !state.finished) form.querySelectorAll('input,select,[data-pct]').forEach(node => {node.disabled = false;});
        paintShearCrewPreview(state);
    }
}

function mountShearCrewForm(dialog, row, rows, context) {
    const form = dialog.querySelector('form');
    const state = {dialog,row,rows,context,form,api:createCropGddAndReservesApi(context.port),
        queue:form.querySelector('[data-shear-queue]'),record:form.querySelector('[data-shear-record]'),
        status:form.querySelector('[data-shear-status]')};
    form.oninput = () => paintShearCrewPreview(state);
    form.onclick = event => {
        const value = event.target.closest('[data-pct]')?.dataset.pct;
        if (value) {
            form.elements.pct.value = value;
            paintShearCrewPreview(state);
        }
    };
    state.queue.onclick = () => void submitShearCrewCommand(state,'queue');
    form.onsubmit = event => {
        event.preventDefault();
        void submitShearCrewCommand(state,'pass');
    };
    dialog.querySelector('[data-cancel]').onclick = () => {if (!state.busy) dialog.close();};
    dialog.oncancel = event => {if (state.busy) event.preventDefault();};
    paintShearCrewPreview(state);
}

/** @param {object} row Selected card. @param {object} context Scoped port, inventory and outbound guard inputs.
 * @returns {HTMLElement|null} Crew dialog for this exact location. */
function openShearCrewModal(row, context) {
    const rows = shearCrewLocationRows(row,context.inventory,context.farm);
    if (!rows.length || !context.port.readScope()) return null;
    const label = 'Rotational Shear Crew · ' + canonicalInventoryValue(row,'LOCATIONCODE');
    const dialog = createSuspendWorkDialog(label,shearCrewFormMarkup(context.role));
    mountShearCrewForm(dialog,row,rows,context);
    return dialog;
}

function shearCrewViewAllowed() {
    return stagingScheduleRouteGrant('prod-schedule') && ['shear-list','smart-moves'].includes(getCurrentVisibleViewId());
}

function shearCrewRowButton(event, button) {
    event.stopPropagation();
    return openActiveShearCrew(button.dataset.shearCrewId);
}

/** @param {object} row Inventory row shown in Shear List or Smart Moves. @returns {string} Authorized crew entry. */
function renderShearCrewEntry(row) {
    if (!shearCrewViewAllowed()) return '';
    const id = getItemUniqueId(resolveCanonicalInventoryRow(row));
    if (!masterInventoryById.has(id)) return '';
    return '<button type="button" class="app-shear-preset" data-fast-press-ignore data-shear-crew-id="' + esc(id)
        + '" onclick="return shearCrewRowButton(event,this)">Rotational Shear Crew</button>';
}

function openActiveShearCrew(id) {
    if (!shearCrewViewAllowed()) return false;
    const row = masterInventoryById.get(id);
    if (!row) return false;
    const farm = getBloomscapesFarm(), owner = getSupabaseReadIdentityScope();
    const inventory = masterInventoryByItemCode.get(String(canonicalInventoryValue(row,'ITEMCODE')).trim().toUpperCase()) ?? [];
    const current = () => owner === getSupabaseReadIdentityScope() && shearCrewViewAllowed();
    const context = {
        farm, inventory, role:nativeAuthProfile.role,
        port:{readScope:() => current() ? owner : '',
            postAppFunction:(body,options) => postAppFunctionJson(APP_API_FUNCTION_URL,body,{...options,timeoutMs:10000,label:'Rotational Shear Crew'})},
        guard:identifyShearCrewLoadGuard(row,inventory,farm),
        gdd:getShearCrewGddContext(row),
        onReceipt:() => void refreshBloomscapesWarmFarm(farm,null,current).catch(error => {
            if (current()) showToast('Shear saved. Refresh failed. ' + error.message);
        }),
    };
    openShearCrewModal(row,context);
    return false;
}

function identifyShearCrewLoadGuard(row,inventory,farm) {
    const results = shearCrewLocationRows(row,inventory,farm).map(getSmartShearGuard);
    const H = globalThis.AgDataHoldIntelligence;
    const until = H.addDays(H.today(),14);
    const guard = results.find(result => result.conflict && (!result.shipDate || result.shipDate <= until));
    if (guard) return '🛑 DO NOT SHEAR · ' + smartShearGuardMessage(guard);
    if (!isDatasetLoaded('soc','full') || !isDatasetLoaded('reserves','full')) return 'Outbound commitments are still loading.';
    return '';
}

function getShearCrewGddContext(row) {
    const H = globalThis.AgDataHoldIntelligence;
    const station = cropWeatherStation(row);
    const weather = station === 'park_hill_ok' ? H.getWeather().map(day => ({
        date:day.date, high_f:day.high, low_f:day.low, station_key:station,
    })) : [];
    const asOf = H.today();
    const code = canonicalInventoryValue(row,'ITEMCODE');
    const orders = [...socInventory,...reservesInventory].filter(order => canonicalInventoryValue(order,'ITEMCODE') === code);
    return {asOf,weatherRows:weather,forecastRows:weather,orders,lookaheadDays:14};
}
