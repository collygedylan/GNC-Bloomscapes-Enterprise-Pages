const SHEAR_STAGES = ['UNSHEARED', 'SHEARED_NEW_GROWTH', 'SHEARED'];
const SHEAR_STAGE_MARKERS = { '#?': 'UNSHEARED', '#G': 'SHEARED_NEW_GROWTH', '#V': 'SHEARED' };
const rotationalShearPullInstruction = '📍 PULL ORDER PRIORITY: 1st Unsheared -> 2nd Sheared w/ New Growth -> 3rd Sheared';
function rotationalShearStage(row) {
    const stage = row.shear_stage ?? row.SHEAR_STAGE;
    const marker = String(row.desigitem ?? row.DESIGITEM ?? '').trim().toUpperCase();
    return stage == null ? SHEAR_STAGE_MARKERS[marker] ?? 'UNSHEARED' : stage;
}
function rotationalShearPullPriority(row) {
    const index = SHEAR_STAGES.indexOf(rotationalShearStage(row));
    return index < 0 ? 4 : index + 1;
}
function hasRotationalShearStage(row) {
    const marker = String(row.desigitem ?? row.DESIGITEM ?? '').trim().toUpperCase();
    return Object.hasOwn(SHEAR_STAGE_MARKERS, marker)
        || [2, 3].includes(rotationalShearPullPriority(row))
        || Boolean(row.shear_list_queued ?? row.SHEAR_LIST_QUEUED)
        || Number(row.shear_pass_no ?? row.SHEAR_PASS_NO) > 0;
}

function shearStock(value) {
    const qty = typeof value === 'string' && value.trim() ? Number(value.replaceAll(',', '')) : value;
    return Number.isSafeInteger(qty) && qty >= 0 ? qty : null;
}

function readShearStock(row) {
    return row.on_hand ?? row.ptronhand ?? row.PTRONHAND ?? row.ON_HAND;
}

function isActiveShearStock(row) {
    return row && !row.retired_at && !row.archived_at && row.active !== false && row.is_active !== false
        && row.present !== false && row.erp_source_present !== false && !row.is_archived_donor;
}

function collectShearStock(rows, readStock = readShearStock) {
    const entries = [];
    const seen = new Set();
    for (const row of rows) {
        if (!isActiveShearStock(row)) continue;
        const key = row.unique_id ?? row.UNIQUE_ID ?? row.row_id ?? row;
        if (seen.has(key)) continue;
        seen.add(key);
        const priority = rotationalShearPullPriority(row);
        const quantity = shearStock(readStock(row));
        if (priority > 3 || quantity === null) return null;
        entries.push({ row, priority, quantity });
    }
    return entries;
}

function shearStageTotals(entries) {
    const totals = [0, 0, 0];
    for (const { priority, quantity } of entries) totals[priority - 1] += quantity;
    return totals;
}

function shearReview(row) {
    return shearStock(row.ptrreviewed ?? row.PTRREVIEWED ?? row.ptrreview ?? row.PTRREVIEW) ?? 0;
}

function shearAvailable(row) {
    return row.ptravailable ?? row.PTRAVAILABLE ?? row.available ?? row.AVAILABLE;
}

function stageShearMetrics(entries, [unsheared, newGrowth], [afterU, afterNG, cut], allowReviewSpill) {
    const reviewTotal = entries.reduce((sum, { row }) => sum + shearReview(row), 0);
    if (reviewTotal > afterU + afterNG + cut) return null;
    const maxSafeCut = Math.max(0, unsheared + afterNG - reviewTotal);
    if (cut > maxSafeCut && !allowReviewSpill) return { code: 'SHEAR_CUTS_INTO_COMMITTED_REVIEW', maxSafeCut };
    const priorAvailable = entries.reduce((sum, { row, priority }) => priority === 3 ? sum
        : sum + (shearStock(shearAvailable(row)) ?? 0), 0);
    const priorPullable = unsheared + newGrowth;
    const hold = Math.max(0, priorPullable - Math.min(priorPullable, reviewTotal) - priorAvailable);
    const reviewU = Math.min(afterU, reviewTotal);
    const reviewNG = Math.min(afterNG, reviewTotal - reviewU);
    const holdU = Math.min(afterU - reviewU, hold);
    const stageQuantities = {
        UNSHEARED: { on_hand: afterU, review: reviewU, available: afterU - reviewU - holdU },
        SHEARED_NEW_GROWTH: { on_hand: afterNG, review: reviewNG,
            available: Math.max(0, afterNG - reviewNG - (hold - holdU)) },
        SHEARED: { on_hand: cut, review: reviewTotal - reviewU - reviewNG, available: 0 },
    };
    return { stageQuantities };
}

function shearPullCapacity(row, limit) {
    const onHand = shearStock(readShearStock(row));
    const available = shearAvailable(row);
    const legacy = available == null && !shearReview(row);
    if (onHand === null) return legacy ? limit : 0;
    if (!legacy && rotationalShearPullPriority(row) === 3) return 0;
    return Math.min(limit, shearStock(available) ?? onHand, Math.max(0, onHand - shearReview(row)));
}

function shearSlice(basis, pct) {
    return Math.round(pct >= 32.5 && pct <= 33.83 ? basis / 3 : basis * pct / 100);
}
function previewRotationalShearPass(rowsAtLoc, pctSheared, options = {}) {
    const { basisMode = 'CYCLE_BASELINE', cycleBaselineQty, allowReviewSpill = false } = options;
    if (!Number.isFinite(pctSheared) || pctSheared < 0.01 || pctSheared > 100
        || !['CYCLE_BASELINE', 'CURRENT_LOC_ON_HAND'].includes(basisMode)) return null;
    const entries = collectShearStock(rowsAtLoc);
    if (!entries?.length) return null;
    const [unsheared, newGrowth, fresh] = shearStageTotals(entries);
    const aggLocOnHand = unsheared + newGrowth + fresh;
    const captured = entries.reduce((max, { row }) => Math.max(max, shearStock(row.shear_cycle_baseline_qty
        ?? row.SHEAR_CYCLE_BASELINE_QTY) ?? 0), 0);
    const basis = basisMode === 'CURRENT_LOC_ON_HAND' ? aggLocOnHand
        : (shearStock(cycleBaselineQty) ?? (captured || aggLocOnHand));
    const slice = shearSlice(basis, pctSheared);
    if (!slice || !unsheared) return null;
    const newlyShearedQty = Math.abs(unsheared - slice) <= 2 ? unsheared : Math.min(unsheared, slice);
    const remaining = unsheared - newlyShearedQty;
    const metrics = stageShearMetrics(entries, [unsheared, newGrowth],
        [remaining, newGrowth + fresh, newlyShearedQty], allowReviewSpill === true);
    if (!metrics || metrics.code) return metrics;
    return { aggLocOnHand, unshearedQty: remaining, shearedNewGrowthQty: newGrowth + fresh, shearedQty: newlyShearedQty,
        promotedToNewGrowthQty: fresh, newlyShearedQty, ...metrics };
}

function remainingShearPhotoMatch(row, units) {
    const quantity = shearStock(row.loc_photo_match ?? row.LOC_PHOTO_MATCH ?? row.loc_match_qty ?? row.LOC_MATCH_QTY);
    return quantity === null ? null : Math.max(0, quantity - units);
}

function shearPullTieBreak(left, right) {
    const id = row => String(row.unique_id ?? row.UNIQUE_ID ?? row.row_id ?? row.row_discriminator_key ?? '');
    const a = id(left.row), b = id(right.row);
    return left.priority - right.priority || (a < b ? -1 : Number(a > b));
}
function allocateOrderAcrossShearStages(rowsAtLoc, requestedQty, readStock) {
    const entries = collectShearStock(rowsAtLoc, readStock);
    if (!entries || !Number.isSafeInteger(requestedQty) || requestedQty < 0) return null;
    const allocations = [];
    let remaining = requestedQty;
    for (const { row, priority, quantity } of entries.sort(shearPullTieBreak)) {
        if (!remaining) break;
        const units = Math.min(remaining, shearPullCapacity(row, quantity));
        if (!units) continue;
        allocations.push({ row, priority, units, locPhotoMatchAfterPull: remainingShearPhotoMatch(row, units) });
        remaining -= units;
    }
    return { allocations, unfilledQty: remaining, usesFreshlyShearedFallback: allocations.some(pull => pull.priority === 3) };
}

function collectCanonicalInventoryPhotos(target, ranked, depleted, dependencies) {
    const { val, getPhotoUrlList, getPhotoEntryDateMs } = dependencies;
    const photos = new Map();
    for (const source of [target, ...(depleted ? [] : ranked)]) {
        const raw = [source.PHOTOS, source.photos].flatMap(parseCanonicalPhotoMetadata);
        const urls = ['PHOTO_LINK', 'SAVED_PHOTO_LINK', 'PHOTOS', 'PHOTO_URL'].flatMap(key => getPhotoUrlList(val(source, key)));
        for (const url of urls) {
            const stamp = getPhotoEntryDateMs(url, source);
            if (source !== target && (!Number.isFinite(stamp) || stamp > Date.now() || Date.now() - stamp > 10 * 86400000)) continue;
            if (photos.has(url)) continue;
            const metadata = raw.find(entry => entry && typeof entry === 'object' && getPhotoUrlList([entry]).includes(url));
            photos.set(url, canonicalPhotoMetadataValue(metadata, url, stamp));
        }
    }
    return photos;
}

function canonicalPhotoMetadataValue(metadata, url, stamp) {
    if (metadata) return { ...metadata };
    return Number.isFinite(stamp) ? { url, date: new Date(stamp).toISOString() } : url;
}

function parseCanonicalPhotoMetadata(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim().startsWith('[')) return [];
    try { return JSON.parse(value); } catch { return []; }
}
function applyCanonicalInventoryPhotos(result, photos, dependencies) {
    if (!photos.size) return;
    const { val, getPhotoRetentionFallbackDateMs } = dependencies;
    result.PHOTO_LINK = result.photo_link = result.SAVED_PHOTO_LINK = [...photos.keys()].join(',');
    result.PHOTOS = result.photos = [...photos.values()];
    result.PHOTO_URL = result.photo_url = [...photos.keys()][0];
    const stamp = getPhotoRetentionFallbackDateMs(result);
    if (!String(val(result, 'PHOTO_DATE')).trim() && Number.isFinite(stamp)) result.PHOTO_DATE = result.photo_date = new Date(stamp).toISOString();
}

const STATION_BY_FARM = Object.freeze({
    '10-PH': 'park_hill_ok',
    '60-HL': 'hidden_lake_ok',
    '20-TX': 'tx_division',
    '40-NC': 'nc_division',
});
const DAY = 86400000;
const MAX_FORECAST_DAYS = 730;
function cropWeatherStation(row) {
    return STATION_BY_FARM[bloomscapesRowFarm(row, '')] ?? '';
}
function advanceCropDate(date, days) {
    return new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
}
function effectiveCropPlantDate(row) {
    const date = row.actual_planted_date ?? row.effective_plant_date ?? row.target_plant_date;
    return isExactScheduleDate(date) ? date : null;
}
function calculateDailyBase50Gdd(highF, lowF) {
    if (!Number.isFinite(highF) || !Number.isFinite(lowF) || highF < lowF) return null;
    return Math.max(0, (highF + lowF) / 2 - 50);
}

function weatherDays(rows, station) {
    const days = new Map();
    if (!station) return days;
    for (const row of rows) {
        const date = row.date ?? row.observed_on;
        const key = row.station_key ?? cropWeatherStation(row);
        const gdd = calculateDailyBase50Gdd(row.temperature_high_f ?? row.high_f, row.temperature_low_f ?? row.low_f);
        if (key !== station || !isExactScheduleDate(date) || gdd === null) continue;
        days.set(date, days.has(date) && days.get(date) !== gdd ? null : gdd);
    }
    return days;
}

function averageGdd(days) {
    return days.length ? days.reduce((sum, gdd) => sum + gdd, 0) / days.length : null;
}

function stationCurve(observations, asOf) {
    const monthly = new Map();
    const recent = [];
    const recentStart = advanceCropDate(asOf, -29);
    for (const [date, gdd] of observations) {
        if (date > asOf || gdd === null) continue;
        const month = date.slice(5, 7);
        if (!monthly.has(month)) monthly.set(month, []);
        monthly.get(month).push(gdd);
        if (date >= recentStart) recent.push(gdd);
    }
    const monthRates = new Map([...monthly].map(([month, readings]) => [month, averageGdd(readings)]));
    const rolling = averageGdd(recent);
    return date => monthRates.get(date.slice(5, 7)) ?? rolling;
}
function createCropGddCalendar(row, { asOf, weatherRows = [], forecastRows = [] } = {}) {
    const station = cropWeatherStation(row);
    if (!station || !isExactScheduleDate(asOf)) return null;
    const observed = weatherDays(weatherRows, station);
    const forecast = weatherDays(forecastRows, station);
    const curve = stationCurve(observed, asOf);
    return {
        asOf,
        through: advanceCropDate(asOf, MAX_FORECAST_DAYS),
        dailyGdd(date) {
            if (date <= asOf) return observed.get(date) ?? null;
            return forecast.has(date) ? forecast.get(date) : curve(date);
        },
    };
}
function accumulateCropGdd(calendar, start, end) {
    if (!calendar || !isExactScheduleDate(start) || !isExactScheduleDate(end) || end > calendar.through) return null;
    let sum = 0;
    for (let day = start; day <= end; day = advanceCropDate(day, 1)) {
        const gdd = calendar.dailyGdd(day);
        if (gdd === null) return null;
        sum += gdd;
    }
    return roundScheduleDecimal(sum);
}

function positiveGdd(value) {
    return Number.isFinite(value) && value > 0 ? value : null;
}
function projectCropGddThresholdDate(calendar, start, target) {
    if (!calendar || !isExactScheduleDate(start) || !positiveGdd(target)) return null;
    let sum = 0;
    for (let day = start; day <= calendar.through; day = advanceCropDate(day, 1)) {
        const gdd = calendar.dailyGdd(day);
        if (gdd === null) return null;
        sum += gdd;
        if (sum >= target) return day;
    }
    return null;
}
function cropGddTargets(row, profiles = []) {
    const method = row.plant_method ?? row.source;
    const exact = profiles.filter(profile => method && row.contsize && row.itemcode
        && cropWeatherStation(row) && cropWeatherStation(profile) === cropWeatherStation(row)
        && profile.itemcode === row.itemcode && profile.contsize === row.contsize && profile.plant_method === method);
    const agreed = key => {
        const values = new Set(exact.map(profile => positiveGdd(profile[key])).filter(value => value !== null));
        return values.size > 1 ? null : values.values().next().value ?? null;
    };
    return {
        retail: agreed('gdd_to_retail_ready'),
        shift: agreed('gdd_to_shift_ready'),
        shear: agreed('gdd_between_shears'),
        recovery: agreed('recovery_gdd_target'),
    };
}
function cropRequestedShipDate(order) {
    const date = order.requested_ship_date ?? order.requestdate;
    return isExactScheduleDate(date) ? date : null;
}
function cropDemandSourceRow(order) {
    if (!order.payload) return order;
    return { ...order.payload, ...order, unique_id: order.row_id ?? order.payload.unique_id };
}

function overlapsShearCrop(order, row) {
    const ordered = order.quantityordered == null ? null : Number(order.quantityordered);
    const shipped = Number(order.quantityshipped ?? 0);
    return cropWeatherStation(order) === cropWeatherStation(row) && order.itemcode === row.itemcode
        && (!order.locationcode || !row.locationcode || order.locationcode === row.locationcode)
        && !(Number.isFinite(ordered) && Number.isFinite(shipped) && ordered <= shipped);
}

function shearLoadConflict(row, calendar, orders, recovery, horizon, shearOn) {
    if (!calendar || !recovery || !isExactScheduleDate(shearOn) || shearOn < calendar.asOf) return null;
    const end = advanceCropDate(shearOn, horizon);
    const dates = orders.map(cropDemandSourceRow).filter(order => overlapsShearCrop(order, row)).map(cropRequestedShipDate)
        .filter(day => day && day >= shearOn && day <= end).sort();
    for (const shipDate of new Set(dates)) {
        const availableGdd = accumulateCropGdd(calendar, shearOn, advanceCropDate(shipDate, -1));
        if (availableGdd !== null && availableGdd < recovery) return { shipDate, availableGdd, recoveryGddTarget: recovery };
    }
    return null;
}

function rotationalOutboundLine(source, row, start, end) {
    const order = cropDemandSourceRow(source);
    const day = cropRequestedShipDate(order);
    if (!day || day < start || day > end || !overlapsShearCrop(order, row)) return null;
    const ordered = Number(order.quantityordered ?? order.requested_qty);
    const shipped = Number(order.quantityshipped ?? 0);
    return Number.isSafeInteger(ordered) && Number.isSafeInteger(shipped) && shipped >= 0 && ordered > shipped
        ? { day, units: ordered - shipped } : null;
}

function rotationalShearLoadConflict(row, orders, shearOn, horizon, rotation) {
    const { rowsAtLoc, pctSheared } = rotation;
    if (!Array.isArray(rowsAtLoc) || !isExactScheduleDate(shearOn)) return null;
    const local = rowsAtLoc.filter(candidate => canonicalInventorySameLocation(candidate, row));
    const preview = previewRotationalShearPass(local, pctSheared, rotation);
    if (!preview || preview.code) return null;
    const after = preview.unshearedQty + preview.shearedNewGrowthQty;
    const before = after + preview.newlyShearedQty - preview.promotedToNewGrowthQty;
    if (before <= after) return null;
    const end = advanceCropDate(shearOn, horizon);
    const affected = orders.map(order => rotationalOutboundLine(order, row, shearOn, end))
        .filter(Boolean).sort((a, b) => a.day.localeCompare(b.day));
    const totalDemand = affected.reduce((sum, load) => sum + load.units, 0);
    if (totalDemand <= after || totalDemand > before) return null;
    let demand = 0;
    const first = affected.find(load => (demand += load.units) > after);
    return { shipDate: first.day, demandQty: totalDemand, pullableQtyAfterPass: after };
}
function evaluateCropGddLifecycle(row, input = {}) {
    const { asOf, profiles, orders = [], shearOn = asOf } = input;
    const calendar = input.calendar ?? createCropGddCalendar(row, input);
    const { retail, shift, shear, recovery } = cropGddTargets(row, profiles);
    const recoveryTarget = positiveGdd(input.recoveryGddTarget ?? recovery);
    const planted = effectiveCropPlantDate(row);
    const sheared = isExactScheduleDate(row.last_sheared_date) && row.last_sheared_date >= planted
        ? row.last_sheared_date : null;
    const cumGddSincePlant = accumulateCropGdd(calendar, planted, asOf);
    const nextShearDate = projectCropGddThresholdDate(calendar, sheared ?? planted, shear);
    const horizon = input.lookaheadDays === 7 ? 7 : 14;
    const conflict = input.rotation ? rotationalShearLoadConflict(row, orders, shearOn, horizon, input.rotation)
        : shearLoadConflict(row, calendar, orders, recoveryTarget, horizon, shearOn);
    const gddReadinessPct = retail && cumGddSincePlant !== null
        ? Math.min(100, roundScheduleDecimal(cumGddSincePlant * 100 / retail)) : null;
    return {
        effectivePlantDate: planted,
        cumGddSincePlant,
        gddReadinessPct,
        projectedReadyDate: projectCropGddThresholdDate(calendar, planted, retail),
        readyToShiftDate: projectCropGddThresholdDate(calendar, planted, shift),
        nextShearDate,
        flushReadyDate: sheared ? projectCropGddThresholdDate(calendar, sheared, recoveryTarget) : null,
        shearForecastBadge: nextShearDate ? 'NEXT SHEAR ' + nextShearDate : null,
        doNotShearConflict: Boolean(conflict),
        shearConflictBanner: conflict ? '🛑 DO NOT SHEAR — RESERVE/LOAD SHIPPING ' + conflict.shipDate : null,
        shearConflict: conflict,
    };
}
