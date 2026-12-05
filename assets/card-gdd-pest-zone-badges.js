const cardShearTierLabels = ['Tier 1 Unsheared','Tier 2 #G New Growth','Tier 3 #v Sheared'];

/** @param {object} row Canonical card evidence. @returns {string[]} Known field and readiness badges. */
function fieldInventoryCardBadges(row) {
    const fields = row.houseZoneBadge || row.pullZoneInstruction ? row : {...projectMultiHouseInventoryFields(row),...row};
    const tier = hasRotationalShearStage(row) ? cardShearTierLabels[rotationalShearPullPriority(row)-1] : '';
    const zone = fields.pullZoneInstruction?.split(' • ')[0];
    const gdd = row.gddReadinessPct ?? row.gdd_readiness_pct;
    const cum = row.cumGddSincePlant ?? row.cum_gdd_since_plant;
    const readiness = gdd != null ? 'Base-50 GDD · ' + gdd + '% ready' : cum != null ? 'Base-50 GDD · ' + cum : '';
    const ready = fields.projectedReadyDate ? 'Ready to Ship ' + fields.projectedReadyDate : '';
    return [fields.houseZoneBadge,zone,tier,readiness,ready,fields.shearForecastBadge,fields.pestAlertBadge].filter(Boolean);
}

/** @param {object} row Exact card evidence. @param {Function} escape Escapes field text.
 * @returns {string} Overlay independent of metric tile layout. */
function renderFieldInventoryBadges(row, escape) {
    const labels = fieldInventoryCardBadges(row);
    if (!labels.length) return '';
    return '<span class="app-field-evidence-badges">' + labels.map(label => '<span title="' + escape(label)
        + '">' + escape(label) + '</span>').join('') + '</span>';
}
