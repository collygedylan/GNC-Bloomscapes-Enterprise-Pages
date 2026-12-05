function stagingLookupText(value) {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'object') return esc(JSON.stringify(value));
    return esc(String(value));
}

function stagingLookupCell(row,field) {
    const value = stagingLookupValue(row,field);
    const chips = field === 'schedule_aliases' && Array.isArray(value);
    return '<td>' + (chips ? value.map(alias=>`<span class="schedule-alias-chip">${esc(alias)}</span>`).join('') : stagingLookupText(value)) + '</td>';
}

function paintStagingLookupPage(host,lookup,page,offset) {
    host.querySelector('thead').innerHTML = '<tr>' + lookup.fields.map(([,label])=>`<th scope="col">${label}</th>`).join('')
        + '<th scope="col">Edit</th></tr>';
    host.querySelector('tbody').innerHTML = page.rows.map((row,index)=>
        '<tr>' + lookup.fields.map(([field])=>stagingLookupCell(row,field)).join('') +
        `<td><button type="button" data-staging-edit="${index}" ${row.updated_at ? '' : 'disabled'}>Edit</button></td></tr>`).join('');
    host.querySelector('[data-staging-prev]').disabled = !offset;
    host.querySelector('[data-staging-next]').disabled = page.nextOffset === null;
    host.querySelector('[data-staging-master-status]').textContent = page.rows.length
        ? `Rows ${offset+1}–${offset+page.rows.length}${page.source === 'cache' ? ' · Saved page' : ''}`
        : 'No rows available.';
}

function paintStagingAliases(host,page,customers) {
    const queue = host.querySelector('[data-staging-alias-queue]');
    queue.hidden = !page;
    if (!page) return;
    const aliases = groupStagingProvisionalAliases(page.rows);
    const list = [...aliases].map(([tag,count])=>`${esc(tag)} (${count})`).join(', ');
    host.querySelector('[data-staging-alias-status]').textContent = aliases.size
        ? 'Provisional Shorthands · ' + list + (page.nextOffset === null ? '' : ' · First page') : 'No provisional shorthands.';
    const select = host.querySelector('[data-staging-alias-customer]');
    select.innerHTML = '<option value="">Choose a customer from this page</option>' + customers.map((row,index)=>
        `<option value="${index}">${esc([row.customername,row.consigneename].filter(Boolean).join(' / ') || row.desigcust || row.source_key)}</option>`).join('');
    host.querySelector('[data-staging-alias-actions]').innerHTML = [...aliases].map(([tag,count])=>
        `<button type="button" data-staging-bind="${esc(tag)}">Bind ${esc(tag)} (${count})</button>`).join('');
}

async function loadStagingLookup(view) {
    if (!view.current()) return;
    if (view.flight || view.saving) { view.pending = true; return; }
    const lookup = view.lookups[view.tabs.selectedIndex];
    const offset = view.offset;
    const warehouseid = Number(view.division.value);
    const request = new AbortController();
    view.flight = request;
    view.division.disabled = !lookup.division;
    try {
        const filters = {offset,signal:request.signal,...(lookup.division && {warehouseid})};
        const needsAliases = lookup === stagingCustomerLookup;
        const [page,aliases,schedule] = await Promise.all([
            view.api.readMaster(lookup.key,filters),
            needsAliases ? view.schedule.readProvisionalAliases(warehouseid,{signal:request.signal}) : null,
            view.schedule.readSchedule(warehouseid,{signal:request.signal})
        ]);
        if (!view.current() || request.signal.aborted || view.pending) return;
        paintStagingLookupPage(view.root,lookup,page,offset);
        view.next = page.nextOffset;
        view.rows = page.rows;
        view.scheduleState = {rows:schedule.rows};
        paintStagingAliases(view.root,aliases,page.rows);
    } catch (error) {
        if (view.current() && !request.signal.aborted) view.status.textContent = error.message;
    } finally {
        view.flight = null;
        if (view.pending) { view.pending = false; void loadStagingLookup(view); }
    }
}

function selectStagingLookupPage(view,offset,reset = false) {
    if (offset === null || view.saving) return;
    view.offset = offset;
    if (reset) {
        view.root.querySelector('thead').replaceChildren();
        view.root.querySelector('tbody').replaceChildren();
        view.root.querySelector('[data-staging-alias-queue]').hidden = true;
        view.rows = [];
        view.status.textContent = 'Loading lookup…';
        view.next = null;
        view.root.querySelector('[data-staging-next]').disabled = true;
    }
    void loadStagingLookup(view);
}

function stagingLookupMarkup(lookups,title) {
    return `<details><summary>${title}</summary><div class="schedule-master-panel">
        <div class="schedule-master-controls">
        <label>Lookup <select data-staging-tab>${lookups.map(({title})=>`<option>${title}</option>`).join('')}</select></label>
        <label>Division <select data-staging-division>${stagingMasterDivisions.map(([id,farm])=>`<option value="${id}">${farm}</option>`).join('')}</select></label>
        <button type="button" data-staging-prev disabled>Previous</button><button type="button" data-staging-next disabled>Next</button></div>
        <p role="status" data-staging-master-status>Loading lookup…</p>
        <section data-staging-alias-queue hidden><p role="status" data-staging-alias-status></p>
        <label>Customer / Consignee <select data-staging-alias-customer></select></label><div data-staging-alias-actions></div></section>
        <dialog aria-label="Edit master lookup" data-staging-master-dialog></dialog>
        <div class="schedule-access-scroll" tabindex="0" aria-label="Master lookup rows">
        <table><thead></thead><tbody></tbody></table></div></div></details>`;
}

function createStagingLookupPort(view,client) {
    return {
        readScope: () => view.current() ? view.owner : '',
        realtime: client,
        postAppFunction: (body,options)=>postAppFunctionJson(APP_API_FUNCTION_URL,body,{...options,timeoutMs:15000,label:'Schedule master lookup'}),
        subscribeForegroundResume(resume) {
            const listener = () => { if (!document.hidden) resume(); };
            document.addEventListener('visibilitychange',listener);
            return () => document.removeEventListener('visibilitychange',listener);
        }
    };
}

async function startStagingLookups(view) {
    view.status.textContent = 'Loading lookup…';
    try {
        const {client} = await requireBloomscapesSession();
        if (!view.current()) return;
        const port = createStagingLookupPort(view,client);
        view.api = createCropGddAndReservesApi(port);
        view.schedule = createProdScheduleApi(port);
        view.unsubscribe = view.api.subscribeMasterCascadeEvents(({relations})=>{
            const lookup = view.lookups[view.tabs.selectedIndex];
            if (lookup === stagingCustomerLookup || relations.includes(lookup.key)) void loadStagingLookup(view);
        });
        if (!view.flight) await loadStagingLookup(view);
    } catch (error) {
        if (view.current()) view.status.textContent = error.message;
    }
}

function mountStagingLookupContent(root,lookups,title,lifetime) {
    installStagingTableStyles();
    root.innerHTML = stagingLookupMarkup(lookups,title);
    const details = root.firstElementChild;
    const owner = getSupabaseReadIdentityScope();
    const view = {root,owner,lookups,offset:0,next:null,rows:[],scheduleState:{rows:[]},tabs:root.querySelector('[data-staging-tab]'),
        division:root.querySelector('[data-staging-division]'),status:root.querySelector('[data-staging-master-status]')};
    view.submit = submitStagingLookupEdit.bind(null,view);
    view.refresh = () => loadStagingLookup(view);
    const farm = Number.parseInt(getBloomscapesFarm(),10);
    if (stagingMasterDivisions.some(([id])=>id===farm)) view.division.value = String(farm);
    view.current = () => !lifetime.aborted && root.isConnected && details.open
        && owner === getSupabaseReadIdentityScope() && stagingScheduleRouteGrant('prod-schedule');
    const reset = () => selectStagingLookupPage(view,0,true);
    view.tabs.onchange = view.division.onchange = reset;
    root.querySelector('[data-staging-prev]').onclick = () => selectStagingLookupPage(view,Math.max(0,view.offset-100));
    root.querySelector('[data-staging-next]').onclick = () => selectStagingLookupPage(view,view.next);
    root.addEventListener('click',event=>handleStagingLookupAction(view,event),{signal:lifetime});
    const stop = () => {
        view.flight?.abort();
        view.writeAbort?.abort();
        view.unsubscribe?.();
        view.unsubscribe = null;
    };
    details.addEventListener('toggle',()=>{ if (details.open) void startStagingLookups(view); else stop(); },{signal:lifetime});
    lifetime.addEventListener('abort',stop,{once:true});
}

function handleStagingLookupAction(view,event) {
    const button = event.target.closest('[data-staging-edit],[data-staging-bind]');
    if (!button || !view.current() || view.saving || view.flight) return;
    const {stagingEdit,stagingBind} = button.dataset;
    if (stagingEdit !== undefined) return openStagingMasterEditor(view,view.rows[Number(stagingEdit)]);
    const selected = view.root.querySelector('[data-staging-alias-customer]').value;
    const customer = selected !== '' && view.rows[Number(selected)];
    if (!customer?.updated_at) { view.status.textContent = 'Choose a customer and consignee to bind this alias.'; return; }
    void view.submit(stagingCustomerLookup,customer,{},stagingBind);
}

class StagingMasterLookups extends HTMLElement {
    connectedCallback() {
        this.lifetime = new AbortController();
        if (!stagingScheduleRouteGrant('prod-schedule')) return;
        const customer = this.dataset.context === 'customer';
        mountStagingLookupContent(this,customer ? [stagingCustomerLookup] : [stagingBedsLookup,...stagingNurseryLookups],
            customer ? 'Schedule Customer Assignments' : 'Beds & Nursery Physics',this.lifetime.signal);
    }
    disconnectedCallback() { this.lifetime?.abort(); }
}

customElements.define('staging-master-lookups',StagingMasterLookups);

async function mountBloomscapesFarmAccessEditor(container,selected) {
    if (currentUser!=='dylan_collyge' || selected!=='company-directory' || container.querySelector('[data-farm-access-editor]')) return;
    const host=container.appendChild(document.createElement('section'));
    host.dataset.farmAccessEditor='true';
    host.innerHTML='<div class="farm-directory-search"><label>Search directory<input type="search" placeholder="Name, username or role"></label></div>'+
        '<p role="status">Loading farm access…</p><div class="farm-directory-scroll"><table aria-label="Farm access">'+
        '<thead><tr><th scope="col">Display Name / @username</th>'+directoryFarms.map(([farm])=>'<th scope="col">'+farm+'</th>').join('')+
        '<th scope="col">Changes</th></tr></thead><tbody></tbody></table></div>';
    const owner=getSupabaseReadIdentityScope(),status=host.querySelector('[role=status]');
    const current=()=>host.isConnected && owner===getSupabaseReadIdentityScope();
    const state={host,current,status,rows:[],drafts:new Map(),pending:new Set()};
    host.addEventListener('input',event=>{
        if (event.target.type==='search') paintFarmDirectory(state);
    });
    host.addEventListener('change',event=>stageFarmSelection(state,event.target));
    host.addEventListener('click',event=>dispatchFarmDirectoryButton(state,event.target.closest('button')));
    try {
        const rows=await readBloomscapesDirectoryRoster();
        if (!current()) return;
        const people=rows.map(row=>({...row,type:'USER',name:row.display_name || formatAppUserDisplayName(row.username)}));
        const roles=[...new Set(rows.map(row=>row.role))].sort().map(role=>({
            username:role,type:'ROLE',name:formatAppUserDisplayName(role),allowed_farms:[],default_farm:''
        }));
        state.rows=[...people,...roles];
        status.textContent='';
        paintFarmDirectory(state);
    } catch(error) {if (current()) status.textContent=error.message;}
}

function paintFarmDirectory(state) {
    const {host,rows}=state;
    const query=host.querySelector('input[type=search]').value.trim().toLowerCase();
    const matches=rows.filter(row=>(row.name+' '+row.username+' '+(row.role || row.type)).toLowerCase().includes(query));
    host.querySelector('tbody').innerHTML=matches.map(row=>farmDirectoryRow(state,row)).join('') ||
        '<tr><td colspan="6">No matching people or roles.</td></tr>';
}

function farmDirectoryRow(state,row) {
    const key=row.type+':'+row.username, saving=state.pending.has(key);
    const selected=state.drafts.get(key) || row.allowed_farms;
    const pills=directoryFarms.map(([farm])=>`<td><label class="farm-directory-pill"><input type="checkbox" value="${farm}"
        aria-label="${esc(row.name)} · ${farm}" ${selected.includes(farm)?'checked':''} ${saving?'disabled':''}><span>${farm}</span></label></td>`);
    const handle=row.type==='ROLE'?'Role':'@'+row.username;
    return `<tr data-farm-subject="${esc(key)}"><th scope="row"><strong>${esc(row.name)}</strong><small>${esc(handle)}</small></th>
        ${pills.join('')}<td><button type="button" data-farm-save ${saving?'disabled':''}>${row.type==='ROLE'?'Apply to role':'Save'}</button></td></tr>`;
}

function stageFarmSelection(state,input) {
    const tr=input.closest('tr[data-farm-subject]');
    if (!tr || !state.current() || input.type!=='checkbox') return;
    state.drafts.set(tr.dataset.farmSubject,[...tr.querySelectorAll('input:checked')].map(node=>node.value));
}

function dispatchFarmDirectoryButton(state,button) {
    if (!button || !state.current()) return;
    if (button.hasAttribute('data-farm-save')) {
        const key=button.closest('tr').dataset.farmSubject;
        const row=state.rows.find(item=>item.type+':'+item.username===key);
        if (row) void saveFarmDirectoryAccess(state,row,key);
    }
}

async function saveFarmDirectoryAccess(state,row,key) {
    if (state.pending.has(key)) return;
    const farms=state.drafts.get(key) || row.allowed_farms;
    if (!farms.length) {state.status.textContent='Select at least one farm.';return;}
    state.pending.add(key);
    state.status.textContent='Saving farm access…';
    paintFarmDirectory(state);
    try {
        const receipt=await submitBloomscapesCommand('farm-access',{
            username:row.username,subjectType:row.type,farms,defaultFarm:farms.includes(row.default_farm)?row.default_farm:farms[0]
        });
        if (!state.current()) return;
        if (receipt?.ok!==true || receipt.subject!==row.username || receipt.subject_type!==row.type ||
            !Array.isArray(receipt.allowed_farms) || !receipt.allowed_farms.includes(receipt.default_farm) || !(receipt.affected>0)) {
            throw new Error('Farm access was not confirmed.');
        }
        for (const item of state.rows) {
            if (item===row || row.type==='ROLE' && item.role===row.username) {
                Object.assign(item,{allowed_farms:receipt.allowed_farms,default_farm:receipt.default_farm});
            }
        }
        state.drafts.delete(key);
        invalidateScopedSecondarySnapshots('directory:');
        invalidateScopedSecondarySnapshots('picker-users:');
        state.status.textContent='Farm access saved for '+row.name+'.';
        showToast('Farm access',state.status.textContent);
    } catch(error) {if (state.current()) state.status.textContent=error.message;}
    finally {state.pending.delete(key);if (state.current()) paintFarmDirectory(state);}
}
/** Mount the chosen farm administration panel and return its lifecycle owner.
 * @param {Element|Document} root
 * @param {string} selected
 * @returns {object}
 */
function mountBloomscapesFarmWorkspace(root,selected) {
    if (['user-role-access','user-controls'].includes(selected)) {
        root.dataset.nativeFarmWorkspace='true';
        root.dataset.owner=getSupabaseReadIdentityScope();
        root.dataset.selected=selected;
        return mountBloomscapesUserDirectory(root);
    }
    root.replaceChildren();
    root.dataset.nativeFarmWorkspace='true';
    root.dataset.owner=getSupabaseReadIdentityScope();
    root.dataset.selected=selected;
    const title=root.appendChild(document.createElement('h2'));
    title.textContent='Company Directory';
    const back=root.appendChild(document.createElement('button'));
    back.textContent='All tables';
    back.addEventListener('click',()=>openManagerTableManagement(''));
    if (selected==='company-directory') {
        const contacts=root.appendChild(document.createElement('button'));
        contacts.textContent='Company contacts, blocks & production codes';
        contacts.addEventListener('click',()=>openBloomscapesCompanyContacts());
        if (stagingScheduleRouteGrant('prod-schedule')) root.append(document.createElement('staging-master-lookups'));
    }
    void mountBloomscapesFarmAccessEditor(root,selected);
    return {destroy:()=>root.replaceChildren()};
}

function openBloomscapesCompanyContacts() {
    managerTableManagementDirectOpen=true;
    try { setHomeTab(MANAGER_COMPANY_DIRECTORY_VIEW); }
    finally { managerTableManagementDirectOpen=false; }
}
/** Resolve the farm administration workspace for the active navigation tab. @param {string} tab @returns {string} */
function bloomscapesFarmWorkspaceSelection(tab=activeHomeTab) {
    if (currentUser!=='dylan_collyge') return '';
    if (tab===MANAGER_ACCESS_CONTROL_VIEW) return 'user-role-access';
    return tab===MANAGER_TABLE_MANAGEMENT_VIEW && ['user-role-access','user-controls','company-directory'].includes(managerTableManagementSelection)
        ? managerTableManagementSelection : '';
}
/** Check whether the mounted workspace belongs to the selected account and panel. @param {Element} container @returns {boolean} */
function keepBloomscapesFarmWorkspace(container) {
    const root=container.querySelector('[data-native-farm-workspace]');
    return !!root && root.dataset.owner===getSupabaseReadIdentityScope()
        && root.dataset.selected===bloomscapesFarmWorkspaceSelection();
}
