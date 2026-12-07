const dockPlanstartChicago = new Intl.DateTimeFormat('en-CA', {
    timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'
});

function validatedDockCalendarDate(year,month,day) {
    const ymd = [year,month,day].map((part,index)=>String(part).padStart(index ? 2 : 4,'0')).join('-');
    const date = new Date(ymd+'T00:00:00Z');
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0,10)===ymd ? ymd : '';
}

/** @param {Date} [now] Current instant. @returns {string} Yesterday's Chicago calendar date. */
function dockPlanstartCutoff(now = new Date()) {
    const parts = Object.fromEntries(dockPlanstartChicago.formatToParts(now).map(({type,value})=>[type,value]));
    const yesterday = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate()-1);
    return yesterday.toISOString().slice(0,10);
}

/** @param {unknown} value ERP Plan Start date. @returns {string} Valid calendar date or an empty string. */
function parseDockPlanstartDate(value) {
    const input = String(value ?? '').trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ]\d)/.exec(input);
    if (iso) return validatedDockCalendarDate(iso[1],iso[2],iso[3]);
    const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:am|pm))?)?$/i.exec(input);
    if (slash) return validatedDockCalendarDate(slash[3].length===2 ? '20'+slash[3] : slash[3],slash[1],slash[2]);
    if (!/\bGMT\b|GMT[+-]/i.test(input)) return '';
    const verbose = new Date(input);
    return Number.isFinite(verbose.valueOf()) ? verbose.toISOString().slice(0,10) : '';
}

/** @param {object} row Source order. @param {string} cutoff Minimum local calendar date. @returns {boolean} Whether the row can participate in active load projections. */
function matchesActiveDockPlanstart(row,cutoff) {
    const fields = ['planstartdate','PLANSTARTDATE','plan_start_date','PLAN_START_DATE','planstart','PLANSTART','plan_start','PLAN_START'];
    const dates = fields.flatMap(key=>[row?.[key],row?.payload?.[key]]);
    for (const value of dates) {
        if (!value) continue;
        const date = parseDockPlanstartDate(value);
        if (date) return date>=cutoff;
    }
    return true;
}
