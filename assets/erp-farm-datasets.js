const PAGE_SIZE = 100;
const REQUEST_OPTIONS = Object.freeze({ cache: 'no-store', referrerPolicy: 'no-referrer', includeSession: false });
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const CACHE_NAME = 'bloomscapes-staging-schedule-pages-v1';
const STAGING_FILTERS = new Set([
    'warehouseid', 'itemcode', 'sched_line_id', 'po_id', 'shipment_id', 'row_id', 'unique_id',
    'provisional', 'issue_status', 'station',
]);

const INTERCO_RELATIONS = Object.freeze({
    orders: 'gnc_00_core_intercompany_pos',
    orderLines: 'gnc_00_core_intercompany_po_lines',
    shipments: 'gnc_00_core_intercompany_shipments',
    shipmentLines: 'gnc_00_core_intercompany_shipment_lines',
    reconciliation: 'v_farm_po_inventory_reconciliation',
});

const LEGACY_PO = Object.freeze({
    hl: 'gnc_10_ph_hl_po',
    nc: 'gnc_10_ph_nc_po',
    tx: 'gnc_10_ph_tx_po',
    prePost: 'gnc_10_ph_pre_post_po',
});

function assertPageOffset(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) {
        throw new RangeError('The staging page offset must be between 0 and 10000.');
    }
}

function responsePage(rows, offset, watermarkColumn, source) {
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new Error('Invalid staging page response.');
    return {
        rows,
        source,
        nextOffset: rows.length === PAGE_SIZE ? offset + PAGE_SIZE : null,
        watermark: watermarkColumn ? rows.at(-1)?.[watermarkColumn] ?? null : null,
    };
}

function assertReadScope(port, scope, signal) {
    signal?.throwIfAborted();
    if (!scope || port.readScope() !== scope) throw new Error('The active staging access scope changed.');
}

function isTransientTransportFailure(error) {
    if (error?.status) return [502, 503, 504].includes(error.status);
    return error?.code === 'TRANSPORT_TIMEOUT'
        || /failed to fetch|fetch failed|network(?:error| error| connection| request)|load failed|timed? out/i.test(error?.message);
}

function cacheRequestKey(scope, query) {
    const key = new URL('https://bloomscapes.app/.well-known/staging-schedule-page');
    key.searchParams.set('scope', scope);
    key.searchParams.set('query', JSON.stringify(query));
    return key.href;
}

async function readCachedPage(cacheStorage, key) {
    try {
        return await (await cacheStorage?.match(key, { cacheName: CACHE_NAME }))?.json();
    } catch {
        // An unavailable or unreadable browser cache cannot satisfy a failed read.
        return undefined;
    }
}

async function retainSuccessfulPage(cacheStorage, key, rows) {
    try {
        const cache = await cacheStorage?.open(CACHE_NAME);
        await cache?.put(key, new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } }));
    } catch {
        // A browser storage failure must not discard a verified network page.
    }
}

async function readThroughCache(port, query, readRows, { signal, offset, watermarkColumn }) {
    const scope = port.readScope();
    assertReadScope(port, scope, signal);
    const cacheStorage = port.cacheStorage ?? globalThis.caches;
    const key = cacheRequestKey(scope, query);
    let page;
    try {
        page = responsePage(await readRows(), offset, watermarkColumn, 'network');
    } catch (error) {
        assertReadScope(port, scope, signal);
        if (!isTransientTransportFailure(error)) throw error;
        const cached = await readCachedPage(cacheStorage, key);
        assertReadScope(port, scope, signal);
        if (!Array.isArray(cached)) throw error;
        return responsePage(cached, offset, watermarkColumn, 'cache');
    }
    assertReadScope(port, scope, signal);
    await retainSuccessfulPage(cacheStorage, key, page.rows);
    assertReadScope(port, scope, signal);
    return page;
}

function stagingPageBody(relation, filters, offset, after) {
    const body = { action: 'staging_schedule_read', relation, offset };
    if (after != null) {
        if (typeof after !== 'string' || !TIMESTAMP.test(after) || !Number.isFinite(Date.parse(after))) {
            throw new TypeError('Use a timestamp returned by the staging reader as the cursor.');
        }
        body.after = after;
    }
    for (const [field, value] of Object.entries(filters)) {
        if (value === undefined) continue;
        if (!STAGING_FILTERS.has(field) || !/^[a-z0-9_.:-]{1,180}$/i.test(String(value))) {
            throw new Error('Invalid staging page filter.');
        }
        body[field] = value;
    }
    return body;
}
function readStagingSchedulePage(port, relation, { offset = 0, after, signal, ...filters } = {}) {
    assertPageOffset(offset);
    const body = stagingPageBody(relation, filters, offset, after);
    return readThroughCache(port, body, async () => {
        const reply = await port.postAppFunction(body, { ...REQUEST_OPTIONS, signal });
        if (reply?.ok !== true) throw new Error('Staging app-api did not confirm the read.');
        return reply.data;
    }, { signal, offset, watermarkColumn: 'updated_at' });
}

function prepareCommandArgs(args, required, optional) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('Staging command arguments are required.');
    if (required.some(key => !Object.hasOwn(args, key) || args[key] === undefined)
        || Object.keys(args).some(key => !required.includes(key) && !optional.includes(key))) {
        throw new TypeError('Arguments do not match the installed staging RPC signature.');
    }
    if (required.includes('p_client_op_id') && (typeof args.p_client_op_id !== 'string' || !UUID.test(args.p_client_op_id))) {
        throw new TypeError('A caller-owned p_client_op_id UUID is required for each logical mutation.');
    }
    return structuredClone(args);
}
function bindStagingScheduleRpc(port, command, required, optional = []) {
    return async (args, { signal } = {}) => {
        const scope = port.readScope();
        assertReadScope(port, scope, signal);
        const body = { action: 'staging_schedule_rpc', command, args: prepareCommandArgs(args, required, optional) };
        const send = () => port.postAppFunction(body, { ...REQUEST_OPTIONS, signal });
        let receipt;
        try {
            receipt = await send();
        } catch (error) {
            assertReadScope(port, scope, signal);
            if (!isTransientTransportFailure(error)) throw error;
            receipt = await send();
        }
        assertReadScope(port, scope, signal);
        return receipt;
    };
}

function readLegacyPo(port, division, options) {
    if (!Object.hasOwn(LEGACY_PO, division)) throw new Error('Unknown legacy PO division.');
    return readStagingSchedulePage(port, LEGACY_PO[division], options);
}
function createIntercoPoApi(port) {
    const read = (kind, options) => readStagingSchedulePage(port, INTERCO_RELATIONS[kind], options);
    const rpc = (name, required, optional) => bindStagingScheduleRpc(port, name, required, optional);
    return Object.freeze({
        readOrders: read.bind(null, 'orders'),
        readOrderLines: read.bind(null, 'orderLines'),
        readShipments: read.bind(null, 'shipments'),
        readShipmentLines: read.bind(null, 'shipmentLines'),
        readReconciliation: read.bind(null, 'reconciliation'),
        readLegacyPo: readLegacyPo.bind(null, port),
        syncFromSchedules: rpc('rpc_sync_interco_pos_from_schedules_v1', [
            'p_client_op_id', 'p_seller_warehouseid', 'p_buyer_warehouseid', 'p_po_number',
            'p_sched_line_id', 'p_udd_1', 'p_seller_row_id', 'p_buyer_row_id',
        ]),
        calculateReplenishment: rpc('rpc_calc_interco_7day_replenishment_v1', ['p_warehouseid', 'p_itemcode'], ['p_limit']),
        shipLoad: rpc('rpc_ship_interco_load_v1', ['p_client_op_id', 'p_po_id', 'p_lines']),
        receiveShipment: rpc('rpc_receive_interco_shipment_v1', ['p_client_op_id', 'p_shipment_id', 'p_lines']),
        moveLotToSeasonX: rpc('rpc_move_po_lot_to_season_x_guard_v1', ['p_client_op_id', 'p_po_line_id']),
    });
}

const STATIONS = Object.freeze(['park_hill_ok', 'hidden_lake_ok', 'tx_division', 'nc_division']);
const MASTER_TABLES = Object.freeze({
    ph_customer_consignee_sales_reps: 'gnc_00_core_sales_coverage',
    ph_nursery_items_cpb: 'ph_nursery_items_cpb',
    ph_company_directory_beds: 'gnc_00_core_block_beds_cpb',
    gnc_00_core_shift_cull_factors: 'gnc_00_core_shift_cull_factors',
    gnc_00_core_plt_grp_dates: 'gnc_00_core_plt_grp_dates',
    gnc_00_core_container_calcs: 'gnc_00_core_container_calcs',
    gnc_00_core_item_demand_weights: 'gnc_00_core_item_demand_weights',
});

function readWeather(port, { station, ...options } = {}) {
    if (station !== undefined && !STATIONS.includes(station)) throw new Error('Unknown staging weather station.');
    return readStagingSchedulePage(port, 'ph_weather_daily', { ...options, station });
}

function readMaster(port, relation, options) {
    if (!Object.hasOwn(MASTER_TABLES, relation)) throw new Error('Unknown staging master relation.');
    return readStagingSchedulePage(port, relation, options);
}

function bindMasterRealtime(port, dispatch) {
    if (!port.realtime) return () => {};
    const channel = port.realtime.channel('staging-master-cascade-' + crypto.randomUUID());
    for (const [relation, table] of Object.entries(MASTER_TABLES)) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => dispatch('realtime', [relation]));
    }
    channel.subscribe(status => {
        if (status === 'SUBSCRIBED') dispatch('resume', Object.keys(MASTER_TABLES));
    });
    return () => port.realtime.removeChannel(channel);
}
function subscribeMasterCascadeEvents(port, onMasterChange) {
    const scope = port.readScope();
    if (!scope) throw new Error('A staging access scope is required.');
    let active = true;
    const dispatch = (source, relations) => {
        if (active && port.readScope() === scope) onMasterChange({ source, relations });
    };
    const stopResume = port.subscribeForegroundResume(() => dispatch('resume', Object.keys(MASTER_TABLES)));
    let stopRealtime;
    try {
        stopRealtime = bindMasterRealtime(port, dispatch);
    } catch (error) {
        stopResume();
        throw error;
    }
    return () => {
        if (!active) return;
        active = false;
        stopResume();
        return stopRealtime();
    };
}

function bindRotationalShearCommand(port, command, additionalRequired = [], optional = []) {
    const locationKeys = ['p_warehouseid', 'p_itemcode', 'p_locationcode'];
    const send = bindStagingScheduleRpc(port, command, ['p_client_op_id', ...locationKeys, ...additionalRequired], optional);
    return async (input, options) => {
        const { allowReviewSpill = false, ...submitted } = input ?? {};
        if (additionalRequired.length) submitted.p_allow_review_spill ??= allowReviewSpill;
        const receipt = await send(submitted, options);
        const keys = ['p_client_op_id', ...locationKeys];
        if (keys.some(key => submitted[key] !== receipt?.[key.slice(2)])) {
            throw new Error('Rotational shear did not return a matching location receipt.');
        }
        return receipt;
    };
}

function bindMasterLookupWrite(port, alias = false) {
    const args = alias ? ['p_client_op_id','p_warehouseid','p_source_key','p_alias','p_expected_updated_at']
        : ['p_client_op_id','p_relation','p_key','p_patch'];
    const write = bindStagingScheduleRpc(port,
        alias ? 'rpc_bind_provisional_customer_alias_v1' : 'rpc_upsert_master_lookup_row_v1',
        args, alias ? [] : ['p_expected_updated_at']);
    return async (input, options) => {
        const operationId = input?.p_client_op_id;
        const relation = alias ? 'ph_customer_consignee_sales_reps' : input?.p_relation;
        const keys = structuredClone(alias ? {warehouseid:input?.p_warehouseid,source_key:input?.p_source_key} : input?.p_key);
        const receipt = await write(input,options);
        if (receipt?.client_op_id !== operationId || receipt?.relation !== relation || !receipt.row || !keys
            || Object.entries(keys).some(([key,value])=>receipt.row[key] !== value)
            || alias && (!Number.isSafeInteger(receipt.bound_count) || receipt.bound_count < 1
                || receipt.bound_count !== receipt.sched_line_ids?.length)) {
            throw new Error('Master lookup write did not return a matching receipt.');
        }
        return receipt;
    };
}
function createCropGddAndReservesApi(port) {
    const read = (relation, options) => readStagingSchedulePage(port, relation, options);
    return Object.freeze({
        readWeather: readWeather.bind(null, port),
        readHoldLearning: read.bind(null, 'ph_hold_learning_profiles'),
        readPestLocationRisk: read.bind(null, 'gnc_00_core_pest_location_risk_profiles'),
        readReserveAllocations: read.bind(null, 'gnc_00_core_customer_reserve_allocations'),
        readMaster: readMaster.bind(null, port),
        saveMasterLookupRow: bindMasterLookupWrite(port),
        bindProvisionalCustomerAlias: bindMasterLookupWrite(port,true),
        matchReservesToPlantedLocations: bindStagingScheduleRpc(port, 'rpc_match_reserves_to_planted_locations_v1', [
            'p_client_op_id', 'p_warehouseid', 'p_sched_line_id', 'p_reserve_row_id', 'p_qty',
        ]),
        queueLocationForShearList: bindRotationalShearCommand(port, 'rpc_queue_location_shear_list_v1'),
        recordRotationalShearPass: bindRotationalShearCommand(port, 'rpc_record_rotational_shear_pass_v1', ['p_pct_sheared'],
            ['p_basis_mode', 'p_sheared_date', 'p_allow_review_spill']),
        subscribeMasterCascadeEvents: subscribeMasterCascadeEvents.bind(null, port),
    });
}

const DIVISIONS = Object.freeze({
    10: 'gnc_10_ph_prod_schedule',
    20: 'gnc_20_tx_prod_schedule',
    40: 'gnc_40_nc_prod_schedule',
    60: 'gnc_60_hl_prod_schedule',
});
const farmSnapshots = new Map();
const pageSize = 100;
const farmCodes = Object.fromEntries(Object.entries(DIVISIONS).map(([id, name]) => [id, name.split('_').slice(1, 3).join('-').toUpperCase()]));
const lastOffset = 10000;
const pagesPerBatch = 4;
const snapshotFreshMs = 30000;

function assertScheduleDivision(warehouseId) {
    if (!Number.isInteger(warehouseId) || !Object.hasOwn(DIVISIONS, warehouseId)) {
        throw new RangeError('Use a staging schedule division ID (10, 20, 40 or 60).');
    }
}

function readDivisionSchedule(port, warehouseId, { schedLineId, ...options } = {}) {
    assertScheduleDivision(warehouseId);
    return readStagingSchedulePage(port, DIVISIONS[warehouseId], {
        ...options, warehouseid: warehouseId, sched_line_id: schedLineId,
    });
}

function requireFarmScope(port, farm, signal) {
    assertScheduleDivision(farm);
    signal?.throwIfAborted();
    const scope = port.readScope();
    if (!scope) throw new Error('The active staging access scope changed.');
    return scope;
}

function retainFarmEntry(key) {
    let entry = farmSnapshots.get(key);
    if (entry) farmSnapshots.delete(key);
    else entry = { snapshot: null, flight: null, freshUntil: 0 };
    farmSnapshots.set(key, entry);
    if (farmSnapshots.size > 8) farmSnapshots.delete(farmSnapshots.keys().next().value);
    return entry;
}

function mergeFarmPage(state, page, farm) {
    if (state.done && page.rows.length) throw new Error('The staging schedule changed during paging.');
    if (state.source && state.source !== page.source) {
        throw Object.assign(new Error('Only part of the staging schedule could be refreshed.'), { code: 'MIXED_SCHEDULE' });
    }
    state.source = page.source;
    for (const row of page.rows) {
        if (row?.warehouseid !== farm || !row.sched_line_id || state.rows.has(row.sched_line_id)) {
            throw new Error('The staging schedule page has invalid farm or line identities.');
        }
        state.rows.set(row.sched_line_id, row);
    }
    state.done = page.nextOffset == null;
}

async function fetchFarmPages(port, farm, signal) {
    const fetchPage = offset => readDivisionSchedule(port, farm, { offset, signal });
    const state = { rows: new Map(), done: false, source: '' };
    mergeFarmPage(state, await fetchPage(0), farm);
    for (let offset = pageSize; !state.done && offset <= lastOffset; offset += pageSize * pagesPerBatch) {
        const offsets = Array.from({ length: pagesPerBatch }, (_, index) => offset + pageSize * index)
            .filter(value => value <= lastOffset);
        const pages = await Promise.all(offsets.map(fetchPage));
        for (const page of pages) mergeFarmPage(state, page, farm);
    }
    if (!state.done) throw new Error('The staging schedule exceeds the available paging range.');
    return { rows: [...state.rows.values()], source: state.source };
}

function canUseSavedFarm(error) {
    return ['MIXED_SCHEDULE', 'TRANSPORT_TIMEOUT'].includes(error?.code)
        || [502, 503, 504].includes(error?.status)
        || (!error?.status && /failed to fetch|fetch failed|network(?:error| error| connection| request)|load failed|timed? out/i
            .test(error?.message));
}

async function refreshFarmSnapshot(port, farm, scope, entry, flight, { signal }) {
    const previous = entry.snapshot;
    try {
        const snapshot = await fetchFarmPages(port, farm, signal);
        if (requireFarmScope(port, farm, signal) !== scope) throw new Error('The active staging access scope changed.');
        if (entry.flight !== flight || entry.snapshot !== previous) return entry.snapshot ?? snapshot;
        if (snapshot.source === 'cache' && previous) return { ...previous, source: 'cache' };
        entry.snapshot = snapshot;
        entry.freshUntil = snapshot.source === 'network' ? Date.now() + snapshotFreshMs : 0;
        return snapshot;
    } catch (error) {
        if (requireFarmScope(port, farm, signal) !== scope || entry.flight !== flight) throw error;
        if (canUseSavedFarm(error) && entry.snapshot) return { ...entry.snapshot, source: 'cache' };
        if ([401, 403].includes(error?.status)) {
            entry.snapshot = null;
            entry.freshUntil = 0;
        }
        throw error;
    } finally {
        if (entry.flight === flight) entry.flight = null;
    }
}

async function readFullFarmSchedule(port, farm, { signal, refresh = false } = {}) {
    const scope = requireFarmScope(port, farm, signal);
    const entry = retainFarmEntry(JSON.stringify([scope, farm]));
    if (!refresh && entry.snapshot && Date.now() < entry.freshUntil) return { ...entry.snapshot, source: 'cache' };
    if (entry.flight?.port === port && entry.flight.signal === signal && !signal?.aborted) return entry.flight.promise;
    const flight = { port, signal };
    entry.flight = flight;
    flight.promise = refreshFarmSnapshot(port, farm, scope, entry, flight, { signal });
    return flight.promise;
}

function replaceFarmGroup(rows, farm, group, confirmedRows) {
    const active = new Map(rows?.filter(row => !row.retired_at && row.sched_planned_qty > 0 && row.planting_group_uid === group)
        .map(row => [row.sched_line_id, row]));
    const replacement = new Map(confirmedRows.map(row => [row.sched_line_id, row]));
    const omitted = [...active.values()].filter(row => !replacement.has(row.sched_line_id));
    const total = confirmedRows.reduce((sum, row) => sum + row.sched_planned_qty, 0);
    if (!group || !rows || !replacement.size || replacement.size !== confirmedRows.length || omitted.length > 1
        || omitted.some(row => !['UNSPLIT', 'OPEN_BALANCE'].includes(row.row_split_role))
        || confirmedRows.some(row => row.warehouseid !== farm || row.planting_group_uid !== group || !active.has(row.sched_line_id)
            || row.row_split_role !== active.get(row.sched_line_id).row_split_role || row.retired_at
            || !(row.sched_planned_qty > 0) || row.group_planned_qty !== total)) {
        throw new Error('Confirmed rows do not match the cached schedule planting group.');
    }
    return rows.flatMap(row => active.has(row.sched_line_id) ? replacement.get(row.sched_line_id) ?? [] : row);
}

function updateFullFarmSchedule(port, farm, group, confirmedRows, visibleRows) {
    const scope = requireFarmScope(port, farm);
    const entry = farmSnapshots.get(JSON.stringify([scope, farm]));
    const rows = entry?.snapshot?.rows;
    const updated = replaceFarmGroup(rows, farm, group, confirmedRows);
    const visible = visibleRows && visibleRows !== rows ? replaceFarmGroup(visibleRows, farm, group, confirmedRows) : updated;
    entry.snapshot = { ...entry.snapshot, rows: updated };
    entry.freshUntil = Date.now() + snapshotFreshMs;
    return visible;
}

function readProvisionalAliases(port, warehouseId, options) {
    return readDivisionSchedule(port, warehouseId, { ...options, provisional: true });
}

function readReconcileIssues(port, { warehouseId, status = 'OPEN', ...options } = {}) {
    if (warehouseId !== undefined) assertScheduleDivision(warehouseId);
    if (!['OPEN', 'RESOLVED', 'IGNORED'].includes(status)) throw new Error('Unknown schedule issue status.');
    return readStagingSchedulePage(port, 'gnc_00_core_schedule_reconcile_issues', {
        ...options, warehouseid: warehouseId, issue_status: status,
    });
}

function retainConfirmedAssignments(port, args, receipt) {
    const entry = farmSnapshots.get(JSON.stringify([port.readScope(), args.p_farm]));
    if (!entry?.snapshot) return;
    const ids = new Set(receipt.lines);
    entry.snapshot = { ...entry.snapshot, rows: entry.snapshot.rows.map(row => ids.has(row.sched_line_id)
        ? { ...row, locationcode: receipt.block } : row) };
}
function plantingOperation(call, command, port) {
    return async (args, options) => {
        assertScheduleDivision(args.p_farm);
        const receipt = await call({ ...args, p_command: command }, options);
        if (command === 'read') {
            const validFarm = Array.isArray(receipt) && receipt.every(row => row?.farmCode === farmCodes[args.p_farm]);
            if (!validFarm) throw new Error('Planting profiles response contains an invalid farm.');
            return receipt;
        }
        if (receipt?.ok !== true || receipt.commandId !== args.p_client_op_id || receipt.farm !== args.p_farm
            || receipt.block !== args.p_block || (command === 'stage' && receipt.stage !== args.p_stage)
            || (command === 'assign' && JSON.stringify(receipt.lines) !== JSON.stringify(args.p_lines))) {
            throw new Error('Planting operation receipt does not match the submitted command.');
        }
        if (command === 'assign') retainConfirmedAssignments(port, args, receipt);
        return receipt;
    };
}

function readPlantingInventory(call, farm, filter, options) {
    assertScheduleDivision(farm);
    const selection = filter.items ? { p_items: filter.items } : { p_block: filter.alpha + filter.number };
    return call({ p_farm: farm, p_command: 'inventory', ...selection }, options).then(lots => {
        if (!Array.isArray(lots) || lots.some(lot => !lot?.uniqueId || lot.farmCode !== farmCodes[farm])) {
            throw new Error('Planting inventory response has an invalid farm or lot.');
        }
        return lots;
    });
}
async function savePlantingType(call, port, args, options) {
    assertScheduleDivision(args.p_farm);
    const receipt = await call({ ...args, p_command: 'type' }, options);
    if (receipt?.ok !== true || receipt.commandId !== args.p_client_op_id || receipt.farm !== args.p_farm
        || receipt.line !== args.p_line || receipt.type !== args.p_type || !receipt.updatedBy || !receipt.updatedAt) {
        throw new Error('Planting type receipt does not match the submitted command.');
    }
    const entry = farmSnapshots.get(JSON.stringify([port.readScope(), args.p_farm]));
    if (entry?.snapshot) entry.snapshot = { ...entry.snapshot, rows: entry.snapshot.rows.map(row =>
        row.sched_line_id === receipt.line ? { ...row, updated_at: receipt.updatedAt,
            source_metadata: { ...row.source_metadata, planting_type: receipt.type,
                planting_type_updated_by: receipt.updatedBy, planting_type_updated_at: receipt.updatedAt } } : row) };
    return receipt;
}
function createProdScheduleApi(port) {
    const read = (relation, options) => readStagingSchedulePage(port, relation, options);
    const rpc = (name, required, optional) => bindStagingScheduleRpc(port, name, required, optional);
    const planting = rpc('staging_planting_ops_v1', ['p_farm', 'p_command'],
        ['p_block', 'p_after', 'p_lines', 'p_stage', 'p_client_op_id', 'p_items', 'p_line', 'p_type', 'p_expected_type']);
    return Object.freeze({
        readSchedule: readDivisionSchedule.bind(null, port),
        readFullFarmSchedule: readFullFarmSchedule.bind(null, port),
        updateFullFarmSchedule: updateFullFarmSchedule.bind(null, port),
        readProvisionalAliases: readProvisionalAliases.bind(null, port),
        readReconcileIssues: readReconcileIssues.bind(null, port),
        readCfLedger: read.bind(null, 'gnc_00_core_prod_sched_cf_ledger'),
        readShiftReservations: read.bind(null, 'gnc_00_core_shift_y_reservations'),
        readCropLineage: read.bind(null, 'gnc_00_core_crop_lineage_events'),
        readBasketLinerBom: read.bind(null, 'gnc_40_nc_basket_liner_bom'),
        readPropagationSpace: read.bind(null, 'gnc_40_nc_prop_space'),
        readPlantingBlocks: plantingOperation(planting, 'read'),
        readPlantingInventory: readPlantingInventory.bind(null, planting),
        savePlantingType: savePlantingType.bind(null, planting, port),
        assignPlantingBlock: plantingOperation(planting, 'assign', port),
        advancePlantingBlock: plantingOperation(planting, 'stage'),
        splitOrMergeCustomerRows: rpc('rpc_split_or_merge_schedule_customer_rows_v1', [
            'p_client_op_id', 'p_warehouseid', 'p_planting_group_uid', 'p_lines',
        ]),
        applyCfChange: rpc('rpc_apply_schedule_cf_change_v1', [
            'p_client_op_id', 'p_warehouseid', 'p_planting_group_uid', 'p_cf_number', 'p_group_qty',
        ]),
        reserveShiftSeasonY: rpc('rpc_reserve_shift_season_y_v1', [
            'p_client_op_id', 'p_warehouseid', 'p_sched_line_id', 'p_y_row_id', 'p_prior_row_id', 'p_units',
        ]),
        completeShiftHaul: rpc('rpc_complete_shift_haul_v1', [
            'p_client_op_id', 'p_reservation_id', 'p_hauled_good', 'p_culled', 'p_released_back',
        ]),
        completePlanting: rpc('rpc_complete_schedule_planting_v1', [
            'p_client_op_id', 'p_warehouseid', 'p_sched_line_id', 'p_planted_on', 'p_units',
        ]),
        advanceCrewGate: rpc('rpc_advance_crew_gate_and_ncr_v1', [
            'p_client_op_id', 'p_warehouseid', 'p_sched_line_id', 'p_gate',
        ], ['p_qty', 'p_method']),
    });
}

const ERP_PO_READ_COLUMNS = 'id,warehouse_id,record_kind,origin_farm,po_number,itemcode,contsize,ordered_qty,received_qty,remaining_po_qty,needed_on,payload';
function getErpFarmReadContracts(farm) {
    if (!['10-PH','60-HL','20-TX','40-NC'].includes(farm)) throw new Error('Unknown ERP farm.');
    return [
        ['inventory',farm === '10-PH' ? 'ph_master_inventory' : 'gnc_all_master_inventory','warehousei','unique_id'],
        ...(farm === '10-PH' ? [['cav','ph_cav_import','warehouseid','unique_id']] : []),
        ['soc','gnc_all_soc_master','warehouseid','unique_id'],
        ['reserves','gnc_all_reserves','warehouseid','unique_id'],
        ['purchaseOrders','gnc_fulfillment_work','warehouse_id','id'],
        ['assigned','ph_inventory_row_assignments','farm_code','master_unique_id'],
        ['defaults','ph_itemcode_default_owners','farm_code','itemcode_normalized']
    ];
}
function erpFarmReadQuery(table,column,order,farm,offset) {
    const allowed=getErpFarmReadContracts(farm).some(row=>row[1]===table && row[2]===column && row[3]===order);
    if (!allowed) throw new Error('Unknown farm dataset.');
    const select=table==='gnc_fulfillment_work' ? ERP_PO_READ_COLUMNS : '*';
    const query=new URLSearchParams({select,order:order+'.asc',offset:String(offset),limit:'1000'});
    if (!['ph_master_inventory','ph_cav_import'].includes(table)) {
        query.set(column,'eq.'+(['farm_code','warehouse_id'].includes(column) ? farm : farm.slice(0,2)));
    }
    if (table==='gnc_fulfillment_work') query.set('record_kind','eq.HL_PO_STAGING');
    return query.toString();
}
