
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
