const stagingMasterDivisions = Object.freeze([[10,'10-PH'],[20,'20-TX'],[40,'40-NC'],[60,'60-HL']]);

const stagingCustomerLookup = Object.freeze({
    key:'ph_customer_consignee_sales_reps', title:'Schedule Customer Assignments', division:true,
    fields:[['desigcust','Designated Customer'],['schedule_aliases','Schedule Aliases'],['salesrepid','Sales Rep ID'],
        ['salesrepname','Sales Rep Name'],['rep_override_locked','Rep Override Locked']]
});

const stagingBedsLookup = Object.freeze({
    key:'ph_company_directory_beds', title:'Beds', division:true,
    fields:[['blockalpha','Block'],['blocknumber','Block Number'],['house_zone','House Zone'],
        ['house_count','House Count'],['house_orientation','Orientation'],['permanent_shade','Permanent Shade'],
        ['exposure_code','Exposure'],['drainage_flood_risk','Drainage / Flood Risk'],['half_beds','Half Beds'],['full_beds','Full Beds']]
});

/** @param {object[]} rows Provisional schedule rows for the current page.
 * @returns {Map} Counts per unmatched shorthand. */
function groupStagingProvisionalAliases(rows) {
    const aliases = new Map();
    for (const row of rows) {
        const tag = row.customer_schedule_alias;
        if (row.alias_mapped === false && tag) aliases.set(tag,(aliases.get(tag) || 0) + 1);
    }
    return aliases;
}

const shiftedContainerDonors = Object.freeze([
    '#1/S','#1DP/S','#2/S','#2DP/S','#3/S','#3DP/S','#5/S','#5DP/S','#7/S','#7DP/S','#10/S','#15/S','8/S','QT/S'
]);

const stagingNurseryLookups = Object.freeze([
    {key:'ph_nursery_items_cpb',title:'CPB Spacing Tiers',division:true,fields:[
        ['itemcode','Item Code'],['contsize','Container'],['cpb_standard','Standard'],['cpb_tight_c','Tight (C)'],
        ['cpb_wide_w','Wide (W)'],['cpb_very_wide_vw','Very Wide (VW)'],['cpb_very_close_vc','Very Close (VC)'],['cpb_after_spread','After Spread']
    ]},
    {key:'gnc_00_core_shift_cull_factors',title:'.Y Shift Cull Factors',division:true,fields:[
        ['donor_contsize','Donor'],['target_contsize','Target'],['plant_method','Plant Method'],['cull_factor_pct','Cull Factor %']
    ]},
    {key:'gnc_00_core_plt_grp_dates',title:'PltDate-PltGrp',division:true,fields:[
        ['production_year','Production Year'],['planting_group_code','Planting Group'],['target_plant_date','Plant Date'],['csv_sub_code','CSV Sub Code']
    ]},
    {key:'gnc_00_core_container_calcs',title:'Container Calcs',fields:[
        ['contsize','Container'],['variant_no','Variant'],['description','Description'],['direct_ccy','Direct CCY'],
        ...shiftedContainerDonors.map(donor=>['shift_ccy_by_donor.'+donor,donor])
    ]},
    {key:'gnc_00_core_item_demand_weights',title:'DDC Demand Weights',division:true,fields:[
        ['itemcode','Item Code'],['monthly_5yr_avg','Monthly 5-Year Average'],['window_shares','Demand Window Shares']
    ]}
]);

/** @param {object} row Master lookup record. @param {string} field Approved display field.
 * @returns {unknown} Scalar or nested donor cell. */
function stagingLookupValue(row,field) {
    const [key,child] = field.split('.');
    const value = child ? row[key]?.[child] : row[key];
    return value === '#DIV/0!' || typeof value === 'number' && !Number.isFinite(value) ? null : value;
}

const stagingMasterIdentity = {
    ph_customer_consignee_sales_reps: ['warehouseid','source_key'],
    ph_company_directory_beds: ['warehouse_id','location_code'],
    ph_nursery_items_cpb: ['warehouseid','itemcode'],
    gnc_00_core_shift_cull_factors: ['warehouseid','donor_contsize','target_contsize','plant_method'],
    gnc_00_core_plt_grp_dates: ['warehouseid','production_year','planting_group_code'],
    gnc_00_core_container_calcs: ['contsize','variant_no'],
    gnc_00_core_item_demand_weights: ['warehouseid','itemcode','source_revision']
};
const stagingMasterArrays = new Map([['window_shares',4],['monthly_5yr_avg',12]]);

function stagingMasterNumber(field) {
    return field.startsWith('cpb_') || field.startsWith('shift_ccy_by_donor.') ||
        ['house_count','half_beds','full_beds','cull_factor_pct','direct_ccy'].includes(field);
}

function stagingMasterEditorFields(lookup) {
    return lookup.fields.filter(([field])=>!stagingMasterIdentity[lookup.key].includes(field) && field !== 'csv_sub_code');
}

function stagingMasterField([field,label],row) {
    const value = stagingLookupValue(row,field);
    const text = esc(String(value ?? ''));
    if (field === 'rep_override_locked') return '<label><input type="checkbox" name="'+field+'" '+(value ? 'checked' : '')+'> '+label+'</label>';
    if (field === 'house_orientation') {
        return '<label>'+label+' <select name="'+field+'">'+['','N/S','E/W'].map(option=>
            '<option value="'+option+'" '+(option === value ? 'selected' : '')+'>'+(option || '—')+'</option>').join('')+'</select></label>';
    }
    if (field === 'schedule_aliases' || stagingMasterArrays.has(field)) {
        const separator = field === 'schedule_aliases' ? '\n' : ', ';
        return '<label>'+label+' <textarea name="'+field+'" rows="2">'+esc((value ?? []).join(separator))+'</textarea></label>';
    }
    const type = field === 'target_plant_date' ? 'date' : stagingMasterNumber(field) ? 'number' : 'text';
    return '<label>'+label+' <input type="'+type+'" name="'+field+'" value="'+text+'" '+(type === 'number' ? 'step="any"' : '')+'></label>';
}

/** @param {number} year Schedule production year. @param {string} date ISO plant date.
 * @returns {string} Server-format CSV code preview. */
function previewStagingPlantCode(year,date) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    return match && Number.isInteger(year) ? String(year).slice(-2)+'.'+match[2]+match[3]+match[1].slice(-2) : '';
}

function parseStagingField(field,input) {
    if (input.type === 'checkbox') return input.checked;
    const raw = input.value.trim();
    if (field === 'schedule_aliases') return raw.split(/\r?\n/).map(alias=>alias.trim()).filter(Boolean);
    if (stagingMasterArrays.has(field)) {
        const parts = raw.split(',').map(part=>part.trim());
        if (parts.length !== stagingMasterArrays.get(field) || parts.some(part=>!part || !Number.isFinite(Number(part)))) {
            throw new Error('Enter '+stagingMasterArrays.get(field)+' comma-separated numbers.');
        }
        return parts.map(Number);
    }
    return raw && stagingMasterNumber(field) ? Number(raw) : raw || null;
}

function collectStagingMasterPatch(form,lookup,row) {
    const patch = {}, donors = {...row.shift_ccy_by_donor};
    for (const [field] of stagingMasterEditorFields(lookup)) {
        const input = form.elements.namedItem(field);
        if (input.disabled) continue;
        const value = parseStagingField(field,input);
        if (JSON.stringify(value) === JSON.stringify(stagingLookupValue(row,field) ?? null)) continue;
        if (field.startsWith('shift_ccy_by_donor.')) {
            donors[field.slice('shift_ccy_by_donor.'.length)] = value;
            patch.shift_ccy_by_donor = donors;
        } else patch[field] = value;
    }
    return patch;
}

function stageLookupEditorForm(dialog,lookup,row) {
    const title = lookup.title;
    const keys = stagingMasterIdentity[lookup.key].map(key=>esc(String(row[key] ?? ''))).join(' · ');
    const fields = stagingMasterEditorFields(lookup).map(field=>stagingMasterField(field,row)).join('');
    dialog.innerHTML = '<form class="schedule-master-form"><h3>Edit '+title+'</h3><p>'+keys+'</p>'+
        '<div class="schedule-master-controls">'+fields+'</div>'+
        (lookup.key === 'gnc_00_core_plt_grp_dates' ? '<p>CSV Sub Code <output data-staging-date-preview></output></p>' : '')+
        '<p role="status"></p><button type="submit">Save</button> <button type="button" data-secondary-back>Cancel</button></form>';
    const form = dialog.querySelector('form');
    if (row.rep_override_locked) {
        form.elements.salesrepid.disabled = true;
        form.elements.salesrepname.disabled = true;
    }
    const preview = form.querySelector('[data-staging-date-preview]');
    if (preview) {
        const paint = () => { preview.textContent = previewStagingPlantCode(row.production_year,form.elements.target_plant_date.value); };
        form.elements.target_plant_date.oninput = paint;
        paint();
    }
    form.querySelector('[data-secondary-back]').onclick = () => dialog.close();
    return form;
}

/** @param {object} view Current lookup UI state. @param {object} row Exact selected master row.
 * @returns {void} Open the editable fields while retaining the source revision. */
function openStagingMasterEditor(view,row) {
    if (!row?.updated_at || !view.current() || view.saving) return;
    const dialog = view.root.querySelector('[data-staging-master-dialog]');
    const lookup = view.lookups[view.tabs.selectedIndex];
    const form = stageLookupEditorForm(dialog,lookup,row);
    form.onsubmit = event => submitStagingMasterEditor(view,lookup,row,dialog,form,event);
    dialog.showModal();
}

function submitStagingMasterEditor(view,lookup,row,dialog,form,event) {
    event.preventDefault();
    const status = form.querySelector('[role=status]');
    try {
        const patch = collectStagingMasterPatch(form,lookup,row);
        if (!Object.keys(patch).length) { status.textContent = 'No changes to save.'; return; }
        void view.submit(lookup,row,patch,null,form).then(saved=>{ if (saved) dialog.close(); });
    } catch (error) { status.textContent = error.message; }
}

function stageAliasRows(state,row,alias,lineIds) {
    const ids = lineIds ? new Set(lineIds) : null;
    return { ...state, rows:state.rows.map(line => {
        const eligible = line.warehouseid === row.warehouseid && line.row_split_role === 'CUSTOMER_SPLIT'
            && !line.retired_at && !line.planting_completed_at && !line.alias_mapped
            && (ids ? ids.has(line.sched_line_id) : line.customer_schedule_alias === alias);
        return eligible ? { ...line, coverage_source_key:row.source_key, alias_mapped:true,
            customername:row.customername, consigneename:row.consigneename } : line;
    }) };
}

/** @param {object} state Active schedule page. @param {string} relation Master relation.
 * @param {object} row Changed exact row. @param {string} [alias] Requested shorthand.
 * @param {string[]} [lineIds] Server-confirmed bindings.
 * @returns {object} Optimistic canonical schedule projection for loaded rows. */
function applyStagingMasterCascade(state,relation,row,alias,lineIds) {
    const prior = alias ? stageAliasRows(state,row,alias,lineIds) : state;
    return recomputeClientStateAfterMasterEdit(relation,[row],prior);
}

function stagingOptimisticRow(row,patch) {
    const merged = {...row,...patch};
    if (patch.target_plant_date) merged.csv_sub_code = previewStagingPlantCode(row.production_year,patch.target_plant_date);
    if ('salesrepname' in patch) merged.source_row = {...row.source_row,salesrepname:patch.salesrepname};
    return merged;
}

function stageMasterCommand(view,lookup,row,patch,alias) {
    const revision = row.updated_at;
    const input = alias ? {p_warehouseid:row.warehouseid,p_source_key:row.source_key,p_alias:alias,p_expected_updated_at:revision}
        : {p_relation:lookup.key,p_key:Object.fromEntries(stagingMasterIdentity[lookup.key].map(key=>[key,row[key]])),
            p_patch:patch,p_expected_updated_at:revision};
    const fingerprint = JSON.stringify(input);
    if (view.lastOperation?.fingerprint !== fingerprint) view.lastOperation = {fingerprint,id:crypto.randomUUID()};
    const action = alias ? view.api.bindProvisionalCustomerAlias : view.api.saveMasterLookupRow;
    return options => action({p_client_op_id:view.lastOperation.id,...input},options);
}

function publishStagingMasterState(view,state,phase) {
    view.scheduleState = state;
    view.root.dispatchEvent(new CustomEvent('staging-master-cascade',{bubbles:true,detail:{state,phase,owner:view.owner}}));
}

/** @param {object} view Scoped lookup controller. @param {object} lookup Current relation.
 * @param {object} row Current master revision. @param {object} patch Edited fields.
 * @param {?string} alias Selected provisional shorthand. @param {HTMLFormElement} [form] Current editor.
 * @returns {Promise<boolean>} Whether the matching durable save settled. */
async function submitStagingLookupEdit(view,lookup,row,patch,alias,form) {
    if (!view.current() || view.saving || view.flight) return false;
    const status = form?.querySelector('[role=status]') || view.status;
    const button = form?.querySelector('[type=submit]');
    const previous = view.scheduleState;
    const controller = view.writeAbort = new AbortController();
    view.saving = true;
    if (button) button.disabled = true;
    try {
        const optimistic = stagingOptimisticRow(row,patch);
        publishStagingMasterState(view,applyStagingMasterCascade(previous,lookup.key,optimistic,alias),'pending');
        status.textContent = 'Saving…';
        const receipt = await stageMasterCommand(view,lookup,row,patch,alias)({signal:controller.signal});
        if (!view.current()) return false;
        const confirmed = applyStagingMasterCascade(previous,lookup.key,receipt.row,receipt.alias,receipt.sched_line_ids);
        publishStagingMasterState(view,confirmed,'confirmed');
        view.lastOperation = null;
        status.textContent = alias ? 'Bound '+receipt.bound_count+' schedule lines.' : 'Saved.';
        view.pending = true;
        return true;
    } catch (error) {
        if (view.current()) {
            publishStagingMasterState(view,previous,'rollback');
            status.textContent = error.message;
        }
        return false;
    } finally {
        view.saving = false;
        view.writeAbort = null;
        if (button) button.disabled = false;
        if (view.pending && view.current()) { view.pending = false; void view.refresh(); }
    }
}

function getNurseryTableManagementOptions(identity) {
    const authorized=()=>identity===getSupabaseReadIdentityScope() && canViewNurseryCommandTables();
    return {
        nurseryIdentity:identity, nurseryApprovedBy:String(currentUser || 'Reviewer'), nurseryAuthorized:authorized,
        inventory:()=>fullInventory, inventoryReady:()=>getDatasetState('master').rowCompleteness==='complete',
        inventoryRevision:()=>getDatasetLoadSignature('master')+':'+resolvedViewStateEpoch,
        onBunchNoteSaved:(row,decision)=>{
            const uid=String(row?.unique_id || row?.UNIQUE_ID || '');
            const live=!row?.synthetic && fullInventory.find(item=>String(item.unique_id || item.UNIQUE_ID || '')===uid);
            if (live) live.approved_bunch_note=decision?.notes || '';
            invalidateDriveResolvedCardState();
        },
        onBunchNoteError:message=>showToast('Bunch Note save failed',message,true),
        nurserySendPdf:async (payload,commandId)=>{
            if (!authorized()) throw new Error('NURSERY_ACCESS_DENIED');
            const result=await postAppFunctionJson(APP_API_FUNCTION_URL,
                {action:'bunch_note',operation:'nursery_pdf',payload,commandId},{timeoutMs:45000,idempotencyKey:commandId});
            if (identity!==getSupabaseReadIdentityScope()) throw staleSupabaseReadScopeError();
            if (!result?.ok) throw new Error(result?.message || 'PDF email was not queued.');
            return result.data;
        },
        nurseryRequest:createBloomscapesNurseryTransport(identity)
    };
}

/** @param {HTMLElement} root Existing customer mapping editor host.
 * @returns {void} Mounts the mapping editor and scoped schedule lookup. */
function mountCustomerRepMappingView(root) {
    if (!root || !canManageCustomerRepMappings()) { destroyCustomerRepMappingView(); return; }
    const identity = getSupabaseReadIdentityScope();
    if (customerRepMappingView && customerRepMappingView.root === root && customerRepMappingView.identity === identity) return;
    destroyCustomerRepMappingView();
    if (!window.GncDatabase?.mountCustomerRepMapping) { root.textContent = 'Mapping editor is unavailable. Reload the app to update it.'; return; }
    const destroy = window.GncDatabase.mountCustomerRepMapping(root,
        createManagerExcelTransport(root, (payload, signal) => postAppFunctionJson(APP_API_FUNCTION_URL, payload, {signal, timeoutMs:30000, label:'Customer mapping'})),
        () => {
            requestModalCustomerOptionsCacheKey = '';
            requestExistingFolderGroupsCacheKey = '';
            void ensureDatasetLoaded('customerRepMap', 'full', {force:true}).catch(error => showToast('Mapping Saved', 'Refresh Request options before submitting: ' + error.message, true));
        }, identity);
    const lookups = document.createElement('staging-master-lookups');
    lookups.dataset.context = 'customer';
    if (stagingScheduleRouteGrant('prod-schedule')) root.before(lookups);
    customerRepMappingView = {root, identity, destroy:()=>{ lookups.remove(); destroy(); }};
}

/** @param {HTMLElement} root Table Management's retained panel host.
 * @returns {void} Opens the selected table through its existing controller. */
function mountManagerTableManagementPanel(root) {
    if (!root || !canAccessView('managers')) { destroyManagerTableManagement(); return; }
    if (managerTableManagementInstance?.root === root) return;
    if (Object.hasOwn(sheetTabs,managerTableManagementSelection)) {
        destroyManagerTableManagement();
        managerTableManagementInstance={root,identity:getSupabaseReadIdentityScope(),selected:managerTableManagementSelection,
            tableKeys:getManagerTableManagementItems().map(item=>item.id).join('|'),...mountSheetDirectory(root,managerTableManagementSelection)};
        return;
    }
    if (currentUser==='dylan_collyge' && ['user-role-access','user-controls','company-directory'].includes(managerTableManagementSelection)) {
        destroyManagerTableManagement();
        managerTableManagementInstance = {root,identity:getSupabaseReadIdentityScope(),selected:managerTableManagementSelection,
            tableKeys:getManagerTableManagementItems().map(item=>item.id).join('|'),
            ...mountBloomscapesFarmWorkspace(root,managerTableManagementSelection)};
        return;
    }
    if (managerTableManagementSelection === 'action-discrepancy') {
        destroyManagerTableManagement();
        const identity = getSupabaseReadIdentityScope();
        managerTableManagementInstance = {
            root, identity, selected: managerTableManagementSelection,
            tableKeys: getManagerTableManagementItems().map(item => item.id).join('|'),
            ...mountActionDiscrepancies(root, createActionDiscrepancySource(identity), esc)
        };
        return;
    }
    if (canViewNurseryCommandTables()) void ensureDatasetLoaded('master', 'full', {preserveRequestedMode:true}).catch(() => false);
    destroyManagerTableManagement();
    if (!window.GncManagerTableManagement?.mountManagerTableManagement) {
        root.textContent = 'Table Management is unavailable. Reload the app to retry.';
        return;
    }
    mountDefaultManagerTableManagement(root);
}

function mountDefaultManagerTableManagement(root) {
    const identity = getSupabaseReadIdentityScope();
    managerTableManagementInstance = {
        root,
        identity,
        selected: managerTableManagementSelection, tableKeys: getManagerTableManagementItems().map(item => item.id).join('|'),
        ...window.GncManagerTableManagement.mountManagerTableManagement(root, {
            selected: managerTableManagementSelection,
            onSelect: key => openManagerTableManagement(key),
            ...getNurseryTableManagementOptions(identity),
            tables: getManagerTableManagementItems().map(item => item.id),
            request: createManagerExcelTransport(root, async payload => {
                const response = await postAppFunctionJson(APP_API_FUNCTION_URL, payload, { timeoutMs:30000, label:'Table Management' });
                if (!response || response.ok === false) throw new Error(response?.message || response?.error || response?.code || 'Table Management request failed.');
                return response;
            }),
            legacyCoverage: () => renderItemInquiryCoveragePanel(),
            canOpenLegacyDirectory: getManagersToolAccess().canManageCompanyDirectory === true,
            openLegacyDirectory: () => {
                if (!getManagersToolAccess().canManageCompanyDirectory) return false;
                managerTableManagementDirectOpen = true;
                try { return setHomeTab(MANAGER_COMPANY_DIRECTORY_VIEW); }
                finally { managerTableManagementDirectOpen = false; }
            },
            openTable: key => openManagerTableManagement(key)
        })
    };
}
