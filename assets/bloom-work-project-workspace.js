const workBedNumbers = new Intl.NumberFormat('en-US',{maximumFractionDigits:3});
const workBedKey = (row,name) => row?.[name] ?? row?.[name.toUpperCase()];
const workBedOnHand = row => Number(String(workBedKey(row,'ptronhand') ?? workBedKey(row,'on_hand') ?? '').replaceAll(',',''));
const workBedNumber = value => value===null || value===undefined || value==='' ? null : Number(value);

function workBedUsage(rows) {
    let beds = 0;
    let unmappedCount = 0;
    for (const {quantity,cpb} of rows) {
        if (Number.isFinite(Number(cpb)) && Number(cpb)>0) beds += Number(quantity)/Number(cpb);
        else unmappedCount++;
    }
    return {beds,unmappedCount};
}

/** @param {number} quantity Canonical source On Hand. @param {object} evidence Target block receipt.
 * @param {boolean} sameBlock Whether the source is already counted in the target.
 * @returns {object} Capacity breakdown and projected move verdict. */
function bloomWorkBedVerdict(quantity,evidence,sameBlock = false) {
    const {totalBlockBeds,sourceCpb,inventory,plantings} = evidence;
    const live = workBedUsage(inventory), reserved = workBedUsage(plantings);
    const unmappedCount = live.unmappedCount+reserved.unmappedCount;
    const total = workBedNumber(totalBlockBeds), cpb = workBedNumber(sourceCpb);
    const liveOccupiedBeds = live.beds, reservedScheduleBeds = reserved.beds;
    const trueOpenBeds = Number.isFinite(total) && total>0 && !unmappedCount
        ? total-liveOccupiedBeds-reservedScheduleBeds : null;
    const needed = quantity>0 && cpb>0 ? quantity/cpb : null;
    const remaining = trueOpenBeds!==null && Number.isFinite(needed) ? trueOpenBeds-(sameBlock ? 0 : needed) : null;
    return {quantity,cpb,needed,total,liveOccupiedBeds,reservedScheduleBeds,trueOpenBeds,remaining,unmappedCount,
        itemCount:new Set(inventory.map(row=>row.itemcode)).size,scheduleCount:plantings.length,
        status:remaining===null ? 'unverified' : remaining>=-1e-9 ? 'fits' : 'over'};
}

function workBedAnchorRemaining(block,needed) {
    const open = workBedNumber(block?.remaining);
    if (!block || !(Number(block.total)>0) || block.unresolved || !Number.isFinite(open) || !Number.isFinite(needed)) return null;
    return open-needed;
}

/** @param {object} source Physical work project row. @param {object[]} inventory Same-farm scoped inventory.
 * @param {object[]} blocks Measured same-farm block capacities. @param {number} cpb Verified cans per bed.
 * @returns {string} Same-item anchor with the most verified room after the move. */
function bloomWorkBedAnchor(source,inventory,blocks,cpb) {
    const sourceBlock = normalizeDriveBedBlock(workBedKey(source,'locationcode'));
    const candidates = new Map();
    for (const row of inventory) {
        if (workBedKey(row,'itemcode')!==workBedKey(source,'itemcode')) continue;
        const block = normalizeDriveBedBlock(workBedKey(row,'locationcode'));
        if (block && block!==sourceBlock && workBedOnHand(row)>0) candidates.set(block,(candidates.get(block) || 0)+workBedOnHand(row));
    }
    const capacity = new Map(blocks.map(block=>[block.block,block]));
    const needed = cpb>0 && workBedOnHand(source)>0 ? workBedOnHand(source)/cpb : null;
    const options = [...candidates].map(([block,quantity])=>({block,quantity,
        remaining:workBedAnchorRemaining(capacity.get(block),needed)}));
    const fits = options.filter(option=>option.remaining!==null && option.remaining>=-1e-9);
    if (fits.length) return fits.sort((a,b)=>b.remaining-a.remaining || b.quantity-a.quantity
        || a.block.localeCompare(b.block))[0].block;
    return options.sort((a,b)=>b.quantity-a.quantity || a.block.localeCompare(b.block))[0]?.block || '';
}

function requestWorkBedOnce(cache,workBedKey,load) {
    if (!cache.has(workBedKey)) cache.set(workBedKey,load().catch(error=>{
        cache.delete(workBedKey);
        throw error;
    }));
    return cache.get(workBedKey);
}

function resolveWorkBedSourceCpb(source,items) {
    const matches = items.filter(row=>['itemcode','locationcode','lotcode'].every(name=>workBedKey(source,name)===row[name]));
    const rates = new Set(matches.map(row=>workBedNumber(row.cpb)));
    return rates.size===1 ? [...rates][0] : null;
}

function formatBedNumber(value) {
    return value===null || !Number.isFinite(value) ? 'Unverified' : workBedNumbers.format(value);
}

function showWorkBedVerdict(panel,target,value) {
    const status = panel.querySelector('[data-work-bed-verdict]');
    status.dataset.verdict = value.status;
    status.textContent = value.status==='unverified' ? 'CPB / Block Capacity Unverified'
        : value.status==='fits' ? 'FITS (+'+formatBedNumber(Math.max(0,value.remaining))+' beds left)'
            : 'OVER CAPACITY (-'+formatBedNumber(-value.remaining)+' beds)';
    status.style.color = {unverified:'#fcd34d',fits:'#86efac',over:'#fca5a5'}[value.status];
    panel.querySelector('[data-work-bed-move]').textContent = 'Row Move Size: '+formatBedNumber(value.quantity)
        +' units \u00f7 '+formatBedNumber(value.cpb)+' CPB = '+formatBedNumber(value.needed)+' beds';
    panel.querySelector('[data-work-bed-total]').textContent = formatBedNumber(value.total);
    panel.querySelector('[data-work-bed-live]').textContent = workBedUsageText(value.liveOccupiedBeds,value.itemCount,'item');
    panel.querySelector('[data-work-bed-plantings]').textContent = workBedUsageText(value.reservedScheduleBeds,value.scheduleCount,'planting');
    panel.querySelector('[data-work-bed-open]').textContent = value.trueOpenBeds===null ? 'Unverified' : formatBedNumber(value.trueOpenBeds)+' beds';
    panel.querySelector('[data-work-bed-unmapped]').textContent = value.unmappedCount
        ? 'Rows without mapped CPB: '+value.unmappedCount+'. Bed subtotals include mapped rows only.' : '';
    panel.querySelector('[data-work-bed-capacity]').hidden = false;
    const notes = panel.querySelector('[data-work-bed-notes]');
    notes.disabled = value.status!=='fits';
    notes.onclick = () => appendWorkBedNotes(panel,target,value);
}

function workBedUsageText(beds,count,noun) {
    return formatBedNumber(beds)+' beds across '+count+' '+noun+(count===1 ? '' : 's');
}

function resetWorkBedVerdict(panel,message) {
    const status = panel.querySelector('[data-work-bed-verdict]');
    status.textContent = message;
    delete status.dataset.verdict;
    status.style.color = '';
    panel.querySelector('[data-work-bed-move]').textContent = '';
    panel.querySelector('[data-work-bed-capacity]').hidden = true;
    panel.querySelector('[data-work-bed-unmapped]').textContent = '';
    panel.querySelector('[data-work-bed-notes]').disabled = true;
}

function appendWorkBedNotes(panel,target,value) {
    const notes = panel.closest('fieldset').querySelector('textarea[name=notes]');
    const line = 'Move '+value.quantity+' to '+target+' ('+formatBedNumber(value.needed)+' beds — verified fits)';
    if (notes.value.split('\n').includes(line)) return;
    const next = [notes.value,line].filter(Boolean).join('\n');
    if (next.length>notes.maxLength) return;
    notes.value = next;
    notes.dispatchEvent(new Event('input',{bubbles:true}));
}

async function loadWorkBedPanel(panel,source,cache,current,signal) {
    const status = panel.querySelector('[data-work-bed-verdict]');
    const select = panel.querySelector('[data-work-bed-target]');
    const sourceBlock = normalizeDriveBedBlock(workBedKey(source,'locationcode'));
    status.textContent = 'Checking bed space…';
    try {
        const summary = requestWorkBedOnce(cache,'summary',()=>readDriveBedAdvisor({},signal));
        const detail = sourceBlock ? requestWorkBedOnce(cache,sourceBlock,()=>readDriveBedAdvisor({p_block:sourceBlock},signal))
            : {items:[]};
        const [data,sourceData] = await Promise.all([summary,detail]);
        if (!current()) return;
        const blocks = validateDriveBedSummary(data.blocks,data.farm);
        const inventory = bloomscapesWorkBrowserRows().flatMap(row=>row.__physicalInventoryRows || [row]);
        const anchor = bloomWorkBedAnchor(source,inventory.map(row=>resolveCanonicalInventoryRow(row) || row),
            blocks,resolveWorkBedSourceCpb(source,sourceData.items));
        mountWorkBedTargets(panel,select,source,blocks,anchor,current,signal);
    } catch (error) {
        if (current() && error.name!=='AbortError') status.textContent = 'CPB / Block Capacity Unverified · '+error.message;
    }
}

function mountWorkBedTargets(panel,select,source,blocks,anchor,current,signal) {
    const blocksWithAnchor = new Set([...blocks.map(row=>row.block),anchor].filter(Boolean));
    const options = panel.querySelector('datalist');
    for (const block of [...blocksWithAnchor].sort()) options.append(new Option(block,block));
    if (anchor && !select.value) select.value = anchor;
    let check;
    select.oninput = () => {
        check?.abort();
        resetWorkBedVerdict(panel,'Choose a target block to check bed space.');
    };
    select.onchange = () => {
        check?.abort();
        check = new AbortController();
        void checkWorkBedTarget(panel,source,normalizeDriveBedBlock(select.value),current,AbortSignal.any([signal,check.signal]));
    };
    select.onchange();
}

async function checkWorkBedTarget(panel,source,target,current,signal) {
    resetWorkBedVerdict(panel,target ? 'Checking bed space...' : 'Choose a target block to check bed space.');
    if (!target) return;
    try {
        const evidence = await readBloomWorkBedSpace(target,workBedKey(source,'itemcode'),workBedKey(source,'contsize'),signal);
        if (!current() || signal.aborted) return;
        const sameBlock = target===normalizeDriveBedBlock(workBedKey(source,'locationcode'));
        showWorkBedVerdict(panel,target,bloomWorkBedVerdict(workBedOnHand(source),evidence,sameBlock));
    } catch (error) {
        if (current() && !signal.aborted) resetWorkBedVerdict(panel,'CPB / Block Capacity Unverified - '+error.message);
    }
}

/** @param {object} state Open Work Projects dialog. @param {Function} current Current dialog/farm/owner check.
 * @returns {void} Wires each independently expandable panel and retains the existing form. */
function bindBloomWorkBedSpace(state,current) {
    const controller = new AbortController();
    const cache = new Map();
    state.dialog.addEventListener('close',()=>controller.abort(),{once:true});
    state.dialog.addEventListener('toggle',event=>{
        const panel = event.target;
        if (!current() || !panel.matches('[data-work-bed-panel]') || !panel.open || panel.dataset.loaded) return;
        const row = state.rows[Number(panel.closest('fieldset').dataset.bloomWorkRow)];
        panel.dataset.loaded = 'true';
        void loadWorkBedPanel(panel,resolveCanonicalInventoryRow(row) || row,cache,current,controller.signal);
    },true);
}

let activeBloomWorkDialog = null;

function bloomWorkCurrent(state) {
    return state.dialog.open && activeBloomWorkDialog===state.dialog && state.farm===getBloomscapesFarm()
        && state.owner===getSupabaseReadIdentityScope() && !borrowedHelpPreview();
}

function hasBloomWorkProjectAccess() {
    return nativeAuthSessionActive && !borrowedHelpPreview()
        && (canAccessView('bloom') || canAccessView('managers') || canAccessView('tasks'));
}

function canCreateBloomWorkProjects(rows) {
    return hasBloomWorkProjectAccess() && canAccessView('bloom') && rows.length>0
        && rows.every(row=>bloomscapesRowFarm(row)===getBloomscapesFarm() && getItemUniqueId(row));
}

function mountBloomWorkDialog(title,body) {
    if (activeBloomWorkDialog?.open) return null;
    const dialog = document.createElement('dialog');
    dialog.className = 'queue-reclass-row-picker w-full max-w-3xl';
    dialog.dataset.bloomWorkProjects = '';
    dialog.style.background = 'linear-gradient(145deg,#103220,#081c12)';
    dialog.style.color = '#e5fbef';
    dialog.style.colorScheme = 'dark';
    dialog.setAttribute('aria-label',title);
    dialog.innerHTML = '<header class="flex items-center justify-between gap-2"><h2>'+title+'</h2><button type="button" data-bloom-work-close>Close</button></header>'+body;
    dialog.querySelector('[data-bloom-work-close]').onclick = ()=>dialog.close();
    dialog.addEventListener('close',()=>{
        if (activeBloomWorkDialog===dialog) activeBloomWorkDialog = null;
        dialog.remove();
    },{once:true});
    activeBloomWorkDialog = dialog;
    document.body.append(dialog);
    dialog.showModal();
    return {dialog,farm:getBloomscapesFarm(),owner:getSupabaseReadIdentityScope(),busy:false};
}

/** @returns {boolean} Click-handler result. */
function openBloomWorkProjects() {
    if (!hasBloomWorkProjectAccess()) return false;
    const state = mountBloomWorkDialog('Work Projects','<datalist id="bloom-work-mark-presets"><option>Pink ribbon</option>'
        +'<option>Blue ribbon</option><option>Flag</option></datalist><p data-bloom-work-status role="status"></p><section data-bloom-work-list class="grid gap-4"></section>');
    if (!state) return false;
    state.dialog.onsubmit = event=>handleBloomWorkQueueSubmit(event,state);
    state.dialog.onclick = event=>openBloomWorkProjectPhotos(event,state);
    void refreshBloomWorkProjectList(state);
    return false;
}

/** @returns {boolean} Click-handler result. */
function openBloomWorkProjectCreator() {
    const rows = getCartSelectedItems();
    if (!canCreateBloomWorkProjects(rows)) return false;
    const cards = rows.map(renderBloomWorkCreateCard).join('');
    const state = mountBloomWorkDialog('Create Work Projects','<form data-bloom-work-command="create" class="grid gap-2">'+cards
        +'<p role="status"></p><button type="submit">Create Work Projects</button></form>');
    if (!state) return false;
    if (bloomPickerActionsOpen) toggleBloomPickerActions();
    state.commandId = crypto.randomUUID();
    state.rows = rows;
    bindBloomWorkBedSpace(state,()=>bloomWorkCurrent(state));
    state.dialog.onsubmit = event=>{
        event.preventDefault();
        void createBloomWorkProjectRows(state,event.target);
    };
    return false;
}

function readBloomWorkCreateRows(form,state) {
    return Array.from(form.querySelectorAll('[data-bloom-work-row]'),fieldset=>{
        const tasks = {};
        for (const key of Object.keys(bloomWorkTaskLabels)) {
            const input = fieldset.querySelector('[name="'+key+'"]');
            if (input.type==='checkbox' && input.checked) tasks[key] = true;
            if (input.type==='number' && input.value) tasks[key] = Number(input.value);
        }
        return {row_uid:getItemUniqueId(state.rows[Number(fieldset.dataset.bloomWorkRow)]),tasks,
            notes:fieldset.querySelector('[name=notes]').value};
    });
}

async function createBloomWorkProjectRows(state,form) {
    await runBloomWorkProjectForm(state,form,async status=>{
        const drafts = readBloomWorkCreateRows(form,state);
        if (drafts.some(row=>!Object.keys(row.tasks).length)) throw new Error('Choose at least one task per inventory row.');
        const result = await sendBloomWorkProjectCommand('create_bloom_work_projects_v1',
            {p_farm:state.farm,p_create_id:state.commandId,p_rows:drafts});
        if (!bloomWorkCurrent(state)) return;
        const returned = new Set(Array.isArray(result) ? result.filter(row=>row.warehouse_id===state.farm && row.create_id===state.commandId)
            .map(row=>row.row_uid) : []);
        if (returned.size!==drafts.length || drafts.some(row=>!returned.has(row.row_uid))) throw new Error('Project receipt did not match.');
        status.textContent = drafts.length+' Work Projects created.';
        form.querySelectorAll('input,textarea,button[type=submit]').forEach(control=>{control.disabled = true;});
    },'Creating Work Projects…');
}

async function refreshBloomWorkProjectList(state,message = '') {
    const status = state.dialog.querySelector('[data-bloom-work-status]');
    status.textContent = message || 'Loading Work Projects…';
    try {
        const rows = await sendBloomWorkProjectCommand('list_bloom_work_projects_v1',{p_farm:state.farm});
        if (!bloomWorkCurrent(state)) return;
        if (!Array.isArray(rows) || rows.some(row=>row.warehouse_id!==state.farm)) throw new Error('Project list did not match the current farm.');
        state.projects = new Map(rows.map(row=>[row.id,row]));
        state.dialog.querySelector('[data-bloom-work-list]').innerHTML = rows.map(renderBloomWorkProjectCard).join('');
        status.textContent = [message,!rows.length && 'No active Work Projects in this farm.'].filter(Boolean).join(' ');
    } catch (error) {
        if (bloomWorkCurrent(state)) status.textContent = [message,error.message].filter(Boolean).join(' ');
    }
}

function openBloomWorkProjectPhotos(event,state) {
    const button = event.target.closest('[data-bloom-work-photos]');
    if (!button || !bloomWorkCurrent(state)) return;
    const row = state.projects?.get(button.closest('[data-bloom-work-id]').dataset.bloomWorkId);
    if (row) openAvPhotoViewer(row.photo_link,bloomWorkTitle(row),0,button);
}

function handleBloomWorkQueueSubmit(event,state) {
    event.preventDefault();
    const form = event.target;
    const row = state.projects?.get(form.closest('[data-bloom-work-id]')?.dataset.bloomWorkId);
    if (!row || !bloomWorkCurrent(state)) return;
    if (form.dataset.bloomWorkCommand==='approve') {
        if (canApproveBloomWorkProject(row)) void approveBloomWorkProject(state,row,form);
        return;
    }
    void completeBloomWorkProject(state,row,form);
}

async function runBloomWorkProjectForm(state,form,commit,pending) {
    if (state.busy || !bloomWorkCurrent(state)) return;
    const button = form.querySelector('[type=submit]');
    const status = form.querySelector('[role=status]');
    state.busy = button.disabled = true;
    status.textContent = pending;
    try {
        await commit(status);
    } catch (error) {
        if (bloomWorkCurrent(state)) status.textContent = error.message;
    } finally {
        state.busy = false;
        if (bloomWorkCurrent(state) && !form.querySelector('input:disabled')) button.disabled = false;
    }
}

async function completeBloomWorkProject(state,row,form) {
    await runBloomWorkProjectForm(state,form,async ()=>{
        const fields = new FormData(form);
        const result = await sendBloomWorkProjectCommand('complete_bloom_work_project_v1',
            {p_farm:state.farm,p_id:row.id,p_qty:Number(fields.get('qty')),p_mark:fields.get('mark'),p_notes:fields.get('notes')});
        if (!bloomWorkCurrent(state)) return;
        if (result?.id!==row.id || result.warehouse_id!==state.farm || result.status!=='pending_approval') {
            throw new Error('Crew completion receipt did not match.');
        }
        await refreshBloomWorkProjectList(state,'Crew completion saved.');
    },'Saving crew completion…');
}

function readBloomWorkApprovalInput(form) {
    const fields = new FormData(form);
    const input = {good_qty:Number(fields.get('qty')),marked_with:fields.get('mark'),season:fields.get('destination'),
        lotcode:form.elements.destination.selectedOptions[0]?.dataset.lot,direction:fields.get('direction')};
    if (fields.get('hold') || fields.get('hold_reason')?.trim()) {
        if (!fields.get('hold') || !fields.get('hold_reason')?.trim()) throw new Error('Choose Hold or Stop and enter the H/S Reason.');
        input.hold = fields.get('hold');
        input.hold_reason = fields.get('hold_reason');
    }
    return input;
}

function previewBloomWorkDestination(state,row,input) {
    const source = getCanonicalMasterInventoryRowByUniqueId(row.row_uid);
    if (!source || bloomscapesRowFarm(source)!==state.farm) return null;
    const read = (item,key)=>String(item[key] ?? item[key.toUpperCase()] ?? '');
    const sameLine = ['itemcode','contsize','locationcode','source','desigitem','desigloc','desigcust'];
    const itemRows = masterInventoryByItemCode.get(getItemInquiryItemCode(source)) || [];
    const matches = itemRows.filter(item=>bloomscapesRowFarm(item)===state.farm
        && read(item,'lotcode')===input.lotcode && read(item,'season')===input.season
        && getCanonicalMasterInventoryRowByUniqueId(getItemUniqueId(item))===item
        && sameLine.every(key=>read(item,key)===read(source,key)));
    if (matches.length!==1) return null;
    const pending = {command:{commandId:'work-project:'+row.id}};
    const marked = {...matches[0],LOCATIONPTN1:input.marked_with,locationptn1:input.marked_with};
    publishOptimisticReclassRows(pending,[marked]);
    return pending;
}

async function approveBloomWorkProject(state,row,form) {
    await runBloomWorkProjectForm(state,form,async ()=>{
        const input = readBloomWorkApprovalInput(form);
        const identity = getArgosReclassLiveEditIdentityKey();
        const current = ()=>state.farm===getBloomscapesFarm() && identity===getArgosReclassLiveEditIdentityKey();
        const pending = previewBloomWorkDestination(state,row,input);
        try {
            const receipt = await sendBloomWorkProjectCommand('approve_bloom_work_project_v1',{p_farm:state.farm,p_id:row.id,p_input:input});
            if (!current()) return;
            if (!isBloomWorkApprovalReceipt(receipt,state,row)) throw new Error('The Reclass receipt did not match this Work Project.');
            await reconcileArgosReclassMoveReceipt(identity,pending || {command:{commandId:receipt.commandId}},receipt);
        } catch (error) {
            if (pending && current()) publishOptimisticReclassRows(pending);
            throw error;
        }
        if (bloomWorkCurrent(state)) await refreshBloomWorkProjectList(state,'Approved and Reclassed.');
    },'Approving and Reclassing…');
}
