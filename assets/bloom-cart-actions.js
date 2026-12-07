function clearSelection({ clearBloom = false } = {}) {
    isMultiSelectMode = false;
    document.body.classList.remove('multi-select-mode');
    const retained = clearBloom ? new Set() : getPersistedBloomCartIds();
    for (const domId of selectedItems) {
        if (retained.has(domId)) continue;
        requestSelectionTokens.delete(domId);
        selectedItemSources.delete(domId);
        selectedItems.delete(domId);
    }
    cartPanelOpen = false;
    bloomPickerActionsOpen = false;
    bloomShareMenuOpen = false;
    updateGlobalActionBar();
    refreshCartButtons();
    syncDriveReturnedSelectionToolbar();
}

function clearBloomPickerSelection() {
    clearPersistedBloomCart();
    clearSelection({ clearBloom: true });
    return false;
}

function confirmBloomCartClearAfterEmail(owner, rows) {
    if (owner !== getSupabaseReadIdentityScope()) return;
    const selection = getPersistedBloomCartIds();
    if (rows.some(row => selection.has(row?.DOM_ID))
        && window.confirm('Email sent. Clear the Bloom Picker selection?')) {
        clearBloomPickerSelection();
    }
}

function isCurrentDriveCardOptionsContext(sourceView = '') {
    const explicitSourceView = String(sourceView || '').trim().toLowerCase();
    if (explicitSourceView) return explicitSourceView === 'drive';
    const visibleView = typeof getCurrentVisibleViewId === 'function' ? getCurrentVisibleViewId() : '';
    const currentView = String(firstNonEmptyValue(visibleView, currentPrimaryViewId, '') || '').trim().toLowerCase();
    if (currentView) return currentView === 'drive';
    return String(firstNonEmptyValue(activeDetailSourceView, lastView, '') || '').trim().toLowerCase() === 'drive';
}

function prepareDriveCardOptionsReader(access,userOverride,displayOverride) {
    if (!access || access.isAdmin || isAlwaysDriveCardOptionsUser(userOverride,displayOverride)) return () => true;
    if (!access.isEval && !access.isRepLike) return () => true;
    const actor = firstNonEmptyValue(userOverride,displayOverride,currentUser,currentUserDisplay,'');
    return row => canUserMakeLiveChangesOnRow(actor,row)
        || (!access.isEval && isWarehouseAssignedDriveCardForCurrentUser(row,userOverride,displayOverride));
}

function canCurrentUserUseDriveCardOptions(item=null,sourceView='drive',roleOverride='',userOverride='',displayOverride='') {
    if (String(sourceView || '').trim().toLowerCase() !== 'drive') return true;
    if (isBloomscapesDriveTour()) return false;
    const access = getRoleAccessState(roleOverride,userOverride);
    return prepareDriveCardOptionsReader(access,userOverride,displayOverride)(item);
}

function prepareDriveWorkflowSelection(access,userOverride='',displayOverride='') {
    if (isBloomscapesDriveTour() || canUseFullDriveBloomPickerWorkflow(userOverride,displayOverride)) return () => true;
    if (access?.isRep && !access.isCsr) return () => false;
    if (access?.isRepLike && canUseDriveQuickRequest()) return () => true;
    return prepareDriveCardOptionsReader(access,userOverride,displayOverride);
}

function canCurrentUserSelectDriveWorkflowRow(item=null,sourceView='drive',roleOverride='',userOverride='',displayOverride='') {
    if (String(sourceView || '').trim().toLowerCase() !== 'drive') return true;
    const access = getRoleAccessState(roleOverride,userOverride);
    return prepareDriveWorkflowSelection(access,userOverride,displayOverride)(item);
}

function prepareBloomPickerEligibility(sourceView='') {
    const access=getRoleAccessState();
    const view=String(sourceView || '').trim().toLowerCase();
    const isDriveContext=view==='drive-bloom' || isCurrentDriveCardOptionsContext(view);
    return {access,driveSelect:isDriveContext ? prepareDriveWorkflowSelection(access) : null,
        foremanDrive:!access.isForeman || canAccessView('drive')};
}

function canAddItemToBloomPicker(item=null,sourceView='',eligibility=null) {
    if (!item || !canUseCartInventoryActions([item])) return false;
    const {access,driveSelect,foremanDrive}=eligibility || prepareBloomPickerEligibility(sourceView);
    if (driveSelect && !driveSelect(item)) {
        const canRepAddBloomPickerRow=!!(access && access.isRep && !access.isCsr && isBloomPickerEligibleItem(item));
        if (!canRepAddBloomPickerRow) return false;
    }
    if (access.isForeman) return foremanDrive && hasPriorityColumnData(item);
    return true;
}

function canToggleBloomSelectionOn(domId, sourceView) {
    const item = findItemByDomId(domId);
    const fromBloom = sourceView === 'drive-bloom';
    if ((fromBloom || isCurrentDriveCardOptionsContext(sourceView)) && !canCurrentUserSelectDriveWorkflowRow(item, 'drive')
        && !(fromBloom && canAddItemToBloomPicker(item, 'drive-bloom'))) {
        showToast('View Only', 'This Drive Mode row is not available for your workflows.', true);
        return false;
    }
    if (!getRoleAccessState().isForeman || canAddItemToBloomPicker(item, sourceView)) return true;
    showToast('Restricted', 'Foreman users can add priority Drive Mode rows to Take Back.', true);
    return false;
}

function toggleGlobalItem(domId, isChecked = null, sourceView = '') {
    const id = String(domId || '').trim();
    if (!id) return;
    if (id.startsWith('hl-order:')) {
        if (isChecked !== true) void removeHlDraftRow(id.slice(9));
        return;
    }
    restoreBloomCartSelection();
    const source = String(sourceView || '').trim().toLowerCase();
    const hadItem = selectedItems.has(id);
    const wantsAdd = isChecked === null ? !hadItem : !!isChecked;
    if (wantsAdd && !canToggleBloomSelectionOn(id, source)) return;
    if (wantsAdd) {
        selectedItems.add(id);
        selectedItemSources.set(id, source);
    } else {
        selectedItems.delete(id);
        selectedItemSources.delete(id);
    }
    if (hadItem === wantsAdd) return;
    if (wantsAdd) requestSelectionTokens.set(id, createStableClientBatchId());
    else requestSelectionTokens.delete(id);
    persistBloomCartSelection([id], !wantsAdd);
    if (!selectedItems.size) {
        cartPanelOpen = false;
        bloomPickerActionsOpen = false;
        bloomShareMenuOpen = false;
    }
    updateGlobalActionBar();
    refreshCartButtons(id);
    syncDriveReturnedSelectionToolbar();
    const count = selectedItems.size;
    const rows = `${count} row${count === 1 ? '' : 's'}`;
    if (wantsAdd) showToast('Added To Bloom Picker', `${rows} in Bloom Picker.`);
    else showToast('Removed', `${rows} left in Bloom Picker.`);
}

function initializeCartUi() {
    if (cartUiObserver) {
        cartUiObserver.disconnect();
        cartUiObserver = null;
    }
    bindBloomCartLifecycle();
    restoreBloomCartSelection();
    scheduleCartUiRefresh();
}

function canReclassBloomSelection(items) {
    const access = getBloomscapesReclassAccess();
    return hasBloomscapesReclassScope(access) && Boolean(items.length) && items.length === selectedItems.size
        && items.every(row => canShowBloomscapesReclassRow(row,access));
}

function openBloomSelectionReclass() {
    const items = getCartSelectedItems();
    if (!canReclassBloomSelection(items)) return false;
    if (items.length === 1) return openBloomReclassRow(items[0],items);
    showBloomReclassChoices(items);
    return false;
}

function openBloomReclassRow(row,items) {
    const uid = row.UNIQUE_ID || row.unique_id;
    return openArgosInventoryTransactionModal(uid,'reclass','drive',{inquiryRow:row,inquiryRows:items});
}

function showBloomReclassChoices(items) {
    const dialog = document.createElement('dialog');
    dialog.className = 'queue-reclass-row-picker';
    dialog.innerHTML = '<h3>Choose a row to reclass</h3><section></section><button type="button">Cancel</button>';
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    const rows = dialog.querySelector('section');
    for (const row of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = [row.ITEMCODE || row.itemcode,row.LOCATIONCODE || row.locationcode,row.LOTCODE || row.lotcode].join(' · ');
        button.onclick = () => {
            dialog.close();
            if (canReclassBloomSelection(items)) openBloomReclassRow(row,items);
        };
        rows.append(button);
    }
    document.body.append(dialog);
    dialog.showModal();
}

/** @param {string} domId Selected row identity. @param {boolean} [inOrder] Whether to refresh the order draft. @returns {string} Visible removal control. */
function buildBloomRemoveControl(domId, inOrder = false) {
    const action = buildFastInvokeAttrs('removeBloomPickerTrayRow', [domId, inOrder], 'Remove row from Bloom Picker');
    return '<button type="button" data-bloom-remove class="min-h-[44px] min-w-[44px] shrink-0 rounded-lg border border-red-200 text-lg text-red-700" '
        + action + '><span aria-hidden="true">&#10005;</span></button>';
}

/** @param {object} item Selected AV row. @returns {string} One order card and its draft inputs. */
function renderBloomOrderInventoryRow(item) {
    const safeDomId = esc(item.DOM_ID);
    const safeDomIdJs = escJsAttrValue(item.DOM_ID);
    const holdOverrideActive = isHoldReleaseOverrideActiveForItem(item);
    const bloomHoldCode = holdOverrideActive ? '' : String(firstNonEmptyValue(item.HOLDSTOPCODE, item.holdstopcode, item.HOLSTOPCODE, item.holstopcode, '') || '').trim();
    const bloomHoldReason = holdOverrideActive ? '' : String(firstNonEmptyValue(item.HOLDSTOPREASON, item.holdstopreason, item.HOLD_STOP_REASON, item.hold_stop_reason, '') || '').trim();
    const bloomHoldHtml = bloomHoldCode || bloomHoldReason
        ? `<div class="app-bloom-picker-hold-status mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900" data-inventory-card-field="holdstopstatus"><span class="font-black uppercase">${bloomHoldCode.includes('S') ? 'STOP' : 'HOLD'}${bloomHoldCode ? ` ${esc(bloomHoldCode)}` : ''}</span>${bloomHoldReason ? `<span class="ml-2" data-inventory-card-field="holdstopreason">${esc(bloomHoldReason)}</span>` : ''}</div>`
        : '';
    const isTree = item.PLANTGROUPCODE && String(item.PLANTGROUPCODE).includes('330_TREES');
    const needsCaliper = isTree && ['#7','#10','#15','#25','#45'].includes(item.CONTSIZE);
    const orderSpec = firstNonEmptyValue(getItemDisplayValue(item, 'SPEC', 'drive'), item.REQ_SPEC, '');
    const orderCaliper = firstNonEmptyValue(getItemDisplayValue(item, 'CALIPER', 'drive'), item.REQ_CALIPER, '');
    const photoEntries = getBloomPickerOrderItemPhotoEntries(item);
    const firstPhoto = photoEntries[0] && photoEntries[0].url ? photoEntries[0].url : '';
    const photoCsv = String(getSharedAppPhotoLinkCsv(item, { includePending: false }) || '').trim();
    const selectedForRequest = bloomPickerRequestRowIds.has(String(item.DOM_ID || '').trim());
    const mediaHtml = firstPhoto
        ? `<button type="button" class="shrink-0 text-center" onclick="event.stopPropagation(); openPhotoModal('${escJsAttrValue(photoCsv || firstPhoto)}','${escJsAttrValue(item.COMMONNAME || 'Bloom Picker Photo')}'); return false;">${buildDeferredCardPhotoImg(getDirectImageUrl(firstPhoto, 'card-corner'), { className: 'h-20 w-20 rounded-xl border border-slate-200 bg-slate-50 object-cover shadow-sm' })}<div class="mt-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[8px] font-black uppercase tracking-[0.12em] text-slate-500">${photoEntries.length} Photo${photoEntries.length === 1 ? '' : 's'}</div></button>`
        : `<button type="button" class="shrink-0 h-20 w-24 rounded-xl border ${selectedForRequest ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-dashed border-blue-200 bg-white text-blue-600'} px-2 text-center text-[9px] font-black uppercase tracking-[0.12em] shadow-sm active:scale-95" onclick="event.stopPropagation(); return toggleBloomPickerOrderRequestRow('${safeDomIdJs}')"><i class="ph-bold ${selectedForRequest ? 'ph-check-circle' : 'ph-camera-plus'} mb-1 block text-lg"></i>${selectedForRequest ? 'Request Added' : 'Request Photo'}</button>`;
    return `<div class="rounded-xl border border-green-100 bg-[#f6fffb] p-4 shadow-sm">
        <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
                <div class="text-sm font-black text-slate-900 leading-tight">${esc(item.COMMONNAME || 'Unknown')}</div>
                <div class="mt-1 text-[11px] font-semibold text-slate-500">${esc(item.CONTSIZE || '-')} | Loc: ${esc(item.LOCATIONCODE || '-')} | Lot: ${esc(item.LOTCODE || '-')}</div>
        <div class="mt-2 flex flex-wrap gap-1.5 text-[9px] font-black uppercase tracking-[0.12em]">${buildInventoryQuantityChipsHtml(item, { compact: true })}${buildInventoryCardFieldChipsHtml(item, { compact: true })}</div>${bloomHoldHtml}
            </div>
            <div class="flex shrink-0 items-start gap-2">
                ${mediaHtml}
                ${buildBloomRemoveControl(item.DOM_ID, true)}
                <div class="hidden rounded-xl border border-slate-200 bg-white px-3 py-2 text-right shadow-sm sm:block"><div class="text-[9px] font-black uppercase tracking-[0.16em] text-slate-400">Item</div><div class="mt-1 text-[11px] font-mono font-bold text-slate-700">${esc(item.ITEMCODE || '-')}</div></div>
            </div>
        </div>
        <div class="mt-3 grid grid-cols-1 gap-2 md:grid-cols-4">
            <div><label class="text-[9px] font-bold text-gray-500 uppercase ml-1">Order Qty</label><input type="number" min="0" step="1" class="bp-item-qty-input w-full p-2 border border-green-200 rounded-md text-sm font-bold focus:border-[#007a4d] focus:outline-none" placeholder="Qty" data-dom-id="${safeDomId}"></div>
            <div><label class="text-[9px] font-bold text-gray-500 uppercase ml-1">Reserve</label><select class="bp-item-reserve-input w-full p-2 border border-green-200 rounded-md text-sm font-bold focus:border-[#007a4d] focus:outline-none" data-dom-id="${safeDomId}"><option value="NO">NO</option><option value="YES">YES</option></select></div>
            <div class="md:col-span-2"><label class="text-[9px] font-bold text-gray-500 uppercase ml-1">Desired Spec</label><input type="text" class="bp-item-spec-input w-full p-2 border border-green-200 rounded-md text-sm focus:border-[#007a4d] focus:outline-none" placeholder="Enter spec or leave blank" data-dom-id="${safeDomId}" value="${escapeQueueNoteText(orderSpec)}"></div>
            ${needsCaliper ? `<div class="md:col-span-2"><label class="text-[9px] font-bold text-gray-500 uppercase ml-1">Desired Caliper</label><input type="text" class="bp-item-caliper-input w-full p-2 border border-green-200 rounded-md text-sm focus:border-[#007a4d] focus:outline-none" placeholder="Enter caliper or leave blank" data-dom-id="${safeDomId}" value="${escapeQueueNoteText(orderCaliper)}"></div>` : ''}
        </div>
    </div>`;
}
