/** @param {object} row Canonical inventory row. @param {string} key Canonical column. @returns {number|null} Known stock quantity. */
function intercoStock(row, key) {
    const value = canonicalInventoryValue(row, key);
    if (value === '' || value == null) return null;
    const count = Number(value);
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function exactIntercoStock(snapshot, rowId, itemcode) {
    const hit = snapshot.indexes.byId.get(String(rowId ?? ''));
    return (hit?.__physicalInventoryRows ?? [hit]).find(row => row && canonicalInventoryRowUid(row) === String(rowId)
        && canonicalInventoryValue(row, 'ITEMCODE') === itemcode);
}

function intercoBalances(line, shipmentLines) {
    const related = shipmentLines.filter(record => record.po_line_id === line.po_line_id);
    return {
        in_transit_qty: related.reduce((sum, row) => sum + (row.received_good == null && row.rejected == null ? row.shipped_qty : 0), 0),
        received_good_qty: related.reduce((sum, row) => sum + (row.received_good ?? 0), 0),
        rejected_qty: related.reduce((sum, row) => sum + (row.rejected ?? 0), 0),
    };
}

/** @param {object} line Exact PO line. @param {object} detail Scoped order, shipments and farm snapshots.
 * @param {object} [schedule] Exact buying-farm planting schedule. @returns {object} Canonical command inputs. */
function intercoCommandLine(line, detail, schedule) {
    const {order, seller, buyer, shipmentLines} = detail;
    const from = exactIntercoStock(seller, line.seller_row_id, line.itemcode);
    const to = exactIntercoStock(buyer, line.buyer_row_id, line.itemcode);
    return {
        ...line, ...intercoBalances(line, shipmentLines),
        seller_warehouseid: order.seller_warehouseid, buyer_warehouseid: order.buyer_warehouseid,
        supplier_on_hand: intercoStock(from, 'PTRONHAND'), buyer_on_hand: intercoStock(to, 'PTRONHAND'),
        ptrreview: intercoStock(from, 'PTRREVIEW'),
        source: schedule?.source, house_zone: schedule?.house_zone,
        desigitem: schedule?.desigitem, desigcust: schedule?.desigcust,
    };
}

function demandOnIntercoDate(row, itemcode, today, end) {
    if (canonicalInventoryValue(row, 'ITEMCODE') !== itemcode) return 0;
    const day = cropRequestedShipDate(cropDemandSourceRow(row));
    if (!day || day < today || day > end) return 0;
    if (/^(CC|DR|CANCELLED|CANCELED|COMPLETED|SHIPPED)$/i.test(canonicalInventoryValue(row, 'STAGENAME') || '')) return 0;
    const ordered = intercoStock(row, 'QUANTITYORDERED');
    return Math.max(0, (ordered ?? 0) - (intercoStock(row, 'QUANTITYSHIPPED') ?? 0));
}

/** @param {object[]} rows Authorized replenishment projection. @param {object} detail Canonical farm snapshots.
 * @param {string} itemcode Exact item. @param {string} today Nursery local date. @returns {object} Staging and supplier stock with SOC horizons. */
function intercoReplenishmentModel(rows, detail, itemcode, today) {
    const {seller, buyer} = detail;
    const available = (seller.indexes.byItemCode.get(itemcode) ?? []).flatMap(row => row.__physicalInventoryRows ?? [row])
        .filter(row => /^EXP-/.test(itemcode) || canonicalInventoryValue(row, 'INTERCOPO') === 'Y')
        .map(row => intercoStock(row, 'PTRAVAILABLE'));
    const total = days => {
        const end = advanceCropDate(today, days);
        return buyer.soc.reduce((sum, row) => sum + demandOnIntercoDate(row, itemcode, today, end), 0);
    };
    return {rows, available: available.length && !available.includes(null) ? available.reduce((sum, units) => sum + units, 0) : null,
        demand7: total(7), demand14: total(14)};
}

/** @param {object} model Replenishment quantities. @param {Function} escape Escapes display values. @returns {string} Replenishment panel. */
function renderIntercoReplenishment(model, escape) {
    const fmt = value => escape(String(value ?? 'Unknown'));
    const rows = model.rows.map(row => '<li>' + fmt(row.locationcode) + ' · ' + fmt(row.lotcode)
        + ' · Open Can Space ' + fmt(row.open_can_space) + ' · Remaining on PO ' + fmt(row.remaining_po_qty)
        + ' · 7-day location demand ' + fmt(row.demand_7_days) + '</li>');
    return '<h3>7-Day Staging Replenishment</h3><p>Supplier Available ' + fmt(model.available)
        + ' · SOC next 7 days ' + fmt(model.demand7) + ' · SOC next 14 days ' + fmt(model.demand14) + '</p>'
        + (rows.length ? '<ul>' + rows.join('') + '</ul>' : '<p>No verified staging capacity for this item and lane.</p>');
}

function intercoModalFields(kind, lines, escape) {
    return lines.map((line, index) => {
        const label = '<strong>' + escape(line.itemcode) + ' · ' + escape(line.lotcode) + '</strong>';
        if (kind === 'move') return label + '<p>Move confirmed stock to ' + escape(validateIntercoSeasonX(line)) + '.</p>';
        const summary = '<p>Supplier On Hand ' + line.supplier_on_hand + ' · In Transit ' + line.in_transit_qty
            + ' · Buyer On Hand ' + line.buyer_on_hand + '</p>';
        const fields = kind === 'ship' ? '<label>Ship quantity <input name="ship' + index + '" type="number" min="1" step="1" required></label>'
            : '<p>Shipped ' + line.shipped_qty + '</p><label>Good <input name="good' + index + '" type="number" min="0" step="1" required></label>'
                + '<label>Rejected <input name="reject' + index + '" type="number" min="0" step="1" required></label>';
        return '<fieldset>' + label + summary + fields + '</fieldset>';
    }).join('');
}

function intercoModalCommand(engine, action, form, clientOpId) {
    const {kind, poId, shipmentId, lines} = action;
    if (kind === 'move') return engine.moveToSeasonX({line: lines[0], orders:action.orders, clientOpId});
    const values = new FormData(form);
    const qty = name => Number(values.get(name));
    const changes = lines.map(({po_line_id}, index) => kind === 'ship'
        ? {po_line_id, shipped_qty: qty('ship' + index)}
        : {po_line_id, received_good: qty('good' + index), rejected: qty('reject' + index)});
    return engine[kind]({poId, shipmentId, clientOpId, lines, changes});
}

async function submitIntercoModal(event, state) {
    event.preventDefault();
    const {dialog, engine, action, form, isCurrent, onReceipt, status, button} = state;
    if (button.disabled || !isCurrent()) return;
    try {
        const command = state.command ?? intercoModalCommand(engine, action, form, crypto.randomUUID());
        state.command = command;
        form.querySelectorAll('input').forEach(input => {input.readOnly = true;});
        button.disabled = true;
        const receipt = await command.submit();
        if (!isCurrent()) return;
        dialog.close();
        onReceipt(receipt);
    } catch (error) {
        if (isCurrent()) status.textContent = error.message;
    } finally {
        button.disabled = false;
    }
}

/** @param {object} action Exact action and physical PO lines. @param {object} context Scoped API port and receipt callback.
 * @returns {HTMLElement} Modal bound to one stable command and its exact receipt. */
function openIntercoPoAction(action, context) {
    const {kind, lines} = action;
    const title = {ship:'Ship Load', receive:'Receive Shipment', move:'Move to Season .X'}[kind];
    const dialog = document.createElement('dialog');
    dialog.className = 'suspend-work-dialog';
    dialog.dataset.fastPressIgnore = '';
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = '<header><h2>' + title + '</h2><button type="button" data-cancel aria-label="Close">×</button></header>'
        + '<form>' + intercoModalFields(kind, lines, context.escape) + '<p role="status"></p><button type="submit">'
        + title + '</button></form>';
    const form = dialog.querySelector('form');
    const button = form.querySelector('button');
    const state = {...context, dialog, form, button, action, engine:createIntercoPoEngine(context.port), status:form.querySelector('p[role]')};
    form.onsubmit = event => void submitIntercoModal(event, state);
    dialog.querySelector('[data-cancel]').onclick = () => {if (!button.disabled) dialog.close();};
    dialog.oncancel = event => {if (button.disabled) event.preventDefault();};
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    context.host.append(dialog);
    dialog.showModal();
    return dialog;
}
