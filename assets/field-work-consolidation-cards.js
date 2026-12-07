const consolidationCans = new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const consolidationBeds = new Intl.NumberFormat(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});

function formatConsolidationBeds(value) {
    return value == null ? 'Unknown' : consolidationBeds.format(value);
}

/** @param {object} group @param {object[]} options @returns {string} Physical lot cards with capacity estimates. */
function renderFieldWorkConsolidationLots(group,options = []) {
    const capacityByBlock = new Map(options.map(row=>[row.source_locationcode,row]));
    return '<div class="consolidation-stock">'+group.lots.toSorted((a,b)=>LocationCode.compare(a.location,b.location))
        .map(lot=>renderFieldWorkConsolidationLot(lot,capacityByBlock.get(lot.block))).join('')+'</div>';
}

function renderFieldWorkConsolidationLot(lot,cpb) {
    const known = Number(cpb?.cpb_used)>0;
    const basis = known ? cpb.cpb_source : 'CPB unavailable';
    const beds = known ? lot.quantity/Number(cpb.cpb_used) : null;
    return '<article><strong>'+esc(lot.location || 'Location not recorded')+'</strong>'
        +'<span>Lot '+esc(lot.lot || 'not recorded')+' · '+esc(lot.source || 'Source not recorded')+'</span>'
        +'<span>'+consolidationCans.format(lot.quantity)+' cans on hand</span>'
        +'<span>'+(known ? consolidationCans.format(cpb.cpb_used)+' CPB ' : '')+'<small>'+esc(basis)+'</small></span>'
        +'<span>'+formatConsolidationBeds(beds)+' beds occupied</span></article>';
}

/** @param {object} group @param {object} data @returns {string} Ranked destination cards. */
function renderFieldWorkConsolidationAdvice(group,data) {
    const {existing,fallback,winner} = rankFieldWorkConsolidation(group,data.suggestions);
    const other = renderConsolidationSection('Other Open Blocks',fallback,winner,false);
    return '<h4>Move Options</h4>'+renderConsolidationSection('Existing Item Locations',existing,winner,true)
        +(existing.includes(winner) ? '<details><summary>Show Other Open Blocks</summary>'+other+'</details>' : other);
}

function renderConsolidationSection(title,options,winner,labelOptions) {
    const cards = options.map((option,index)=>renderConsolidationDestination(option,option===winner,labelOptions ? index+1 : 0));
    return '<section class="consolidation-destinations"><h4>'+title+'</h4>'
        +(cards.length ? cards.join('') : '<p>No move options were returned.</p>')+'</section>';
}

function renderConsolidationDestination(option,recommended,index) {
    const {row} = option;
    const titles = ['Total Beds','Drive Occupied Beds','Unplanted 2027 Scheduled Beds','Remaining Open Beds','Beds Needed for Move'];
    const values = [row.total_beds,row.occupied_beds_now,row.reserved_beds,row.open_beds_available,row.beds_needed_for_move];
    const display = values.map(formatConsolidationBeds);
    if (row.open_beds_available != null && Number(row.cpb_used)>0) {
        display[3] += ' ('+consolidationCans.format(Math.floor(Math.max(0,row.open_beds_available)*row.cpb_used))+' open cans)';
    }
    const proof = titles.map((title,i)=>'<div><dt>'+title+'</dt><dd>'+display[i]+'</dd></div>').join('');
    return '<article data-consolidation-destination class="consolidation-destination">'
        +(recommended ? '<p class="consolidation-fits">#1 Recommended by Capacity \u00b7 Whole-Group Move</p>' : '')
        +(index ? '<small>Option '+index+'</small>' : '')
        +'<h5>Move '+esc(row.source_locationcode)+' ['+consolidationCans.format(row.cans_to_move_in)+'] \u2192 '
        +esc(row.destination_locationcode)+(row.destination_cans ? ' ['+consolidationCans.format(row.destination_cans)+']' : '')+'</h5>'
        +'<p>'+formatConsolidationBeds(row.cpb_used)+' CPB \u00b7 '+esc(row.cpb_source || 'CPB unavailable')+'</p>'
        +'<dl>'+proof+'</dl>'+renderConsolidationSafeguards(option)+'</article>';
}

function renderConsolidationSafeguards({row,fits}) {
    const balance = row.open_beds_available == null || row.beds_needed_for_move == null
        ? null : row.open_beds_available-row.beds_needed_for_move;
    const difference = balance == null ? '' : balance<0
        ? ' · Short by '+formatConsolidationBeds(-balance)+' beds'
        : ' · Fits +'+consolidationCans.format(row.cans_to_move_in)+' cans ✓';
    const compatible = 'Shade '+(row.shade_compatible ? 'compatible' : 'not verified')+' · Water '+(row.water_compatible ? 'compatible' : 'not verified');
    const sources = row.source_mix_warning?.split(' + ') || [];
    if (sources.includes('SH') && sources.includes('LD')) sources.sort((a,b)=>(a==='SH' ? -1 : 0)-(b==='SH' ? -1 : 0));
    const mix = sources.length>1
        ? '<p class="consolidation-mixed"><strong>'+esc(sources.join(' + '))+'</strong> · Merges sources on one physical location while preserving separate LOTCODEs</p>' : '';
    return '<p class="'+(fits ? 'consolidation-fits' : 'consolidation-warning')+'">'+esc(row.capacity_status)+difference+'</p>'
        +'<p><small>'+compatible+'</small></p>'+mix;
}

/** @param {string|object} entry @param {number} index @param {Map} groups @param {object} state @returns {string} Browse choice markup. */
function renderFieldWorkConsolidationChoice(entry,index,groups,state) {
    const group = groups?.get(entry);
    const title = group ? entry : entry.name;
    const unit = state.mode === 'common' ? ' Sizes' : ' Block Numbers';
    const detail = group ? group.rowCount+' Rows'+(group.children.size ? ' · '+group.children.size+unit : '')
        : [entry.code,entry.size,...[...entry.years.keys()].sort()].filter(Boolean).join(' · ');
    return '<button type="button" class="drive-card w-full text-left" data-consolidation-action="pick" data-pick="'+index+'">'
        +'<span class="text-lg font-black text-[#007a4d]">'+esc(title)+'</span><small>'+esc(detail)+'</small>'
        +'<i aria-hidden="true" class="ph-bold ph-caret-right text-emerald-500"></i></button>';
}

/** @param {object} state @returns {void} Renders capacity and move advice for the selected sale year. */
function paintFieldWorkConsolidationYear(state) {
    const {group,data,error} = state;
    const status = group.excluded ? '<p class="consolidation-info">Excluded '+consolidationCans.format(group.excluded)+' .Y shift cans staged for upcoming planting</p>' : '';
    const single = group.blocks.size===1 ? [...group.blocks][0] : '';
    const banner = single ? '<p class="consolidation-fits">✓ ALREADY CONSOLIDATED ON '+esc(single)+' — 0 MOVES NEEDED</p>' : '';
    const lots = renderFieldWorkConsolidationLots(group,data?.suggestions);
    const progress = error ? '<p role="alert">'+esc(error)+'</p>' : '<p>Checking live bed capacity…</p>';
    const advice = data ? (single || group.blocks.size===0 ? '' : renderFieldWorkConsolidationAdvice(group,data)) : progress;
    state.host.querySelector('[data-consolidation-result]').innerHTML = banner+status+lots+advice;
}
