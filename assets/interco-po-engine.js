const SOURCES = new Set(['HL', 'NC', 'TX', 'OK', 'SH']);
const DAY_MS = 86_400_000;

function requirePo(condition, message) {
    if (!condition) throw new RangeError(message);
}

function quantitiesKnown(values) {
    return values.every(value => Number.isSafeInteger(value) && value >= 0);
}

function poLineMetadata(line) {
    const scheduleLine = line.planting_schedule_line ?? line.udr_1;
    requirePo(scheduleLine && (line.udr_1 == null || line.udr_1 === scheduleLine)
        && isExactScheduleDate(line.udd_1)
        && SOURCES.has(line.source) && line.house_zone, 'The PO line requires matching schedule, due date, source and house.');
    return {
        planting_schedule_line: scheduleLine, udr_1: scheduleLine, udd_1: line.udd_1,
        source: line.source, desigitem: line.desigitem ?? null, desigcust: line.desigcust ?? null, house_zone: line.house_zone,
    };
}

function poStock(line) {
    const { supplier_on_hand, buyer_on_hand, in_transit_qty, received_good_qty, rejected_qty, ordered_qty } = line;
    requirePo(quantitiesKnown([supplier_on_hand, buyer_on_hand, in_transit_qty, received_good_qty, rejected_qty, ordered_qty])
        && ordered_qty > 0 && received_good_qty + rejected_qty + in_transit_qty <= ordered_qty,
    'Known supplier, transit, buyer and PO quantities are required.');
    return { ...line, ...poLineMetadata(line) };
}

function withPoBalances(line) {
    return {
        ...line,
        remaining_qty: line.ordered_qty - line.received_good_qty,
        shippable_qty: line.ordered_qty - line.received_good_qty - line.rejected_qty - line.in_transit_qty,
    };
}

/**
 * @param {object} line Current PO quantities, exact inventory references and schedule metadata.
 * @param {number} quantity Units to ship.
 * @returns {object} Optimistic supplier and transit balances for the exact line.
 */
function projectIntercoShipment(line, quantity) {
    const stock = poStock(line);
    const available = withPoBalances(stock).shippable_qty;
    requirePo(stock.seller_row_id && quantitiesKnown([quantity]) && quantity > 0 && quantity <= available
        && quantity <= stock.supplier_on_hand, 'Shipment exceeds exact supplier stock or the unshipped PO quantity.');
    return withPoBalances({
        ...stock, supplier_on_hand: stock.supplier_on_hand - quantity, in_transit_qty: stock.in_transit_qty + quantity,
    });
}

/**
 * @param {object} line Current PO quantities, exact inventory references and schedule metadata.
 * @param {object} received One shipment line with shipped_qty, received_good and rejected.
 * @returns {object} Optimistic transit, buyer and rejection balances for the exact line.
 */
function projectIntercoReceipt(line, { shipped_qty, received_good, rejected }) {
    const stock = poStock(line);
    requirePo(stock.buyer_row_id && quantitiesKnown([shipped_qty, received_good, rejected]) && shipped_qty > 0
        && shipped_qty <= stock.in_transit_qty && received_good + rejected === shipped_qty,
    'Received good plus rejected must equal the exact shipment quantity.');
    return withPoBalances({
        ...stock,
        in_transit_qty: stock.in_transit_qty - shipped_qty, buyer_on_hand: stock.buyer_on_hand + received_good,
        received_good_qty: stock.received_good_qty + received_good, rejected_qty: stock.rejected_qty + rejected,
    });
}

function replenishmentRow(candidate, today) {
    const { allocatedBeds, cpb, currentPtrOnHand, remaining_qty, ptravailable } = candidate;
    if (!((candidate.INTERCOPO ?? candidate.intercopo) === 'Y' || /^EXP-/.test(candidate.itemcode))) return null;
    if (![allocatedBeds, cpb, currentPtrOnHand, remaining_qty, ptravailable].every(isScheduleNumber)) return null;
    const openCanSpace = Math.max(0, Math.round(allocatedBeds * cpb) - currentPtrOnHand);
    const suggested_qty = Math.min(openCanSpace, remaining_qty, ptravailable);
    if (suggested_qty <= 0) return null;
    const dueInDays = isExactScheduleDate(candidate.buyer_soc_ship_date)
        ? (Date.parse(candidate.buyer_soc_ship_date) - today) / DAY_MS : Infinity;
    const priority = dueInDays <= 7 ? 0 : dueInDays <= 14 ? 1 : 2;
    return { ...candidate, openCanSpace, suggested_qty, priority, dueInDays };
}

/**
 * @param {object[]} candidates Exact supplier/buyer candidates with confirmed free capacity and optional SOC date.
 * @param {string} asOf Calendar date for the 7- and 14-day urgency windows.
 * @returns {object[]} Eligible replenishment candidates sorted by urgency and fillable quantity.
 */
function rankIntercoReplenishment(candidates, asOf) {
    requirePo(isExactScheduleDate(asOf), 'A valid replenishment date is required.');
    const today = Date.parse(asOf);
    return candidates.map(candidate => replenishmentRow(candidate, today)).filter(Boolean)
        .sort((left, right) => left.priority - right.priority || right.suggested_qty - left.suggested_qty
            || left.dueInDays - right.dueInDays);
}

function matchingOpenOrder(line, order) {
    return order.itemcode === line.itemcode && [line.seller_warehouseid, line.buyer_warehouseid].includes(order.warehouseid)
        && (order.locationcode === '0.00.111' || order.lotcode === line.lotcode)
        && (!isScheduleNumber(order.quantityordered) || order.quantityordered > (order.quantityshipped ?? 0));
}

/**
 * @param {object} line Exact PO lot with supplier/buyer warehouse IDs and stock review quantity.
 * @param {object[]} [orders] Known assigned buyer or seller SOC lines.
 * @returns {string} The same-year .X lot on a passing check.
 */
function validateIntercoSeasonX(line, orders = []) {
    requirePo(line.po_line_id && /^\d{2}\.[A-WYZ]\d?$/.test(line.lotcode), 'An exact non-.X PO lot is required.');
    requirePo(line.ptrreview === 0 && !orders.some(order => matchingOpenOrder(line, order)),
        'Season .X is blocked until assigned SOC quantities, including 0.00.111, are cut or reassigned to zero.');
    return line.lotcode.slice(0, 2) + '.X';
}

/**
 * @param {object} response Worker status or verified intercompany sync receipt.
 * @returns {object} UI-ready status with publication verification kept separate from queue acceptance.
 */
function mapIntercoSyncStatus(response) {
    const receipt = response?.results?.length === 1 ? response.results[0] : response;
    if ((receipt?.targetKey ?? receipt?.target_key) !== 'INTERCO_PO_SYNC') {
        throw new Error('Intercompany sync receipt target mismatch.');
    }
    const { status, command_id, error } = receipt;
    if (status === 'published' || status === 'no_new_file') {
        confirmErpTargetReceipt(getErpSyncTarget('INTERCO_PO_SYNC'), receipt);
        return { status, label: status === 'published' ? 'Published' : 'No new file', verified: true, command_id };
    }
    const provider = receipt.provider_state;
    if (status === 'queued' && provider === 'waiting_for_provider') {
        return { status: provider, label: 'Waiting for provider', verified: false, command_id };
    }
    if (status === 'queued') return { status, label: 'Queued', verified: false, command_id };
    if (status === 'failed') return { status, label: 'Sync failed', verified: false, command_id, error };
    return { status, label: 'Publication unconfirmed', verified: false, command_id };
}

function commandLines(lines, changes, rowField, balanceField, convert) {
    const byId = new Map(lines.map(line => [line.po_line_id, line]));
    const changedIds = new Set(changes.map(line => line.po_line_id));
    requirePo(changes.length > 0 && changes.length <= 500 && byId.size === lines.length
        && changedIds.size === changes.length, 'Use distinct exact PO lines.');
    const balances = new Map();
    return changes.map(change => {
        const line = byId.get(change.po_line_id);
        requirePo(line?.po_line_id, 'The command does not match the exact PO lines.');
        const rowId = line[rowField];
        const opening = line[balanceField];
        const prior = balances.get(rowId);
        requirePo(!prior || opening === prior.opening, 'Shared physical stock has conflicting opening balances.');
        const next = convert({ ...line, [balanceField]: prior?.next ?? opening }, change);
        balances.set(rowId, { opening, next: next[balanceField] });
        return next;
    });
}

function withCommand(port, preview, send, args, validate, metadata) {
    const scope = port.readScope();
    return {
        preview,
        submit: async options => {
            if (!scope || port.readScope() !== scope) throw new Error('The active staging access scope changed.');
            const receipt = await send(args, options);
            if (!validate(receipt)) throw new Error('The intercompany receipt does not match the command.');
            return metadata ? { ...receipt, line_metadata: metadata.map(row => ({ ...row })) } : receipt;
        },
    };
}

function sameReceiptLines(receipt, expected) {
    if (!Array.isArray(receipt?.lines) || receipt.lines.length !== expected.length) return false;
    const received = new Map(receipt.lines.map(line => [line.po_line_id, line]));
    return expected.every(line => Object.entries(line).every(([key, value]) => received.get(line.po_line_id)?.[key] === value));
}

function receiptMetadata(lines) {
    return lines.map(line => ({ po_line_id: line.po_line_id, ...poLineMetadata(line) }));
}

function ship(port, api, { poId, clientOpId, lines, changes }) {
    const preview = commandLines(lines, changes, 'seller_row_id', 'supplier_on_hand', (line, change) => {
        requirePo(poId && line.po_id === poId, 'Supplier stock must match this PO.');
        return projectIntercoShipment(line, change.shipped_qty);
    });
    const p_lines = changes.map(({ po_line_id, shipped_qty }) => ({ po_line_id, shipped_qty }));
    return withCommand(port, preview, api.shipLoad, { p_client_op_id: clientOpId, p_po_id: poId, p_lines },
        receipt => receipt?.po_id === poId && receipt.shipment_id === clientOpId && sameReceiptLines(receipt, p_lines),
        receiptMetadata(preview));
}

function receive(port, api, { shipmentId, poId, clientOpId, lines, changes }) {
    const awaiting = lines.filter(line => line.shipment_id === shipmentId && line.received_good == null && line.rejected == null);
    requirePo(shipmentId && poId && awaiting.length === changes.length, 'Account for every open line in the shipment.');
    const preview = commandLines(awaiting, changes, 'buyer_row_id', 'buyer_on_hand', (line, change) => {
        requirePo(line.po_id === poId, 'The incoming shipment must match this PO.');
        return projectIntercoReceipt(line, { ...change, shipped_qty: line.shipped_qty });
    });
    const p_lines = changes.map(({ po_line_id, received_good, rejected }) => ({ po_line_id, received_good, rejected }));
    return withCommand(port, preview, api.receiveShipment, { p_client_op_id: clientOpId, p_shipment_id: shipmentId, p_lines },
        receipt => receipt?.po_id === poId && receipt.shipment_id === shipmentId && sameReceiptLines(receipt, p_lines),
        receiptMetadata(preview));
}

function moveToSeasonX(port, api, { line, orders, clientOpId }) {
    const lotcode = validateIntercoSeasonX(line, orders);
    const poLineId = line.po_line_id;
    return withCommand(port, { ...line, lotcode }, api.moveLotToSeasonX,
        { p_client_op_id: clientOpId, p_po_line_id: poLineId },
        receipt => receipt?.po_line_id === poLineId && receipt.lotcode === lotcode && Boolean(receipt.row_id));
}

/**
 * @param {object} port Scoped staging transport owned by core.
 * @returns {object} Receipt-backed PO commands with optimistic stock previews.
 */
function createIntercoPoEngine(port) {
    const api = createIntercoPoApi(port);
    return {
        ship: ship.bind(null, port, api),
        receive: receive.bind(null, port, api),
        moveToSeasonX: moveToSeasonX.bind(null, port, api),
    };
}
