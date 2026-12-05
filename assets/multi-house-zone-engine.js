const SCOUTING_REASONS = [
    [/\b(phytophthora|pythium|root rot)\b/i, 'Inspect roots and crowns in wet or slow-draining areas.'],
    [/\b(powdery mildew|downy mildew|botrytis|leaf spot|disease|pathogen)\b/i, 'Inspect symptomatic foliage, interior canopies and shaded edges.'],
    [/\b(spider mites?|mites?|aphids?|scale insects?|whitefl(?:y|ies)|mealybugs?|thrips|weevils?|pest)\b/i, 'Inspect affected plants and record the pest and location.'],
];

function scoutingReason(reason, category) {
    const text = String(reason ?? '');
    for (const [pattern, action] of SCOUTING_REASONS) {
        const match = text.match(pattern);
        if (match) return { pathogenOrPest: match[0].toLowerCase(), scoutingAction: action };
    }
    if (/^(pest|disease|pathogen)$/i.test(String(category ?? ''))) {
        return { pathogenOrPest: String(category).toLowerCase(), scoutingAction: 'Scout the affected bed and document symptoms.' };
    }
    return null;
}

function normalizedGenus(row) {
    return String(row.genus ?? row.genusname ?? '').trim().toUpperCase();
}

function sameRiskFarm(row, other) {
    const farm = bloomscapesRowFarm(row, '');
    return !!farm && farm === bloomscapesRowFarm(other, '');
}

function sameRiskSite(row, other) {
    const zone = other.house_zone;
    return sameRiskFarm(row, other) && !!row.locationcode && normalizeCanonicalInventoryLocation(row.locationcode) === normalizeCanonicalInventoryLocation(other.locationcode)
        && (!zone || zone === 'FULL_BLOCK' || zone === row.house_zone);
}

function isSiteFactor(value) {
    return value === true || /^(Y|YES|TRUE|HIGH|MODERATE|FLOOD|FLOOD_PRONE|PERMANENT|FULL_SHADE)$/i.test(String(value ?? '').trim());
}

function siteFactors(row, bed) {
    const matching = bed && sameRiskSite(row, bed) ? bed : {};
    const flood = isSiteFactor(row.drainage_flood_risk ?? matching.drainage_flood_risk);
    const shade = isSiteFactor(row.permanent_shade ?? matching.permanent_shade);
    return {
        flood, shade,
        label: [flood && 'FLOOD RISK', shade && 'PERMANENT SHADE'].filter(Boolean).join(' + ') || null,
        exposureCode: row.exposure_code ?? matching.exposure_code ?? null,
    };
}

function evidenceMonth(row) {
    const day = String(row.holdstopbegindate ?? '').slice(0, 10);
    return isExactScheduleDate(day) ? Number(day.slice(5, 7)) : null;
}

function historyWindow(record, context) {
    const month = evidenceMonth(record);
    if (month && context.calendarMonth && month !== context.calendarMonth) return null;
    const start = context.historyPlantDates?.get(record.unique_id);
    const end = String(record.holdstopbegindate ?? '').slice(0, 10);
    const gdd = start && start <= end ? accumulateCropGdd(context.calendar, start, end) : null;
    const band = gdd === null ? null : [Math.floor(gdd / 100) * 100, Math.floor(gdd / 100) * 100 + 100];
    const current = context.cumGddSincePlant;
    if (band && isScheduleNumber(current) && (current < band[0] || current >= band[1])) return null;
    return { calendarMonth: month, gddMin: band?.[0] ?? null, gddMaxExclusive: band?.[1] ?? null };
}

function summaryCategory(record, summaries, hasExactItem) {
    if (!hasExactItem) return null;
    const summary = summaries.find(row => row.itemcode === record.itemcode);
    return summary?.current_holdstopreason === record.holdstopreason ? summary.current_reason_category : null;
}

function historyEvidence(row, record, input, context) {
    if (!sameRiskFarm(row, record)) return null;
    const hasExactItem = record.itemcode === row.itemcode;
    const site = sameRiskSite(row, record);
    const genus = normalizedGenus(row);
    if (!site && !hasExactItem && (!genus || genus !== normalizedGenus(record))) return null;
    const reason = scoutingReason(record.holdstopreason, summaryCategory(record, input.summaries ?? [], hasExactItem));
    const window = reason && historyWindow(record, context);
    return window ? { ...reason, window, score: site && hasExactItem ? 3 : 1 } : null;
}

function profileEvidence(row, profile) {
    if (!sameRiskSite(row, profile) || row.itemcode !== profile.itemcode || !(profile.blocked_row_count > 0)) return null;
    const reason = scoutingReason(null, profile.hold_category);
    return reason ? { ...reason, score: 3, window: { calendarMonth: null, gddMin: null, gddMaxExclusive: null } } : null;
}

function rankScoutingEvidence(evidence, site, context) {
    const rank = new Map();
    for (const match of evidence) {
        const { pathogenOrPest, scoutingAction, window, score } = match;
        const key = JSON.stringify([pathogenOrPest, window]);
        const adjusted = score + Number(site.flood) + Number(site.shade);
        if ((rank.get(key)?.score ?? 0) >= adjusted) continue;
        const alert = {
            pathogenOrPest, scoutingAction,
            riskLevel: adjusted >= 4 ? 'HIGH' : adjusted >= 2 ? 'MODERATE' : 'LOW',
            matchedWindow: { ...window, cumGddSincePlant: context.cumGddSincePlant ?? null, exposureCode: site.exposureCode },
            floodOrShadeAmplifier: site.label,
        };
        rank.set(key, { score: adjusted, alert });
    }
    return [...rank.values()]
        .sort((a, b) => b.score - a.score || a.alert.pathogenOrPest.localeCompare(b.alert.pathogenOrPest))
        .map(entry => entry.alert);
}
function evaluatePestLocationRisk(row, input = {}) {
    if (!row.itemcode || !row.locationcode || !bloomscapesRowFarm(row, '')) return [];
    const { calendarMonth, cumGddSincePlant, calendar, historyPlantDates } = input;
    const context = { calendarMonth, cumGddSincePlant, calendar, historyPlantDates };
    const site = siteFactors(row, input.bed);
    const profiles = (input.profiles ?? []).map(profile => profileEvidence(row, profile));
    const history = (input.history ?? []).map(record => historyEvidence(row, record, input, context));
    return rankScoutingEvidence([...profiles, ...history].filter(Boolean), site, context);
}

const DISCRIMINATORS = [
    'warehouseid', 'itemcode', 'locationcode', 'lotcode', 'source', 'effective_plant_date',
    'house_zone', 'source_cont_or_cell', 'desigcust', 'desigitem', 'sched_line_id',
];
function scheduleDiscriminatorKey(row) {
    return '[' + DISCRIMINATORS.map(field => JSON.stringify(row[field] ?? null)).join(', ') + ']';
}
function isScheduleNumber(value) {
    return Number.isFinite(value) && value >= 0;
}
function roundScheduleDecimal(value) {
    const cents = value * 100;
    return Math.round(cents + cents * Number.EPSILON) / 100;
}
function isExactScheduleDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function mediaVolume(row, container, units) {
    const ccy = row.source === 'SH' || row.plant_method === 'SH'
        ? container?.shift_ccy_by_donor?.[row.donor_contsize + '/S']
        : container?.direct_ccy;
    return isScheduleNumber(ccy) && ccy > 0 ? roundScheduleDecimal(units / ccy) : null;
}

function scaledQuantity(base, rate, round = Math.round) {
    return isScheduleNumber(base) && isScheduleNumber(rate) ? round(base * rate) : null;
}

function ncAmendments(media, rates) {
    return {
        sand_yds: scaledQuantity(media, rates?.sand_yds_per_yd, roundScheduleDecimal),
        coir_yds: scaledQuantity(media, rates?.coir_yds_per_yd, roundScheduleDecimal),
        lime_lbs: scaledQuantity(media, rates?.lime_lbs_per_yd, roundScheduleDecimal),
        micronutrients_lbs: scaledQuantity(media, rates?.micronutrients_lbs_per_yd, roundScheduleDecimal),
        also4_lbs: scaledQuantity(media, rates?.also4_lbs_per_yd, roundScheduleDecimal),
    };
}
function calculateScheduleFormulas(row, inputs = {}) {
    const units = row.sched_planned_qty;
    const propagationUnits = inputs.propagation_units ?? units;
    const media = isScheduleNumber(units) ? mediaVolume(row, inputs.container, units) : null;
    const cull = isScheduleNumber(inputs.cull_factor_pct) ? 1 + inputs.cull_factor_pct / 100 : null;
    const cuttings = scaledQuantity(propagationUnits, inputs.cuttings_per_liner, value => value * 1.10);
    const weight = inputs.window_shares?.[inputs.ddc_window_index];
    const beds = isScheduleNumber(units) && isScheduleNumber(row.cpb) && row.cpb > 0
        ? roundScheduleDecimal(units / row.cpb) : null;
    return {
        row_discriminator_key: scheduleDiscriminatorKey(row),
        media_yds: media,
        fert_lbs: scaledQuantity(media, inputs.fert_rate_lbs_yd ?? row.fert_lbs_per_yd, roundScheduleDecimal),
        nc_amendments: row.warehouseid === 40 ? ncAmendments(media, inputs.nc_amendment_rates) : null,
        x_liners_required: scaledQuantity(propagationUnits, 1.05),
        x_cut_required: cuttings === null ? null : Math.round(cuttings),
        gross_y_reserve_qty: scaledQuantity(units, cull),
        beds_required: beds,
        suggested_qty: scaledQuantity(inputs.ddc_total_qty ?? row.demand_qty, weight),
    };
}

const ZONE_NAMES = new Set(['NORTH', 'CENTER', 'SOUTH', 'EAST', 'WEST', 'FULL_BLOCK']);

function inService(row) {
    return row && !row.retired_at && !row.retiredAt && row.active !== false && row.is_active !== false && row.present !== false;
}
function canonicalPhysicalInventoryMembers(rows) {
    const physical = rows.flatMap(row => row?.__physicalInventoryRows?.length ? row.__physicalInventoryRows : [row]);
    const members = new Map();
    for (const row of physical.filter(inService)) {
        const key = discriminatedInventoryKey(row) || canonicalInventoryRowUid(row) || row;
        if (!members.has(key)) members.set(key, row);
    }
    return [...members.values()];
}
function sumDiscriminatedLocationStock(target, rows, readStock) {
    const local = rows.filter(row => canonicalInventorySameLocation(row, target));
    const members = canonicalPhysicalInventoryMembers(local);
    const values = members.map(readStock);
    return values.length && values.every(value => value !== null) ? values.reduce((total, stock) => total + stock, 0) : null;
}

function blockKey(row) {
    const location = canonicalInventoryValue(row, 'LOCATIONCODE');
    const inferred = String(location).match(/^([A-Z]+)\.?([0-9]+)/i);
    const alpha = row.blockalpha ?? row.block_letter ?? inferred?.[1];
    const number = row.blocknumber ?? row.bed_identifier ?? inferred?.[2];
    return alpha && /^\d+$/.test(String(number)) ? String(alpha).toUpperCase() + String(number).padStart(2, '0') : '';
}

function sameBlock(row, other) {
    const farm = bloomscapesRowFarm(row, '');
    const key = blockKey(row);
    return !!key && !!farm && farm === bloomscapesRowFarm(other, '') && key === blockKey(other);
}

function zoneTokens(value) {
    return [...new Set(String(value ?? '').toUpperCase().replace(/\b(NORTH|CENTER|SOUTH|EAST|WEST) HOUSE\b/g, '$1')
        .replace(/HOUSE[ -](\d+)/g, 'HOUSE_$1').split(/\s*(?:&|,|\+|\/|\bAND\b)\s*/).map(token => token.trim()).filter(Boolean))];
}

function knownHouseZone(token, count, orientation) {
    const houseNumber = token.match(/^HOUSE_([1-9]\d*)$/)?.[1];
    if (houseNumber) return !count || Number(houseNumber) <= count;
    if (!ZONE_NAMES.has(token)) return false;
    if (orientation === 'NORTH_SOUTH' && ['EAST', 'WEST'].includes(token)) return false;
    return orientation !== 'EAST_WEST' || !['NORTH', 'SOUTH'].includes(token);
}

function houseZones(row, bed) {
    const count = Number(bed?.house_count ?? row.house_count);
    const orientation = String(bed?.house_orientation ?? row.house_orientation ?? '').trim().toUpperCase().replace(/[-\s]+/g, '_');
    const explicit = canonicalInventoryValue(row, 'HOUSE_ZONE');
    const directoryZone = bed?.house_zone === 'FULL_BLOCK' && count > 1 ? '' : bed?.house_zone;
    const zones = zoneTokens(explicit || directoryZone || (count > 1 ? '' : 'FULL_BLOCK'));
    return zones.every(token => knownHouseZone(token, count, orientation)) ? zones : [];
}

function cohortKind(row) {
    const cohort = normalizeCanonicalInventoryPart(canonicalInventoryValue(row, 'CROP_COHORT'));
    if (cohort === '>' || cohort === 'CARRYOVER') return 'CARRYOVER';
    return ['NEW_CROP', 'NCR_EARLY'].includes(cohort) ? cohort : '';
}

function preNcr(row) {
    return ['NEW_CROP', 'NCR_EARLY'].includes(cohortKind(row)) && !row.ncr_completed_at;
}

function cohortDescription(row) {
    if (cohortKind(row) === 'CARRYOVER') return 'CARRY-OVER (>)';
    if (cohortKind(row) === 'NCR_EARLY') return preNcr(row) ? 'NCR EARLY (Pre-NCR)' : 'NCR EARLY';
    if (cohortKind(row) === 'NEW_CROP') return preNcr(row) ? 'NEW CROP (Pre-NCR)' : 'NEW CROP';
    return '';
}

function displayHouseZones(zones) {
    if (!zones.length) return 'HOUSE ZONE UNCONFIRMED';
    if (zones.length === 1 && !zones[0].includes('_')) return zones[0] + ' HOUSE';
    return zones.join(' & ').replaceAll('_', ' ');
}

function lockedZoneHints(siblings, bed) {
    return siblings.map(row => {
        const zone = displayHouseZones(houseZones(row, bed)).replace(/\b[A-Z]+\b/g, word => word[0] + word.slice(1).toLowerCase());
        const lot = canonicalInventoryLot(row);
        return zone + ' (New Crop' + (lot ? ' ' + lot : '') + ')';
    });
}
function resolveMultiHousePullZone(row, { beds = [], blockRows = [] } = {}) {
    const block = blockKey(row);
    if (!block) return { houseZoneBadge: null, pullZoneInstruction: null };
    const bed = beds.find(entry => sameBlock(row, entry) && ['FULL_BLOCK', ''].includes(entry.house_zone ?? ''))
        ?? beds.find(entry => sameBlock(row, entry) && entry.house_zone === canonicalInventoryValue(row, 'HOUSE_ZONE'));
    const zones = houseZones(row, bed);
    const label = displayHouseZones(zones);
    const cohort = cohortDescription(row);
    const locked = canonicalPhysicalInventoryMembers(blockRows).filter(other => sameBlock(row, other) && preNcr(other));
    const hasConflict = locked.some(other => {
        const occupied = houseZones(other, bed);
        return !occupied.length || occupied.includes('FULL_BLOCK') || zones.includes('FULL_BLOCK') || zones.some(zone => occupied.includes(zone));
    });
    if (!cohort && zones[0] === 'FULL_BLOCK' && !locked.length) return { houseZoneBadge: null, pullZoneInstruction: null };
    const start = '📍 PULL ZONE: ' + block + ' — ';
    const excluded = [...new Set(lockedZoneHints(locked, bed))].join('; ');
    return {
        houseZoneBadge: [block, label, cohort].filter(Boolean).join(' • '),
        pullZoneInstruction: preNcr(row) || hasConflict || !zones.length
            ? start + 'HOLD • ' + label + (preNcr(row) || hasConflict ? ' (Pre-NCR)' : '')
            : start + label + (zones.includes('FULL_BLOCK') ? '' : ' ONLY') + (excluded ? ' • Do NOT pull ' + excluded : ''),
    };
}
function projectMultiHouseInventoryFields(row, input = {}) {
    const { gdd, pest, beds, blockRows } = input;
    const { houseZoneBadge, pullZoneInstruction } = resolveMultiHousePullZone(row, { beds, blockRows });
    const clocks = gdd ? evaluateCropGddLifecycle(row, gdd) : {};
    const cumGddSincePlant = clocks.cumGddSincePlant ?? row.cum_gdd_since_plant ?? null;
    const alerts = pest ? evaluatePestLocationRisk(row, { ...pest, cumGddSincePlant }) : [];
    return {
        rowDiscriminatorKey: physicalRowDiscriminator(row) || null,
        houseZoneBadge,
        pullZoneInstruction: hasRotationalShearStage(row) && !pullZoneInstruction?.includes('HOLD')
            ? [pullZoneInstruction, rotationalShearPullInstruction].filter(Boolean).join(' • ') : pullZoneInstruction,
        desigcust: canonicalInventoryValue(row, 'DESIGCUST') || null,
        effectivePlantDate: clocks.effectivePlantDate ?? effectiveCropPlantDate(row),
        cumGddSincePlant,
        gddReadinessPct: clocks.gddReadinessPct ?? null,
        projectedReadyDate: clocks.projectedReadyDate ?? row.projected_ready_date ?? null,
        shearForecastBadge: clocks.shearForecastBadge ?? (row.projected_shear_date ? 'NEXT SHEAR ' + row.projected_shear_date : null),
        doNotShearConflict: clocks.doNotShearConflict ?? false,
        shearConflictBanner: clocks.shearConflictBanner ?? null,
        pestAlertBadge: alerts[0] ? alerts[0].riskLevel + ' • ' + alerts[0].pathogenOrPest : row.pest_risk ?? null,
    };
}
function resolveDiscriminatedInventoryTarget(row, indexed, byItem) {
    const discriminator = physicalRowDiscriminator(row);
    const key = discriminatedInventoryKey(row);
    if (!key || (!discriminator && canonicalInventoryLinkedUid(row))) return indexed;
    if (indexed && discriminatedInventoryKey(indexed) === key) return indexed;
    const table = normalizeCanonicalInventoryPart(canonicalInventoryValue(row, 'SOURCE_TABLE'));
    if (!discriminator && canonicalInventoryRowUid(row) && table === 'PH_MASTER_INVENTORY') return null;
    const code = normalizeCanonicalInventoryPart(canonicalInventoryValue(row, 'ITEMCODE'));
    const candidates = canonicalPhysicalInventoryMembers(byItem.get(code) ?? []);
    return candidates.find(candidate => discriminatedInventoryKey(candidate) === key) ?? null;
}
