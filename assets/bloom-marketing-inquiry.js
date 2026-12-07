
const bloomMarketingDefaults = {
    to: ['colby_davis','mark_andrews'],
    cc: ['jd_jones','megan_kelly','sharon_combs']
};
const bloomMarketingFields = ['itemcode','commonname','contsize','locationcode','locationnote'];

/** @param {object[]} rows Selected inventory rows. @returns {boolean} Whether Marketing Inquiry can open. */
function canOpenBloomMarketingInquiry(rows) {
    return nativeAuthSessionActive && !borrowedHelpPreview() && canAccessView('bloom')
        && rows.length>0 && rows.every(row=>bloomscapesRowFarm(row)===getBloomscapesFarm() && getItemUniqueId(row));
}

function openBloomMarketingInquiry() {
    const rows = getCartSelectedItems();
    if (!canOpenBloomMarketingInquiry(rows)) return false;
    const state = {rows,farm:getBloomscapesFarm(),owner:getSupabaseReadIdentityScope(),
        people:new Map(),commandId:crypto.randomUUID(),busy:false,to:new Set(bloomMarketingDefaults.to),cc:new Set(bloomMarketingDefaults.cc)};
    mountBloomMarketingInquiry(state);
    return false;
}

function bloomMarketingCurrent(state) {
    return state.dialog.open && !borrowedHelpPreview() && state.farm===getBloomscapesFarm()
        && state.owner===getSupabaseReadIdentityScope() && canAccessView('bloom');
}

function mountBloomMarketingInquiry(state) {
    const dialog = document.createElement('dialog');
    state.dialog = dialog;
    dialog.className = 'queue-reclass-row-picker w-full max-w-3xl';
    dialog.setAttribute('aria-label','Marketing Inquiry');
    dialog.innerHTML = '<h3>Marketing Inquiry</h3><form data-marketing-form class="grid gap-2">'
        +'<label>Subject <input class="input-field" name="subject" value="Marketing Inquiry" maxlength="300" required></label>'
        +'<label>Message <textarea class="input-field" name="message" maxlength="12000"></textarea></label>'
        +'<section data-marketing-addresses></section><section data-marketing-add></section>'
        +'<div class="overflow-x-auto" data-marketing-preview></div><p data-marketing-status role="status"></p>'
        +'<button class="btn-green" type="submit">Queue Marketing Inquiry</button><button type="button" data-marketing-close>Close</button></form>';
    const form = dialog.querySelector('form');
    form.querySelector('[data-marketing-close]').onclick = ()=>dialog.close();
    form.onsubmit = event=>{ event.preventDefault(); void sendBloomMarketingInquiry(state,form); };
    form.querySelector('[data-marketing-preview]').append(buildBloomMarketingPreview(state.rows));
    mountBloomMarketingRecipientControls(state,form);
    paintBloomMarketingRecipients(state);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);
    dialog.showModal();
    void loadBloomMarketingPeople(state);
}

function buildBloomMarketingPreview(rows) {
    const table = document.createElement('table');
    const heading = table.createTHead().insertRow();
    for (const field of bloomMarketingFields) {
        const header = document.createElement('th');
        header.scope = 'col';
        header.textContent = field;
        heading.append(header);
    }
    const body = table.createTBody();
    for (const row of rows) appendBloomMarketingPreviewRow(body,row);
    return table;
}

function appendBloomMarketingPreviewRow(body,row) {
    const tr = body.insertRow();
    for (const field of bloomMarketingFields) {
        const cell = tr.insertCell();
        cell.style.whiteSpace = 'pre-wrap';
        cell.textContent = String(row[field] ?? row[field.toUpperCase()] ?? '').replace(/\\+'/g,"'");
    }
}

function mountBloomMarketingRecipientControls(state,form) {
    const host = form.querySelector('[data-marketing-add]');
    host.innerHTML = '<label>+ Add People <input type="search" class="input-field" data-marketing-search autocomplete="off"></label>'
        +'<label>Add to <select data-marketing-channel><option value="to">To</option><option value="cc">CC</option></select></label>'
        +'<button type="button" data-marketing-freeform>Add email</button><div data-marketing-results></div>';
    const input = host.querySelector('[data-marketing-search]');
    const channel = host.querySelector('[data-marketing-channel]');
    state.search = input;
    state.channel = channel;
    input.oninput = ()=>paintBloomMarketingSearch(state);
    host.querySelector('[data-marketing-freeform]').onclick = ()=>{
        const email = input.value.trim().toLowerCase();
        if (/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(email)) chooseBloomMarketingPerson(state,email);
    };
}

function chooseBloomMarketingPerson(state,token) {
    if (state.busy) return;
    const channel = state.channel.value;
    state[channel==='to' ? 'cc' : 'to'].delete(token);
    state[channel].add(token);
    state.search.value = '';
    paintBloomMarketingSearch(state);
    paintBloomMarketingRecipients(state);
}

function paintBloomMarketingSearch(state) {
    const term = state.search.value.trim().toLowerCase();
    const host = state.dialog.querySelector('[data-marketing-results]');
    host.replaceChildren();
    if (!term) return;
    const matches = [...state.people.values()].filter(person=>[person.username,person.display_name,person.email]
        .some(text=>String(text || '').toLowerCase().includes(term))).slice(0,20);
    for (const person of matches) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = person.display_name || person.username;
        button.onclick = ()=>chooseBloomMarketingPerson(state,person.username);
        host.append(button);
    }
}

function paintBloomMarketingRecipients(state) {
    const host = state.dialog.querySelector('[data-marketing-addresses]');
    host.replaceChildren(bloomMarketingRecipientLine(state,'to','To'),bloomMarketingRecipientLine(state,'cc','CC'));
}

function bloomMarketingRecipientLine(state,channel,label) {
    const row = document.createElement('div');
    const caption = document.createElement('strong');
    caption.textContent = label+' ';
    row.append(caption);
    for (const token of state[channel]) {
        const person = state.people.get(token);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'drive-field-chip';
        button.textContent = (person?.display_name || token)+' ×';
        button.title = person?.email || token;
        button.setAttribute('aria-label','Remove '+(person?.display_name || token)+' from '+label);
        button.onclick = ()=>{
            if (state.busy) return;
            state[channel].delete(token);
            paintBloomMarketingRecipients(state);
        };
        row.append(button);
    }
    return row;
}

async function loadBloomMarketingPeople(state) {
    try {
        const people = await requestBloomMarketingInquiry('bloom_marketing_directory_v1',{p_farm:state.farm});
        if (!bloomMarketingCurrent(state)) return;
        state.people = new Map(people.map(person=>[person.username,person]));
        paintBloomMarketingRecipients(state);
        paintBloomMarketingSearch(state);
    } catch (error) {
        if (bloomMarketingCurrent(state)) state.dialog.querySelector('[data-marketing-status]').textContent = error.message;
    }
}

async function sendBloomMarketingInquiry(state,form) {
    if (!bloomMarketingCurrent(state) || state.busy) return;
    const fields = new FormData(form);
    const status = form.querySelector('[data-marketing-status]');
    const submit = form.querySelector('[type=submit]');
    state.busy = true;
    submit.disabled = true;
    status.textContent = 'Queueing Marketing Inquiry…';
    try {
        const params = {p_farm:state.farm,p_command_id:state.commandId,p_uids:state.rows.map(row=>getItemUniqueId(row)),
            p_to:[...state.to],p_cc:[...state.cc],p_subject:fields.get('subject'),p_message:fields.get('message')};
        const saved = await requestBloomMarketingInquiry('queue_bloom_marketing_inquiry_v1',params);
        if (!bloomMarketingCurrent(state)) return;
        if (!saved?.event_id || saved.command_id!==state.commandId) throw new Error('Marketing Inquiry receipt did not match.');
        const missing = (saved.missing_emails || []).join(', ');
        state.submitted = true;
        status.textContent = 'Marketing Inquiry '+saved.status+(missing ? '. Missing email for '+missing : '.');
        return;
    } catch (error) {
        if (bloomMarketingCurrent(state)) status.textContent = error.message;
    } finally {
        if (bloomMarketingCurrent(state) && !state.submitted) {
            state.busy = false;
            submit.disabled = false;
        }
    }
}

/** @returns {void} Mounts the Marketing Inquiry action once. */
function ensureBloomPickerMarketingButton() {
    if (document.getElementById('batch-btn-marketing')) return;
    const project = document.getElementById('batch-btn-project');
    if (!project) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'batch-btn-marketing';
    button.className = 'hidden flex-1 min-w-[60px] bg-emerald-100 text-emerald-700 p-2 rounded-lg text-[10px] font-bold';
    button.textContent = 'Marketing Inquiry';
    button.onclick = openBloomMarketingInquiry;
    project.before(button);
}
