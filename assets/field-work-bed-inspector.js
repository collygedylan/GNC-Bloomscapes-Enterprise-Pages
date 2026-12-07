/** @param {object} state Mounted consolidation state. @returns {void} Connects the block inspector controls. */
function setupFieldWorkBedInspector(state) {
    const host = state.host.querySelector('[data-bed-inspector]');
    state.beds = {host,rows:null,unassigned:null,expanded:null,items:null,error:'',abort:null};
    host.onclick = event => {
        const button = event.target.closest('[data-bed-block]');
        if (button) void openFieldWorkBedBlock(state,button.dataset.bedBlock);
        else if (event.target.closest('[data-bed-retry]')) void showFieldWorkBedInspector(state);
    };
}

/** @param {object} state Mounted consolidation state. @returns {Promise<void>} Shows the inspector and obtains the farm summary. */
async function showFieldWorkBedInspector(state) {
    const beds = state.beds;
    state.inspector = true;
    paintFieldWorkBedInspector(state);
    if (beds.rows || beds.abort) return;
    const request = beds.abort = new AbortController();
    beds.error = '';
    paintFieldWorkBedInspector(state);
    try {
        const data = await readDriveBedAdvisor({},request.signal);
        if (beds.abort === request) {
            beds.rows = validateDriveBedSummary(data.blocks,data.farm);
            beds.unassigned = data.unassigned;
        }
    } catch (error) {
        if (!request.signal.aborted) beds.error = error.message;
    } finally {
        if (beds.abort === request) beds.abort = null;
        if (!request.signal.aborted) paintFieldWorkBedInspector(state);
    }
}

async function openFieldWorkBedBlock(state,block) {
    const beds = state.beds;
    beds.detail?.abort();
    beds.expanded = beds.expanded === block ? null : block;
    beds.items = null;
    beds.error = '';
    paintFieldWorkBedInspector(state);
    if (!beds.expanded) return;
    const detail = beds.detail = new AbortController();
    try {
        const data = await readDriveBedAdvisor({p_block:block},detail.signal);
        if (!detail.signal.aborted) beds.items = data.items;
    } catch (error) {
        if (!detail.signal.aborted) beds.error = error.message;
    }
    if (!detail.signal.aborted) paintFieldWorkBedInspector(state);
}

function sharedConsolidationBeds(value) {
    return value == null ? 'Unknown' : Number(value).toFixed(2);
}

function renderFieldWorkBedItem(item) {
    const used = item.cpb ? item.on_hand/item.cpb : null;
    const values = [item.itemcode,item.commonname,item.contsize,item.lotcode,item.on_hand,item.cpb ?? 'Unknown',sharedConsolidationBeds(used)];
    return '<tr>'+values.map(value=>'<td>'+esc(String(value ?? ''))+'</td>').join('')+'</tr>';
}

function renderFieldWorkBedDetails(beds) {
    if (beds.error) return '<p role="alert">'+esc(beds.error)+'</p>';
    if (!beds.items) return '<p role="status">Loading block inventory\u2026</p>';
    if (!beds.items.length) return '<p>No active Drive Mode items.</p>';
    const columns = ['Itemcode','Common Name','Size','Lot','On Hand','CPB','Beds Used'];
    return '<table aria-label="Drive Mode items on block"><thead><tr>'+columns.map(label=>'<th scope="col">'+label+'</th>').join('')
        +'</tr></thead><tbody>'+beds.items.map(renderFieldWorkBedItem).join('')+'</tbody></table>';
}

function renderFieldWorkBedLine(row,beds) {
    const expanded = row.block === beds.expanded;
    const open = row.remaining == null ? 'Unknown' : (100*row.remaining/row.total).toFixed(1)+'%';
    const name = esc(row.block.slice(0,-4));
    const missing = [row.total == null ? 'Block Beds' : '',row.unresolved ? 'Same-Farm CPB' : ''].filter(Boolean);
    const status = missing.length
        ? '<div>Capacity unverified: missing '+missing.join(' / ')+'<br>Unverified Rows: '+Number(row.unverifiedRows)+'</div>' : '';
    const occupied = status ? 'Known Occupied Beds: '+sharedConsolidationBeds(row.knownOccupied) : sharedConsolidationBeds(row.occupied);
    const metrics = [sharedConsolidationBeds(row.total),occupied,
        sharedConsolidationBeds(row.remaining),open,row.itemCount,sharedConsolidationBeds(row.reserved2027)];
    return '<tr><th scope="row"><button type="button" data-bed-block="'+esc(row.block)+'" aria-expanded="'+expanded+'">'+name+'</button></th>'
        +metrics.map((value,index)=>'<td>'+value+(index===1 ? status : '')+'</td>').join('')+'</tr>'
        +(expanded ? '<tr><td colspan="7">'+renderFieldWorkBedDetails(beds)+'</td></tr>' : '');
}

function renderUnassignedBedRows({knownOccupied,unverifiedRows,missingCpb}) {
    return '<p>Locations without a recognized block. Known Occupied Beds: '+sharedConsolidationBeds(knownOccupied)
        +' · Unverified Rows: '+Number(unverifiedRows)+'<br>Capacity unverified: missing Block Beds'
        +(missingCpb ? ' / Same-Farm CPB' : '')+'</p>';
}

/** @param {object} state Mounted consolidation state. @returns {void} Paints the current block summary or drill. */
function paintFieldWorkBedInspector(state) {
    if (!state.inspector || !fieldWorkConsolidationActive(state)) return;
    const {beds} = state;
    if (!beds.rows) {
        beds.host.innerHTML = beds.error ? '<p role="alert">'+esc(beds.error)+'</p><button type="button" data-bed-retry>Retry</button>'
            : '<p role="status">Reading Drive Mode bed space\u2026</p>';
        return;
    }
    const rows = filterDriveBedBlocks(beds.rows,state.query);
    const columns = ['Block','Total Beds','Drive Occupied Beds','Remaining Open Beds','% Open','Items on Block','Unplanted 2027 Beds'];
    const table = rows.length
        ? '<table aria-label="Block Space"><thead><tr>'+columns.map(label=>'<th scope="col">'+label+'</th>').join('')
            +'</tr></thead><tbody>'+rows.map(row=>renderFieldWorkBedLine(row,beds)).join('')+'</tbody></table>'
        : '<p>No blocks match.</p>';
    beds.host.innerHTML = table + (beds.unassigned && !state.query.trim() ? renderUnassignedBedRows(beds.unassigned) : '');
}

/** @param {object} state Mounted consolidation state. @returns {void} Cancels inspector work owned by this mount. */
function disposeDriveBedInspector(state) {
    state?.beds.abort?.abort();
    state?.beds.detail?.abort();
}
