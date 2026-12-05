const CPB_COLUMNS = {
    STANDARD: 'cpb_standard', C: 'cpb_tight_c', W: 'cpb_wide_w', VW: 'cpb_very_wide_vw',
    VC: 'cpb_very_close_vc', AFTER_SPREAD: 'cpb_after_spread',
};

const REFERENCE_FIELDS = {
    ph_nursery_items_cpb: ['warehouseid', 'itemcode'],
    ph_customer_consignee_sales_reps: ['warehouseid', 'unique_id'],
    ph_company_directory_beds: ['warehouseid', 'blockalpha', 'blocknumber', 'house_zone'],
    gnc_00_core_shift_cull_factors: ['warehouseid', 'donor_contsize', 'target_contsize', 'plant_method'],
    gnc_00_core_plt_grp_dates: ['warehouseid', 'production_year', 'planting_group_code'],
    gnc_00_core_container_calcs: ['contsize', 'variant_no'],
    gnc_00_core_item_demand_weights: ['warehouseid', 'itemcode'],
};

const SCHEDULE_FIELDS = {
    ...REFERENCE_FIELDS,
    ph_customer_consignee_sales_reps: ['warehouseid', 'coverage_source_key'],
    gnc_00_core_shift_cull_factors: ['warehouseid', 'donor_contsize', 'contsize', 'plant_method'],
    gnc_00_core_container_calcs: ['contsize', 'container_variant_no'],
};

function costBucket(entries) {
    let qty = 0;
    let extended = 0;
    for (const { quantity, unit_cost } of entries) {
        if (!isScheduleNumber(quantity) || !isScheduleNumber(unit_cost)) return null;
        qty += quantity;
        extended += quantity * unit_cost;
    }
    return qty > 0 ? { unit_cost: roundScheduleDecimal(extended / qty), extended_cost: roundScheduleDecimal(extended) } : null;
}
function rollUpScheduleCosts(row, costs = {}) {
    const quantity = row.sched_planned_qty;
    const value = isScheduleNumber(quantity) && isScheduleNumber(row.unit_sale_price)
        ? roundScheduleDecimal(quantity * row.unit_sale_price) : null;
    return {
        row_discriminator_key: scheduleDiscriminatorKey(row),
        lot: costBucket(costs.lot ?? [{ quantity, unit_cost: row.unit_cost }]),
        shift: costBucket(costs.shift ?? []),
        po: costBucket(costs.po ?? []),
        gross_crop_value: value,
        gross_value_per_bed: value !== null && row.beds_required > 0
            ? roundScheduleDecimal(value / row.beds_required) : null,
    };
}
function calculateCfChange(rows, nextQuantity) {
    const prior = rows.reduce((total, row) => total + row.sched_planned_qty, 0);
    const committed = rows.reduce((total, row) =>
        row.row_split_role === 'CUSTOMER_SPLIT' ? total + row.sched_planned_qty : total, 0);
    if (!Number.isSafeInteger(nextQuantity) || nextQuantity <= 0 || nextQuantity < committed) {
        throw new RangeError('CF quantity must cover the existing customer commitments.');
    }
    return { prior, delta: nextQuantity - prior, committed, openBalance: nextQuantity - committed };
}

function referenceKey(row, fields) {
    const values = fields.map(field => row[field]);
    if (fields === REFERENCE_FIELDS.ph_company_directory_beds) {
        const [, alpha, number] = /^([A-Z]+)\.(\d+)(?:\.|$)/i.exec(row.locationcode ?? '') ?? [];
        values[1] = (values[1] ?? alpha)?.toUpperCase();
        values[2] = (values[2] ?? number)?.toString().replace(/^0+(?=\d)/, '');
    }
    return values.some(value => value == null || value === '') ? null : JSON.stringify(values);
}

function indexChanges(changes, fields) {
    const changed = new Map();
    for (const row of changes) {
        const key = referenceKey(row, fields);
        if (key === null) continue;
        if (changed.has(key)) throw new Error('Use one current master revision per schedule lookup key.');
        changed.set(key, row);
    }
    return changed;
}

function withCpb(row, master) {
    const cpb = master[CPB_COLUMNS[row.cpb_spacing ?? 'STANDARD']] ?? null;
    const next = { ...row, cpb };
    const { beds_required } = calculateScheduleFormulas(next);
    return { ...next, beds_required };
}

function withCoverage(row, master) {
    const fields = {
        desigcust: master.desigcust ?? null,
        salesrepid: master.deleted ? null : (master.salesrepid ?? row.salesrepid),
        salesrepname: master.deleted ? null : (master.source_row?.salesrepname ?? row.salesrepname),
    };
    const next = { ...row, ...fields };
    return { ...next, row_discriminator_key: scheduleDiscriminatorKey(next) };
}

function withMedia(row, master) {
    const { media_yds, fert_lbs, nc_amendments } = calculateScheduleFormulas(row, {
        container: master, nc_amendment_rates: row.nc_amendment_rates,
    });
    return { ...row, media_yds, fert_lbs, nc_amendments };
}

function withCull(row, master) {
    const { gross_y_reserve_qty } = calculateScheduleFormulas(row, master);
    return { ...row, gross_y_reserve_qty };
}

function withDemand(row, master) {
    const { suggested_qty } = calculateScheduleFormulas(row, {
        ddc_total_qty: row.ddc_total_qty, ddc_window_index: row.ddc_window_index, window_shares: master.window_shares,
    });
    return { ...row, suggested_qty };
}

const APPLY_REFERENCE = {
    ph_nursery_items_cpb: withCpb,
    ph_customer_consignee_sales_reps: withCoverage,
    ph_company_directory_beds: (row, master) => ({
        ...row, full_beds: master.full_beds ?? null, half_beds: master.half_beds ?? null,
    }),
    gnc_00_core_shift_cull_factors: withCull,
    gnc_00_core_plt_grp_dates: (row, master) => ({
        ...row, target_plant_date: master.target_plant_date ?? null, csv_sub_code: master.csv_sub_code ?? null,
    }),
    gnc_00_core_container_calcs: withMedia,
    gnc_00_core_item_demand_weights: withDemand,
};
function recomputeClientStateAfterMasterEdit(masterTable, changedRows, state) {
    if (!Object.hasOwn(REFERENCE_FIELDS, masterTable) || !changedRows.length) return state;
    const changes = indexChanges(changedRows, REFERENCE_FIELDS[masterTable]);
    let edited = false;
    const rows = state.rows.map(row => {
        if (row.retired_at || row.planting_completed_at) return row;
        const change = changes.get(referenceKey(row, SCHEDULE_FIELDS[masterTable]));
        if (!change) return row;
        edited = true;
        return APPLY_REFERENCE[masterTable](row, change.deleted ? { deleted: true } : change);
    });
    return edited ? { ...state, rows } : state;
}

function requestMasterRefresh(relation, options, pending, inScope) {
    const active = pending.get(relation);
    if (active) {
        active.invalidated = true;
        return;
    }
    const controller = new AbortController();
    const request = { controller, invalidated: false };
    pending.set(relation, request);
    return Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return options.readChanges(relation, controller.signal);
    }).then(changedRows => {
        if (controller.signal.aborted || request.invalidated || !inScope()) return;
        const state = options.readState();
        const next = recomputeClientStateAfterMasterEdit(relation, changedRows, state);
        if (next !== state) options.publishState(next);
    }).catch(error => {
        if (!controller.signal.aborted && inScope()) options.onError(error, relation);
    }).finally(() => {
        pending.delete(relation);
        if (request.invalidated && !controller.signal.aborted && inScope()) {
            requestMasterRefresh(relation, options, pending, inScope);
        }
    });
}
function subscribeScheduleMasterCascade(port, options) {
    const scope = port.readScope();
    const inScope = () => port.readScope() === scope;
    const pending = new Map();
    const unsubscribe = createCropGddAndReservesApi(port).subscribeMasterCascadeEvents(({ relations }) => {
        for (const relation of relations) requestMasterRefresh(relation, options, pending, inScope);
    });
    return () => {
        for (const { controller } of pending.values()) controller.abort();
        pending.clear();
        return unsubscribe();
    };
}

function matchesIssue(row, filters) {
    return ['warehouseid', 'status', 'issue_code', 'severity', 'sched_year'].every(field =>
        filters[field] === undefined || filters[field] === row[field]);
}
function groupScheduleReconciliation(issues, rows, filters = {}) {
    const issuesByFarm = Map.groupBy(issues.filter(row => matchesIssue(row, filters)), row => row.warehouseid);
    const unmapped = rows.filter(row => row.alias_mapped === false && !row.retired_at
        && (filters.warehouseid === undefined || row.warehouseid === filters.warehouseid));
    return { issuesByFarm, unmapped };
}

function phWetBlockCode(tag,state) {
    if (!tag || state?.warehouse !== '10-PH') return '';
    const farm = tag.warehouse ?? tag.warehouse_id ?? tag.WAREHOUSE ?? tag.WAREHOUSE_ID;
    if (farm && farm !== '10-PH') return '';
    const block = parseCanonicalBlockKey(tag.locationcode ?? tag.LOCATIONCODE)?.block_code;
    if (!block || state.blockWaterStatus?.[block]?.is_water_on !== true) return '';
    return block;
}

function phWetDockDisposition(tag,state) {
    const status = state.resolveDockStatus?.(tag) ?? tag.dock_status;
    return String(status || '').trim().toUpperCase() === 'LIVE DRIVER' ? 'override' : 'paused';
}
function phWaterTagDisposition(tag,state) {
    return phWetBlockCode(tag,state) ? phWetDockDisposition(tag,state) : '';
}
function isTagHiddenByActiveWater(tag, state) {
    return phWaterTagDisposition(tag,state) === 'paused';
}
function phWaterScheduleDay(today, tomorrow) {
    if (!tomorrow) return today;
    const date = new Date(today+'T00:00:00Z');
    date.setUTCDate(date.getUTCDate()+1);
    return date.toISOString().slice(0,10);
}
function phWaterElapsed(row, now) {
    const elapsed = Math.max(0,Math.floor((now-Date.parse(row.water_on_at))/60000));
    return Number.isFinite(elapsed) ? elapsed : 0;
}
function phWetTagBadgeHtml() {
    return '<strong class="ph-water-override">💧 WATER ON · 🚨 LIVE DRIVER OVERRIDE</strong>';
}
function phShippingTagPaused(row,water) {
    return row.pull_status !== 'on_buggy' && isTagHiddenByActiveWater(row,water);
}
function phShippingWetSummary(rows,water) {
    const counts = new Map(Object.entries(water.hiddenCounts || {}).filter(([block,n])=>
        water.blockWaterStatus[block]?.is_water_on && Number.isInteger(n) && n>0));
    const visible = new Map();
    for (const row of rows) {
        if (row.pull_status === 'on_buggy') continue;
        const block = phWetBlockCode(row,water);
        if (!block || phWetDockDisposition(row,water) !== 'paused') continue;
        visible.set(block,(visible.get(block) || 0)+1);
    }
    for (const [block,n] of visible) counts.set(block,Math.max(counts.get(block) || 0,n));
    if (!counts.size) return '';
    const total = [...counts.values()].reduce((sum,n)=>sum+n,0);
    return '💧 Wet-Block Hidden: '+total+' ('+[...counts.keys()].sort().join(', ')+')';
}
