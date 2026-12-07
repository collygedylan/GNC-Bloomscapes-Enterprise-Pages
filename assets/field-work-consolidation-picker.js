/** @param {object} state Mounted consolidation picker. @returns {void} Renders the current filtered options. */
function paintFieldWorkConsolidationOptions(state) {
    const host = state.host;
    paintConsolidationBrowseMode(state);
    if (state.inspector) return paintFieldWorkBedInspector(state);
    const key = JSON.stringify([state.mode,state.path,state.query,state.split,state.inventoryLoading,state.inventoryError]);
    if (state.painted?.items === state.items && state.painted.key === key) return;
    state.painted = {items:state.items,key};
    const {options,groups} = fieldWorkConsolidationPicker(state.items,state);
    host.querySelector('[data-consolidation-action="back"]').hidden = !state.path.length && !state.query.trim();
    host.querySelector('[data-consolidation-path]').textContent = state.query.trim() ? 'Search results' : state.path.join(' \u2192 ');
    state.choices = options;
    const list = host.querySelector('[data-consolidation-options]');
    if (options.length) return paintConsolidationBrowseWindow(list,state,options,groups,key);
    window.GncCardWindow?.destroy(list);
    list.innerHTML = state.inventoryError
        ? '<p role="status">Inventory is temporarily unavailable.</p><button type="button" data-consolidation-action="retry">Retry inventory</button>'
        : state.inventoryLoading ? '<p role="status">Loading Drive Mode inventory\u2026</p>'
            : '<p>No matching inventory.</p>';
}

/** @param {object} state Mounted consolidation picker. @returns {void} Sets the active browse controls. */
function paintConsolidationBrowseMode(state) {
    const {host,inspector,beds,split} = state;
    const active = inspector ? 'beds' : split ? 'split' : 'all';
    for (const button of host.querySelectorAll('.consolidation-controls [data-consolidation-action]')) {
        button.setAttribute('aria-pressed',String(button.dataset.consolidationAction===active));
    }
    beds.host.hidden = !inspector;
    for (const selector of ['[data-consolidation-options]','[data-consolidation-path]','[data-consolidation-mode-label]']) {
        host.querySelector(selector).hidden = Boolean(inspector);
    }
    if (inspector) host.querySelector('[data-consolidation-action="back"]').hidden = true;
}

function paintConsolidationBrowseWindow(list,state,options,groups,key) {
    const index = new Map(options.map((entry,i)=>[entry,i]));
    const render = entry => renderFieldWorkConsolidationChoice(entry,index.get(entry),groups,state);
    if (state.query.trim() && options.length <= 32) {
        window.GncCardWindow?.destroy(list);
        list.innerHTML = options.map(render).join('');
        return;
    }
    if (!renderInventoryCardWindow(list,options,render,{view:'production',
        signature:getDriveListSignature(options,'consolidation',key),estimatedHeight:80,progressive:true})) {
        list.innerHTML = options.map(render).join('');
    }
}

/** @returns {string} The advisor workspace markup. */
function renderFieldWorkConsolidationPanel() {
    return '<div data-module-subview-rail data-consolidation-subview></div><section data-field-work-consolidation><h3>Sales-Year Consolidation / Bed Space Advisor</h3>'
        +'<div data-consolidation-picker>'
        +'<div class="consolidation-controls"><div role="group" aria-label="Location filter">'
        +'<button type="button" data-consolidation-action="split">Split Across 2+ Locations</button>'
        +'<button type="button" data-consolidation-action="all">All Items</button>'
        +'<button type="button" data-consolidation-action="beds">Block Space (A\u2013L)</button></div>'
        +'<label data-consolidation-mode-label>Browse by <select data-consolidation-mode><option value="common">Common Name</option><option value="block">Block / Location</option><option value="card">All Cards</option></select></label></div>'
        +'<button type="button" data-consolidation-action="back" hidden>\u2190 Back</button><p data-consolidation-path></p>'
        +'<div data-consolidation-options></div><div data-bed-inspector hidden></div></div>'
        +'<div data-consolidation-item hidden></div><div data-consolidation-result aria-live="polite"></div></section>';
}
