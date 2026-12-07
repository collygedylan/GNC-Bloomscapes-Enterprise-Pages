/** Task labels shared by the creation form and command collector. */
const bloomWorkTaskLabels = Object.freeze({
    straighten:'Straighten',restake:'Restake & Tie Up',prune:'Prune / Shear',top_off:'Top Off Pot With Soil',grade_best:'Grade Best'
});
const bloomWorkApprovers = new Set(['dylan_collyge','jd_jones','megan_kelly']);

/** @param {object} row Pending project. @returns {boolean} Whether the active evaluator can approve. */
function canApproveBloomWorkProject(row) {
    const actor = nativeAuthProfile?.username;
    return Boolean(actor && !borrowedHelpPreview() && (bloomWorkApprovers.has(actor) || actor===row.assigned_evaluator));
}

/** @param {object} row Work Project or inventory row. @returns {string} Physical lot label. */
function bloomWorkTitle(row) {
    return [row.commonname ?? row.COMMONNAME,row.itemcode ?? row.ITEMCODE,row.contsize ?? row.CONTSIZE,
        row.locationcode ?? row.LOCATIONCODE,row.lotcode ?? row.LOTCODE].filter(Boolean).join(' · ');
}

function bloomWorkQuantity(maximum,initial,minimum) {
    const limit = Number.isFinite(Number(maximum)) ? Math.floor(Number(maximum)) : 0;
    return '<label>Good Qty <input name="qty" type="number" inputmode="numeric" min="'+minimum+'" max="'+limit+'" step="1" value="'
        +esc(initial ?? '')+'" required></label>';
}

function bloomWorkMark(initial,completion) {
    const list = completion ? ' list="bloom-work-mark-presets"' : '';
    return '<label>Marked With <input name="mark"'+list+' value="'+esc(initial ?? '')+'" maxlength="300" required></label>';
}

function bloomWorkCrewForm(row) {
    return '<form data-bloom-work-command="complete" class="grid gap-2">'+bloomWorkQuantity(row.on_hand,'',0)+bloomWorkMark('',true)
        +'<label>Crew notes <textarea name="notes" maxlength="3000"></textarea></label>'
        +'<button type="submit">Submit Crew Completion</button><p role="status"></p></form>';
}

function bloomWorkLots(row) {
    if (row.lotcode==='Y' && !/^(?:20)?[0-9]{2}$/.test(String(row.saleyear))) {
        return '<p>Destination lot requires a recorded sale year.</p>';
    }
    const options = RECLASS_ACTION_WORKFLOW_V2_SEASONS.filter(season=>season!==row.season)
        .map(season=>{
            const stem = row.lotcode==='Y' ? String(row.saleyear ?? '').slice(-2) : String(row.lotcode).replace(/[.][^.]+$/,'');
            return '<option value="'+season+'" data-lot="'+esc(stem+'.'+season)+'">'+esc(stem+'.'+season)+'</option>';
        });
    return '<label>Destination Lot / Season <select name="destination" required><option value="">Select destination</option>'
        +options.join('')+'</select></label>';
}

function bloomWorkApprovalForm(row) {
    if (row.lotcode==='Y' && !/^(?:20)?[0-9]{2}$/.test(String(row.saleyear))) return bloomWorkLots(row);
    return '<form data-bloom-work-command="approve" class="grid gap-2">'
        +'<label>H/S <select name="hold"><option value="">None</option><option value="H">Hold</option><option value="S">Stop</option></select></label>'
        +'<label>H/S Reason <input name="hold_reason" maxlength="1000"></label>'
        +bloomWorkQuantity(row.on_hand,row.good_qty,1)+bloomWorkMark(row.marked_with,false)+bloomWorkLots(row)
        +'<label>Reclass direction <select name="direction" required><option value="">Select direction</option>'
        +'<option value="move_up">Move Up</option><option value="move_down">Move Down</option></select></label>'
        +'<button type="submit">Approve &amp; Reclass</button><p role="status"></p></form>';
}

function bloomWorkTasksText(tasks) {
    return Object.entries(bloomWorkTaskLabels).filter(([key])=>tasks?.[key])
        .map(([key,label])=>label+(key==='grade_best' ? ' '+Number(tasks[key])+'%' : '')).join(' · ');
}

/** @param {object} row Active project. @returns {string} Crew and approval controls. */
function renderBloomWorkProjectCard(row) {
    const photo = getPhotoUrlList(row.photo_link).length ? '<button type="button" data-bloom-work-photos>Photos</button>' : '';
    const complete = row.status==='open' && !borrowedHelpPreview();
    const approval = row.status==='pending_approval' && canApproveBloomWorkProject(row);
    return '<article data-bloom-work-id="'+esc(row.id)+'"><h3>'+esc(bloomWorkTitle(row))+'</h3>'
        +'<p>'+esc(bloomWorkTasksText(row.tasks))+'</p><p>'+esc(row.notes || '')+'</p>'+photo
        +'<p>On Hand '+esc(row.on_hand ?? 'Unavailable')+(row.assigned_evaluator ? ' · Assigned Evaluator '+esc(row.assigned_evaluator) : '')+'</p>'
        +(row.status==='pending_approval' ? '<p>Pending approval · Good Qty '+esc(row.good_qty)+' · '+esc(row.marked_with)+' · '+esc(row.crew_notes || '')+'</p>' : '')
        +(complete ? bloomWorkCrewForm(row) : '')+(approval ? bloomWorkApprovalForm(row) : '')+'</article>';
}

function bloomWorkBedPanel(index) {
    return '<details data-work-bed-panel><summary class="rounded border" style="width:fit-content;padding:.5rem .75rem;cursor:pointer">Check Bed Space</summary>'
        +'<div style="display:grid;gap:.5rem;padding:.75rem 0">'
        +'<label>Target Block <input data-work-bed-target list="work-bed-blocks-'+index+'" placeholder="Choose or enter a block"></label>'
        +'<datalist id="work-bed-blocks-'+index+'"></datalist>'
        +'<p data-work-bed-move></p><div data-work-bed-capacity hidden>'
        +'<p>Total Block Beds: <span data-work-bed-total></span></p>'
        +'<p>Live Inventory Occupied: <span data-work-bed-live></span></p>'
        +'<p>Reserved Prod Schedule: <span data-work-bed-plantings></span></p>'
        +'<p>True Open Beds: <span data-work-bed-open></span></p></div>'
        +'<p data-work-bed-unmapped></p><strong role="status" data-work-bed-verdict></strong>'
        +'<button type="button" data-work-bed-notes disabled>Add Move to Notes</button></div></details>';
}

/** @param {object} row Selected inventory row. @param {number} index Display order. @returns {string} Project task form. */
function renderBloomWorkCreateCard(row,index) {
    const labelLayout = ' style="display:inline-flex;align-items:center;gap:.5rem;min-width:0"';
    const tasks = Object.entries(bloomWorkTaskLabels).filter(([key])=>key!=='grade_best')
        .map(([key,label])=>'<label'+labelLayout+'><input type="checkbox" name="'+key+'"> '+esc(label)+'</label>').join('');
    return '<fieldset data-bloom-work-row="'+index+'" style="display:grid;min-width:0;gap:.75rem;padding:.75rem">'
        +'<legend>'+esc(bloomWorkTitle(row))+'</legend><div style="display:flex;flex-wrap:wrap;gap:.65rem 1.25rem">'+tasks
        +'<label'+labelLayout+'>Grade Best % <input name="grade_best" type="number" inputmode="numeric" min="1" max="100" step="1" style="width:4.5rem"></label></div>'
        +bloomWorkBedPanel(index)+'<label>Project notes <textarea name="notes" maxlength="3000"></textarea></label></fieldset>';
}
