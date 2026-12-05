const intercoFarms = new Map([[10,'10-PH'],[20,'20-TX'],[40,'40-NC'],[60,'60-HL']]);
const intercoLanes = [60,40,20].flatMap(id => [[id,10],[10,id]]);
let mountedIntercoWorkspace;

/** @param {object[]} orders Loaded PO headers. @param {string} lane Directional farm pair. @returns {object[]} Matching headers. */
function filterIntercoOrders(orders, lane) {
    return orders.filter(order => lane === [order.seller_warehouseid, order.buyer_warehouseid].join('/'));
}

function intercoWorkspaceMarkup() {
    const options = intercoLanes.map(([from,to]) => '<option value="' + from + '/' + to + '">' + intercoFarms.get(from)
        + ' → ' + intercoFarms.get(to) + '</option>').join('');
    return '<div class="p-4 space-y-4"><h2 class="text-xl font-bold">Intercompany PO</h2>'
        + '<label>Supplier → Buyer <select class="input-field" data-interco-lane>' + options + '</select></label>'
        + '<p role="status" data-interco-status></p><div data-interco-orders></div><button type="button" data-interco-next hidden>More purchase orders</button>'
        + '<section data-interco-detail></section></div>';
}

function intercoOrderMarkup(order, escape) {
    return '<button type="button" class="rounded border px-3 py-2 mr-2 mb-2" data-po="' + escape(order.po_id)
        + '">' + escape(order.po_number) + '</button>';
}

function paintIntercoOrderPage(state) {
    const {host, lane, escape, orders, nextOffset} = state;
    const rows = filterIntercoOrders(orders, lane.value);
    host.querySelector('[data-interco-orders]').innerHTML = rows.map(row => intercoOrderMarkup(row, escape)).join('')
        || '<p>No purchase orders for this lane in the loaded pages.</p>';
    host.querySelector('[data-interco-next]').hidden = nextOffset == null;
}

async function readIntercoOrderPage(state, offset) {
    if (state.reading) return;
    state.reading = true;
    try {
        const page = await state.api.readOrders({offset, signal:state.signal});
        if (!state.current()) return;
        state.orders = offset ? [...state.orders, ...page.rows] : page.rows;
        state.nextOffset = page.nextOffset;
        paintIntercoOrderPage(state);
    } finally {
        state.reading = false;
    }
}

async function readIntercoPages(read, filters, signal) {
    const rows = [];
    let offset = 0;
    let allNetwork = true;
    while (offset !== null) {
        const page = await read({...filters, offset, signal});
        rows.push(...page.rows);
        offset = page.nextOffset;
        allNetwork &&= page.source === 'network';
    }
    return {rows, allNetwork};
}

function intercoLineMarkup(line, escape, writable) {
    const code = escape(line.itemcode) + ' · ' + escape(line.lotcode);
    const id = escape(line.po_line_id);
    const actions = writable ? '<button type="button" data-action="staging" data-key="' + id + '">Replenishment</button> '
        + '<button type="button" data-action="ship" data-key="' + id + '">Ship Load</button> '
        + '<button type="button" data-action="move" data-key="' + id + '">Move to Season .X</button>' : '';
    return '<li class="space-x-2"><strong>' + code + '</strong> · Ordered ' + line.ordered_qty + ' ' + actions + '</li>';
}

function intercoShipmentMarkup(shipment, escape, writable) {
    const text = escape(shipment.shipped_at ?? shipment.shipment_id);
    const action = writable && !shipment.received_at ? ' <button type="button" data-action="receive" data-key="'
        + escape(shipment.shipment_id) + '">Receive Shipment</button>' : '';
    return '<li>' + text + (shipment.received_at ? ' · Received' : ' · In Transit') + action + '</li>';
}

function paintIntercoDetail(state, detail) {
    const {escape, section} = state;
    const drift = detail.reconciliation.reduce((sum, row) => sum + (Number(row.drift_units) || 0), 0);
    const pending = detail.reconciliation.some(row => row.drift_units == null);
    section.innerHTML = '<h3 class="text-lg font-bold">' + escape(detail.order.po_number) + '</h3>'
        + (drift ? '<p role="alert">Inventory reconciliation variance · ' + drift + ' units</p>' : '')
        + (pending || !detail.reconciled ? '<p>Inventory reconciliation pending.</p>' : '')
        + (detail.writable ? '' : '<p>Showing saved purchase-order data.</p>')
        + '<h4>PO Lines</h4><ul>' + detail.lines.map(line => intercoLineMarkup(line, escape, detail.writable)).join('') + '</ul>'
        + '<h4>Shipments</h4><ul>' + detail.shipments.map(row => intercoShipmentMarkup(row, escape, detail.writable)).join('') + '</ul>'
        + '<section data-interco-staging></section>';
}

async function readIntercoShipmentDetails(api, shipment, signal) {
    const results = await Promise.allSettled([
        readIntercoPages(api.readShipmentLines,{shipment_id:shipment.shipment_id},signal),
        readIntercoPages(api.readReconciliation,{shipment_id:shipment.shipment_id},signal),
    ]);
    const [lines, reconciliation] = results;
    if (lines.status !== 'fulfilled') throw lines.reason;
    return {lines:lines.value, reconciliation:reconciliation.value};
}

async function showIntercoOrder(state, order, generation = ++state.generation) {
    const {api, signal} = state;
    const filters = {po_id:order.po_id};
    const [lines, shipments] = await Promise.all([
        readIntercoPages(api.readOrderLines,filters,signal), readIntercoPages(api.readShipments,filters,signal),
    ]);
    const loaded = [];
    for (const shipment of shipments.rows) {
        if (!state.current() || generation !== state.generation) return;
        loaded.push(await readIntercoShipmentDetails(api,shipment,signal));
    }
    if (!state.current() || generation !== state.generation) return;
    state.detail = {
        order, lines:lines.rows, shipments:shipments.rows, shipmentLines:loaded.flatMap(entry => entry.lines.rows),
        reconciliation:loaded.flatMap(entry => entry.reconciliation?.rows ?? []),
        writable:lines.allNetwork && shipments.allNetwork && loaded.every(entry => entry.lines.allNetwork),
        reconciled:loaded.every(entry => entry.reconciliation?.allNetwork),
    };
    paintIntercoDetail(state, state.detail);
}

async function getIntercoActionContext(state, detail) {
    const {seller_warehouseid, buyer_warehouseid} = detail.order;
    const [seller,buyer] = await Promise.all([state.readFarm(intercoFarms.get(seller_warehouseid)),state.readFarm(intercoFarms.get(buyer_warehouseid))]);
    return {...detail, seller, buyer};
}

async function prepareIntercoModalLines(state, kind, key, detail) {
    const incoming = kind === 'receive' ? detail.shipmentLines.filter(row => row.shipment_id === key && row.received_good == null && row.rejected == null) : [];
    const lines = kind === 'receive' ? incoming.map(row => detail.lines.find(line => line.po_line_id === row.po_line_id))
        : detail.lines.filter(row => row.po_line_id === key);
    if (!lines.length || lines.some(line => !line)) throw new Error('The exact purchase order lines are unavailable.');
    return Promise.all(lines.map(async (line, index) => {
        const page = kind === 'move' ? null : await state.schedule.readSchedule(detail.order.buyer_warehouseid,
            {schedLineId:line.planting_schedule_line, signal:state.signal});
        const schedule = page?.source === 'network' ? page.rows.find(row => row.sched_line_id === line.planting_schedule_line) : null;
        return {...incoming[index], ...intercoCommandLine(line, detail, schedule)};
    }));
}

function intercoOrderStopLines({order,seller,buyer}) {
    const scope = (snapshot, warehouseid) => snapshot.soc.map(row => ({...cropDemandSourceRow(row), warehouseid}));
    return [...scope(seller,order.seller_warehouseid),...scope(buyer,order.buyer_warehouseid)];
}

async function dispatchIntercoWorkspaceAction(state, kind, key) {
    const selected = state.detail;
    if (!selected?.writable || state.busy) return;
    state.busy = true;
    const current = () => state.current() && state.detail === selected;
    try {
        const detail = await getIntercoActionContext(state, selected);
        if (!current()) return;
        if (kind === 'staging') return await showIntercoStaging(state, detail, key, current);
        const lines = await prepareIntercoModalLines(state,kind,key,detail);
        if (!current()) return;
        const orders = kind === 'move' ? intercoOrderStopLines(detail) : undefined;
        if (kind === 'move') validateIntercoSeasonX(lines[0],orders);
        openIntercoPoAction({kind,lines,orders,poId:detail.order.po_id,shipmentId:key}, {
            host:state.section, port:state.port, escape:state.escape, isCurrent:current,
            onReceipt: () => {
                selected.writable = false;
                paintIntercoDetail(state,selected);
                state.status.textContent = 'Confirmed.';
                void runIntercoWorkspace(state, () => showIntercoOrder(state,detail.order), true);
            },
        });
    } finally {
        state.busy = false;
    }
}

async function showIntercoStaging(state, detail, key, current) {
    const itemcode = detail.lines.find(row => row.po_line_id === key)?.itemcode;
    if (!itemcode) return;
    const rows = await state.api.calculateReplenishment({p_warehouseid:detail.order.seller_warehouseid,p_itemcode:itemcode},
        {signal:state.signal});
    if (!Array.isArray(rows)) throw new Error('Staging replenishment is unavailable.');
    if (current()) state.section.querySelector('[data-interco-staging]').innerHTML
        = renderIntercoReplenishment(intercoReplenishmentModel(rows,detail,itemcode,state.today()),state.escape);
}

async function runIntercoWorkspace(state, work, confirmed = false) {
    if (!state.current() || state.section.querySelector('dialog[open]')) return;
    if (!confirmed) state.status.textContent = '';
    try {
        await work();
    } catch (error) {
        if (state.current()) state.status.textContent = (confirmed ? 'Confirmed. Refresh failed. ' : '') + error.message;
    }
}

function bindIntercoWorkspace(state) {
    const {host, section, lane} = state;
    lane.onchange = () => {
        state.generation++;
        state.detail = null;
        state.status.textContent = '';
        section.replaceChildren();
        paintIntercoOrderPage(state);
    };
    host.onclick = event => {
        const button = event.target.closest('button');
        if (!button || !state.current()) return;
        const {po, action, key} = button.dataset;
        const order = po && filterIntercoOrders(state.orders,lane.value).find(header => header.po_id === po);
        if (order) void runIntercoWorkspace(state, () => showIntercoOrder(state,order));
        if (action) void runIntercoWorkspace(state, () => dispatchIntercoWorkspaceAction(state,action,key));
        if (button.hasAttribute('data-interco-next') && state.nextOffset != null)
            void runIntercoWorkspace(state, () => readIntercoOrderPage(state,state.nextOffset));
    };
}

/** @param {string} view Active shell view. @param {object} context Scoped commands, authorization and farm snapshots.
 * @returns {boolean} Whether this workspace owns the view. */
function renderIntercoPoWorkspace(view, context) {
    if (mountedIntercoWorkspace && (view !== 'interco-po' || !mountedIntercoWorkspace.current())) {
        mountedIntercoWorkspace.controller.abort();
        mountedIntercoWorkspace.host.replaceChildren();
        mountedIntercoWorkspace.host.onclick = null;
        mountedIntercoWorkspace = null;
    }
    if (view !== 'interco-po') return false;
    if (!context?.host || !context.port.readScope()) return true;
    if (mountedIntercoWorkspace) return true;
    const {host,port} = context;
    host.innerHTML = intercoWorkspaceMarkup();
    const controller = new AbortController();
    const state = {...context, controller, signal:controller.signal, orders:[], generation:0, nextOffset:null,
        current: () => Boolean(port.readScope()) && !controller.signal.aborted,
        api:createIntercoPoApi(port), schedule:createProdScheduleApi(port), lane:host.querySelector('select'),
        status:host.querySelector('[data-interco-status]'), section:host.querySelector('[data-interco-detail]')};
    mountedIntercoWorkspace = state;
    bindIntercoWorkspace(state);
    void runIntercoWorkspace(state, () => readIntercoOrderPage(state,0));
    return true;
}
