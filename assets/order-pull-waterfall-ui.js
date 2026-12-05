const pullStageLabels = ['Unsheared','Sheared w/ New Growth (#G)','Sheared (#v)'];

function pullUnits(raw) {
    const units = raw === '' || raw == null ? NaN : Number(String(raw).replaceAll(',',''));
    return Number.isSafeInteger(units) && units >= 0 ? units : null;
}

function pullLotParts(row) {
    return canonicalInventoryLot(row).match(/^(?:20)?(\d{2})\.([A-Z]\d?)$/)?.slice(1) ?? [];
}

function pullLocationCohorts(order, rows, options) {
    const {farm, item, currentSeason, currentSalesYear} = options;
    const locations = new Map();
    const activeYear = Number(String(currentSalesYear).slice(-2));
    for (const row of canonicalPhysicalInventoryMembers(rows)) {
        const location = canonicalInventoryValue(row,'LOCATIONCODE');
        const [year, season] = pullLotParts(row);
        const tier = rotationalShearPullPriority(row);
        if (!location || location === '0.00.111' || bloomscapesRowFarm(row,farm) !== farm
            || !item(row,order) || !year || !activeYear || Number(year) > activeYear || /[XYZ]/.test(season) || tier > 3
            || row.present_in_drive === false || row.is_drive_row === false || row.retired_at || row.archived_at) continue;
        const available = pullUnits(canonicalInventoryValue(row,'PTRAVAILABLE'));
        const open = season === currentSeason ? pullUnits(options.readOpenStock(row)) : null;
        const priority = pullUnits(canonicalInventoryValue(row,'PRIORITY'));
        if (!locations.has(location)) locations.set(location,[]);
        locations.get(location).push({row,tier,available,open,priority});
    }
    return locations;
}

function pullStagePlan(entries, demand, pass) {
    const ordered = entries.filter(entry => pass === 2 ? entry.open > 0 : entry.tier < 3 && entry.available > 0
        && entry.priority >= 1 && entry.priority <= 4)
        .sort((a,b) => a.tier-b.tier || (a.priority ?? 5)-(b.priority ?? 5)
            || canonicalInventoryRowUid(a.row).localeCompare(canonicalInventoryRowUid(b.row)));
    let remaining = demand;
    const breakdown = [0,0,0];
    for (const entry of ordered) {
        const count = Math.min(remaining,pass === 1 ? entry.available : entry.open);
        remaining -= count;
        breakdown[entry.tier-1] += count;
    }
    return remaining ? null : breakdown;
}

function pullTarget(location, entries, demand) {
    const primary = entries.filter(entry => entry.tier < 3 && entry.priority >= 1 && entry.priority <= 4
        && entry.available >= demand).sort((a,b) => a.priority-b.priority)[0];
    const pass = primary ? 1 : 2;
    const breakdown = pullStagePlan(entries,demand,pass);
    return breakdown && {location,pass,breakdown,priority:primary?.priority ?? 5,freshFallback:breakdown[2] > 0};
}

/** @param {object} order Current order row. @param {object[]} rows Exact authorized inventory.
 * @param {object} options Farm, item matcher, order quantity and current season/year. @returns {object[]} Ranked location plans. */
function resolveLocationForOrderPull(order, rows, options) {
    const demand = pullUnits(options.orderedQty);
    if (!demand || !options.farm) return [];
    const readOpenStock = options.readOpenStock ?? (row => canonicalInventoryValue(row,'OPEN_STOCK') || canonicalInventoryValue(row,'S_LTS'));
    return [...pullLocationCohorts(order,rows,{...options,readOpenStock})].map(([location,entries]) => pullTarget(location,entries,demand))
        .filter(Boolean).sort((a,b) => a.pass-b.pass || a.priority-b.priority || a.location.localeCompare(b.location,undefined,{numeric:true}));
}

/** @param {object} plan An exact location plan. @param {Function} escape Escapes location text. @returns {string} Visible tier breakdown. */
function renderOrderPullWaterfall(plan, escape) {
    if (!plan) return '';
    const tiers = pullStageLabels.map((label,index) => (index+1) + ' · ' + label + ' ' + plan.breakdown[index]);
    return '<div data-pull-waterfall><strong>Pull ' + escape(plan.location) + '</strong> · ' + tiers.join(' → ')
        + (plan.freshFallback ? ' · <strong>✂️ FRESHLY SHEARED FALLBACK</strong>' : '') + '</div>';
}

/** @param {object} order Active SOC or Suspend row. @param {object[]} rows Candidate physical rows.
 * @param {number} orderedQty Outstanding order quantity. @returns {object[]} Ranked live plans for the active farm. */
function browseOrderPullPlans(order, rows, orderedQty) {
    return resolveLocationForOrderPull(order,rows,{
        farm:getBloomscapesFarm(), orderedQty,
        currentSeason:getConfiguredCurrentSeasonCode(), currentSalesYear:getConfiguredCurrentSalesYearCode(),
        readOpenStock: row => getCardOpenStockValue(row,{preserveUnknown:true}),
        item:(row, source) => isSuspendPullItemMatch(canonicalInventoryValue(row,'ITEMCODE'),canonicalInventoryValue(source,'ITEMCODE')),
    });
}

/** @param {object} source Active Suspend order. @param {object[]} rows Current eligible picker rows.
 * @returns {object} Ranked rows and location evidence. */
function prepareSuspendPullWaterfall(source,rows) {
    const plans = new Map(browseOrderPullPlans(source,rows,suspendOrderQuantity(source)).map((plan,index) => [plan.location,{...plan,index}]));
    const rank = row => plans.get(suspendField(row,'locationcode'))?.index ?? Number.MAX_SAFE_INTEGER;
    return {plans,ranked:[...rows].sort((a,b) => rank(a)-rank(b))};
}

/** @param {object} order Active Docks order. @returns {object|null} Best verified pull plan. */
function getDockOrderPullWaterfall(order) {
    const item = canonicalInventoryValue(order,'ITEMCODE');
    const rows = masterInventoryByItemCode.get(String(item).trim().toUpperCase()) ?? [];
    return browseOrderPullPlans(order,rows,suspendOrderQuantity(order))[0] ?? null;
}
