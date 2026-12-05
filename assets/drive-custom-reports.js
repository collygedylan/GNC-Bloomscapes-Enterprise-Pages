"use strict";
(() => {
  // src/views/reports/crop-report-presets.js
  var shftReportId = "shft-season";
  var shftReportLabel = "SHFT Season F1, S1, X";
  var shftSeasons = /* @__PURE__ */ new Set(["F1", "S1", "X"]);
  var nurseryOrder = ["U1", "U2", "U3", "F1", "S1", "X", "Y", "Z"];
  var staticChoices = [
    ["summer", "All SY U Crop"],
    ["U1", "All SY U1 Crop"],
    ["U2", "All SY U2"],
    ["U3", "All SY U3 Crop"],
    ["X", "All SY X Crop"],
    ["Y", "All SY Y Crop"],
    ["Z", "All SY Z Crop"],
    ["F1", "All SY F1"],
    ["S1", "All SY S1"],
    ["current", "Current Season+SY"],
    ["hold", "Hold/Stop"],
    ["carry", "Carry Over Crop"],
    [shftReportId, shftReportLabel]
  ];
  var prefixed = /^(\d{4}|\d{2})\s*\.\s*([A-Z][A-Z0-9_-]*)$/;
  var text = (value) => String(value ?? "").trim().toUpperCase();
  function inventoryReportSeason(row) {
    const season = text(row.SEASON ?? row.season);
    const lot = text(row.LOTCODE ?? row.lotcode);
    return prefixed.exec(season)?.[2] || season || prefixed.exec(lot)?.[2] || "";
  }
  function matchesShftSeasonReport(row) {
    return shftSeasons.has(inventoryReportSeason(row)) && text(row.DESIGITEM ?? row.desigitem).includes("SHFT");
  }
  function salesYear(value) {
    const raw = text(value);
    const year = prefixed.exec(raw)?.[1] || raw;
    if (/^\d{2}$/.test(year)) return 2e3 + Number(year);
    return /^\d{4}$/.test(year) ? Number(year) : null;
  }
  function cropFacts(row) {
    const raw = text(row.SEASON || row.season);
    const yearField = row.SALEYEAR || row.saleyear || row.SALESYEAR || row.salesyear || row.sales_year;
    const parts = prefixed.exec(raw);
    const encodedYear = prefixed.exec(text(yearField));
    const season = parts?.[2] || raw || encodedYear?.[2] || "";
    return {
      season,
      year: salesYear(yearField) ?? salesYear(parts?.[1]),
      hold: ["H", "S"].includes(text(row.HOLDSTOPCODE || row.holdstopcode))
    };
  }
  function comparePairs(a, b) {
    const rank = (season) => nurseryOrder.includes(season) ? nurseryOrder.indexOf(season) : nurseryOrder.length;
    return a.year - b.year || rank(a.season) - rank(b.season) || a.season.localeCompare(b.season);
  }
  function cropKeys(facts, current) {
    const { season, year, hold } = facts;
    const keys = [];
    if (nurseryOrder.includes(season)) keys.push(season);
    if (["U1", "U2", "U3"].includes(season)) keys.push("summer");
    if (hold) keys.push("hold");
    if (year !== null && current.year !== null) {
      if (year < current.year) keys.push("carry");
      if (season && season === current.season && year <= current.year) keys.push("current");
    }
    return keys;
  }
  function cropReportCatalog(rows, settings) {
    const current = cropFacts(settings);
    const choices = new Map(staticChoices.map(([id, label]) => [id, { id, label, count: 0 }]));
    const pairs = /* @__PURE__ */ new Map();
    const records = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const id = String(row.UNIQUE_ID ?? row.unique_id ?? "").trim();
      if (!id || records.has(id)) continue;
      const facts = cropFacts(row);
      const keys = cropKeys(facts, current);
      if (matchesShftSeasonReport(row)) keys.push(shftReportId);
      for (const key of keys) choices.get(key).count++;
      if (facts.year !== null && facts.season) {
        const key = facts.year + "." + facts.season;
        if (!pairs.has(key)) pairs.set(key, { ...facts, id: key, label: "SY " + String(facts.year).slice(-2) + " \xB7 " + facts.season, count: 0 });
        pairs.get(key).count++;
        keys.push(key);
      }
      records.set(id, { row, keys });
    }
    return { choices: [...choices.values(), ...Array.from(pairs.values()).sort(comparePairs)], records };
  }
  function selectedCropRows(catalog, selection) {
    const rows = [];
    for (const { row, keys } of catalog.records.values()) {
      if (!selection.size || keys.some((key) => selection.has(key))) rows.push(row);
    }
    return rows;
  }

  // src/views/reports/av-shft-report.js
  var selectedOwner = "";
  function eligibleOwner() {
    if (!nativeAuthSessionActive || window.__agdataSessionBoundary || activeAVTab !== "open" || avValidPhotosOnly || getAvPhotoMode() !== "all" || isBloomscapesDriveTour() || !canAccessView("av")) return "";
    return getSupabaseReadIdentityScope();
  }
  function scopedShftRows(rows, farm) {
    return rows.filter((row) => row && evalReportRowIsInFarm(row, farm) && matchesShftSeasonReport(row) && !shouldHideNotOnInventoryApprovalRowFromInventory(row));
  }
  function projection() {
    const owner = eligibleOwner();
    if (!owner || selectedOwner !== owner) return null;
    const farm = getBloomscapesFarm();
    const source = getAvSalesInventorySourceRows({ skipSalesWindow: true });
    const base = getCanonicalDriveProjection(source, "av-shft-report:" + owner, () => scopedShftRows(filterBloomscapesPreviewInventoryRows(source), farm));
    const term = getAvSearchTerm();
    let items = term ? filterBySearch(base, term, "av_open") : base;
    if (typeof applyInventoryExcelFilters === "function") items = applyInventoryExcelFilters("av", items);
    return { items, term, reportLabel: shftReportLabel, isPartial: isAvLiveCatalogIncomplete() };
  }
  function toggle() {
    const owner = eligibleOwner();
    if (!owner) return;
    selectedOwner = selectedOwner === owner ? "" : owner;
    invalidateResolvedViewStateCaches();
    scheduleAVRender(0, 16, true);
  }
  function mount(active) {
    const filters = document.getElementById("av-top-filters");
    if (!filters) return;
    const visible = Boolean(eligibleOwner());
    let button2 = filters.previousElementSibling;
    if (!button2?.hasAttribute("data-av-shft-report")) {
      if (!visible) return;
      button2 = document.createElement("button");
      button2.type = "button";
      button2.className = "task-tab";
      button2.dataset.avShftReport = "";
      button2.textContent = shftReportLabel;
      button2.onclick = toggle;
      filters.before(button2);
    }
    button2.hidden = !visible;
    button2.classList.toggle("active", Boolean(active));
    button2.setAttribute("aria-pressed", String(active));
  }
  var avShftReport = { mount, projection };

  // src/views/drive/drive-browse-entry.js
  function staleDriveEntry(saved, tab, display, level) {
    return display === "name" && ["name", "card", "loc"].includes(tab) && saved?.activeDriveTab === tab && (tab !== "name" || level > 0 && Number(saved.driveViewLevel) === level);
  }
  function syncDriveBrowseEntry(state) {
    const picker = document.getElementById("drive-mobile-mode");
    if (!picker || !state.key || !isViewVisible("drive")) return;
    if (!state.browseEntered && appFilterStateRestoredUserKey === getAppFilterStateStorageKey()) {
      state.browseEntered = true;
      const saved = readAppFilterStateSnapshot()?.drive;
      if (staleDriveEntry(saved, activeDriveTab, picker.value, driveViewLevel) && !readCommittedAppUpdateSnapshot()) {
        applyDriveTabColumnFilterScope(activeDriveTab, "name");
        activeDriveTab = "name";
        resetDriveDrillSelectionState();
        driveUniversalSearchRestoreState = null;
        driveUniversalSearchPendingScrollTop = null;
        syncDriveTabPills();
        renderDriveQuickRequestBar([]);
        schedulePersistAppFilterState();
      }
    }
    if (picker.value !== activeDriveTab && Array.from(picker.options).some((option2) => option2.value === activeDriveTab)) {
      picker.value = activeDriveTab;
    }
  }

  // src/views/drive/drive-report-browse.js
  function connectDriveReportBrowse(workspace, shell) {
    const evaluate = shell.getDriveEvaluatorReportRows;
    shell.getDriveEvaluatorReportRows = (...args) => workspace.scopeRows(evaluate(...args));
    const signature = shell.getDriveReportSearchSignature;
    shell.getDriveReportSearchSignature = () => signature() + workspace.selectionSignature();
    const sortLocation = shell.sortDriveLocationCards;
    shell.sortDriveLocationCards = (rows) => workspace.selected()?.sort_config.length ? workspace.scopeRows(rows) : sortLocation(rows);
    const records = shell.renderDriveRecordResults;
    shell.renderDriveRecordResults = (token, host, crumb, rows, label, key, options = {}) => {
      const report = workspace.selected();
      if (!report) return records(token, host, crumb, rows, label, key, options);
      const render = options.renderRow || ((item) => generateCard(
        item,
        "drive",
        getDriveCardStatusClass(item, options.fallbackStatusClass || "status-green")
      ));
      const renderKey = JSON.stringify([key, report.id, report.updated_at]);
      return records(
        token,
        host,
        crumb,
        rows,
        label,
        renderKey,
        { ...options, reportCards: true, renderRow: workspace.cardRenderer(render, report) }
      );
    };
  }
  function renderAllCards(host, crumb, label, state) {
    const rows = state.visibleItems;
    const title = label + " > All Cards (" + rows.length.toLocaleString() + " items)";
    if (!rows.length) {
      applyDriveRenderMarkup(host, crumb, title, '<p class="p-8">No rows match this report.</p>', "drive:custom:empty");
      return;
    }
    const key = getDriveListSignature(rows, "drive:report:cards", title);
    renderDriveRecordResults("drive-main-card", host, crumb, rows, title, key, { reportCards: true });
  }
  function renderDriveReportBrowse(host, crumb, report) {
    const state = buildDriveVisibleItemsState(false);
    const rows = state.visibleItems;
    if (driveViewLevel) reconcileDriveDrillSelectionWithVisibleItems(rows);
    hideDriveReport2BrowseBar();
    hideDrivePlantFilters();
    renderDriveQuickRequestBar(activeDriveTab === "card" ? rows : []);
    if (activeDriveTab === "name") syncDriveNameCatalogCompleteness(host);
    const draw = { name: renderDriveCommonNameDrill, loc: renderDriveLocationDrill, card: renderAllCards }[activeDriveTab];
    draw(host, crumb, DRIVE_MODE_LABELS[activeDriveMode], { ...state, reportCards: true, reportSort: !!report.sort_config.length });
    scheduleDriveTopControlsRender(state.baseSearchFilteredItems, state.drivePlantFilterState);
    return rows.length;
  }

  // src/views/drive/drive-report-engine.js
  var operators = [
    ["eq", "Equals"],
    ["ne", "Not equals"],
    ["contains", "Contains"],
    ["in", "In list"],
    ["ge", "\u2265"],
    ["le", "\u2264"],
    ["gt", ">"],
    ["lt", "<"],
    ["blank", "Is blank"],
    ["not-blank", "Is not blank"]
  ];
  var driveReportOperators = new Map(operators);
  var driveReportCoreColumns = ["COMMONNAME", "ITEMCODE", "CONTSIZE", "LOCATIONCODE", "LOTCODE", "SEASON", "PTRONHAND", "PTRREVIEWED", "PTRAVAILABLE", "OPENSTOCK"];
  var driveReportScopes = ["core_three", "drive_and_reports_users"];
  var coreAuthors = /* @__PURE__ */ new Set(["dylan_collyge", "megan_kelly", "jd_jones"]);
  var collator = new Intl.Collator(void 0, { numeric: true, sensitivity: "base" });
  var comparisonOperators = /* @__PURE__ */ new Set(["ge", "le", "gt", "lt"]);
  var positiveOperators = /* @__PURE__ */ new Set(["eq", "contains"]);
  function driveReportAcceptsList(operator) {
    return positiveOperators.has(operator) || operator === "in";
  }
  function operands(value, field, operator) {
    if (operator === "eq" && field.numeric && /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?%?$/.test(value.trim())) return [value.trim()];
    return value.split(operator === "in" ? /[,\n]/ : ",").map((part) => part.trim()).filter(Boolean);
  }
  function canAuthorDriveReport(username) {
    return coreAuthors.has(username);
  }
  function driveReportNeedsValue(operator) {
    return operator !== "blank" && operator !== "not-blank";
  }
  function numeric(value) {
    const text2 = String(value).replace(/,/g, "").replace(/%$/, "").trim();
    return text2 && Number.isFinite(Number(text2)) ? Number(text2) : null;
  }
  function compare(left, right, field) {
    if (field.numeric) {
      const a = numeric(left), b = numeric(right);
      if (a !== null && b !== null) return a - b;
    }
    return collator.compare(left, right);
  }
  function match(value, rule, field) {
    const { operator, value: expected } = rule;
    if (operator === "blank") return value === "";
    if (operator === "not-blank") return value !== "";
    if (operator === "contains") return rule.operands.some((part) => value.toLowerCase().includes(part.toLowerCase()));
    if (operator === "in" || operator === "eq") return rule.operands.some((part) => compare(value, part, field) === 0);
    if (comparisonOperators.has(operator) && (!value || field.numeric && numeric(value) === null)) return false;
    const order = compare(value, expected, field);
    if (operator === "ne") return order !== 0;
    if (operator === "ge") return order >= 0;
    if (operator === "le") return order <= 0;
    if (operator === "gt") return order > 0;
    return order < 0;
  }
  function validRule(rule, fields) {
    const field = fields.get(rule?.field);
    if (!field || !driveReportOperators.has(rule.operator) || typeof rule.value !== "string" || rule.value.length > 500) return false;
    if (!driveReportNeedsValue(rule.operator)) return rule.value === "";
    if (driveReportAcceptsList(rule.operator)) return operands(rule.value, field, rule.operator).length > 0;
    if (field.numeric && comparisonOperators.has(rule.operator)) return numeric(rule.value) !== null;
    return Boolean(rule.value.trim());
  }
  function validDriveReport(report, fields) {
    return typeof report.name === "string" && Boolean(report.name.trim()) && report.name.length <= 100 && report.name.trim().toLowerCase() !== shftReportLabel.toLowerCase() && driveReportScopes.includes(report.visibility_scope) && Array.isArray(report.filter_rules) && report.filter_rules.length > 0 && report.filter_rules.length <= 32 && report.filter_rules.every((rule) => validRule(rule, fields)) && Array.isArray(report.visible_columns) && report.visible_columns.length > 0 && report.visible_columns.every((key) => fields.has(key)) && Array.isArray(report.sort_config) && report.sort_config.length <= 5 && report.sort_config.every((rule) => fields.has(rule?.column) && ["asc", "desc"].includes(rule.direction));
  }
  function rowValue(row, field) {
    return String(row.value(field) ?? "").trim();
  }
  function compileRuleGroups(rules, fields) {
    const positive = /* @__PURE__ */ new Map();
    const groups = [];
    for (const rule of rules) {
      const field = fields.get(rule.field);
      const compiled = { ...rule, operands: driveReportAcceptsList(rule.operator) ? operands(rule.value, field, rule.operator) : [] };
      const matches = (row) => match(rowValue(row, rule.field), compiled, field);
      if (!positiveOperators.has(rule.operator)) {
        groups.push([matches]);
        continue;
      }
      if (!positive.has(rule.field)) {
        positive.set(rule.field, []);
        groups.push(positive.get(rule.field));
      }
      positive.get(rule.field).push(matches);
    }
    return groups;
  }
  function matchesRuleGroup(row, group) {
    return group.some((matches) => matches(row));
  }
  function filterDriveReport(rows, rules, fields) {
    if (!rules.length || !rules.every((rule) => validRule(rule, fields))) return [];
    const groups = compileRuleGroups(rules, fields);
    return rows.filter((row) => groups.every((group) => matchesRuleGroup(row, group)));
  }
  function compareRows(left, right, sorting, fields) {
    for (const { column, direction } of sorting) {
      const a = rowValue(left, column), b = rowValue(right, column);
      if (a === b) continue;
      if (!a || !b) return a ? -1 : 1;
      const result = compare(a, b, fields.get(column));
      if (result) return direction === "desc" ? -result : result;
    }
    return 0;
  }
  function sortDriveReport(rows, sorting, fields) {
    return sorting.length ? rows.toSorted((a, b) => compareRows(a, b, sorting, fields)) : rows;
  }

  // src/views/drive/drive-report-builder.js
  function element(tag, text2 = "") {
    const node = document.createElement(tag);
    node.textContent = text2;
    return node;
  }
  function button(label, command) {
    const node = element("button", label);
    node.type = "button";
    node.onclick = command;
    return node;
  }
  function select(options, selected, label) {
    const node = element("select");
    node.setAttribute("aria-label", label);
    node.append(...options.map(([value, text2]) => new Option(text2, value)));
    node.value = selected;
    return node;
  }
  function labelControl(text2, control) {
    const label = element("label", text2);
    label.append(control);
    return label;
  }
  function ruleEditor({ field, operator, value }, ctx) {
    const line = element("div");
    line.className = "drive-custom-rule";
    const fields = select(ctx.fieldOptions, field, "Filter column");
    const operators2 = select([...driveReportOperators], operator, "Filter operator");
    const input = element("input");
    input.setAttribute("aria-label", "Filter value");
    input.maxLength = 500;
    input.value = value;
    const sync = () => {
      input.disabled = !driveReportNeedsValue(operators2.value);
      input.placeholder = driveReportAcceptsList(operators2.value) ? "Separate values with commas" : "Value";
      ctx.refresh();
    };
    const remove = button("Remove rule", () => {
      line.remove();
      ctx.refresh();
    });
    line.append(fields, operators2, input, remove);
    operators2.onchange = sync;
    input.disabled = !driveReportNeedsValue(operator);
    input.placeholder = driveReportAcceptsList(operator) ? "Separate values with commas" : "Value";
    line.readRule = () => ({ field: fields.value, operator: operators2.value, value: input.disabled ? "" : input.value.trim() });
    return line;
  }
  function columnPicker(ctx, selected) {
    const fieldset = element("fieldset");
    const grid = element("div");
    grid.className = "drive-custom-columns";
    const entries = ctx.fieldOptions.map(([key, text2]) => {
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.value = key;
      checkbox.checked = selected.includes(key);
      grid.append(labelControl(text2, checkbox));
      return checkbox;
    });
    const apply = (predicate) => {
      entries.forEach((input) => {
        input.checked = predicate(input.value);
      });
      ctx.refresh();
    };
    fieldset.append(
      element("legend", "Data / Columns to Show"),
      button("Select All", () => apply(() => true)),
      button("Core Columns", () => apply((key) => driveReportCoreColumns.includes(key))),
      grid
    );
    return { fieldset, read: () => entries.filter((input) => input.checked).map((input) => input.value) };
  }
  function visibilityPicker(selected) {
    const fieldset = element("fieldset");
    fieldset.append(element("legend", "Visibility / Sharing"));
    for (const [value, text2] of [
      ["core_three", "Only Dylan, Megan, & JD"],
      ["drive_and_reports_users", "All Users with Drive Mode & Reports Access"]
    ]) {
      const input = element("input");
      Object.assign(input, { type: "radio", name: "visibility_scope", value, checked: value === selected });
      fieldset.append(labelControl(text2, input));
    }
    return fieldset;
  }
  function reportFormControls(options, report) {
    const form = element("form");
    const name = element("input");
    Object.assign(name, { required: true, maxLength: 100, value: report?.name || "" });
    const rules = element("div");
    const counter = element("output");
    counter.setAttribute("aria-live", "polite");
    const status = element("p");
    status.setAttribute("role", "alert");
    const submit = element("button", "Save & Run Report");
    submit.type = "submit";
    const ctx = { fieldOptions: [...options.fields].map(([key, field]) => [key, field.label]) };
    const columns = columnPicker(ctx, report?.visible_columns ?? driveReportCoreColumns);
    const visibility = visibilityPicker(report?.visibility_scope || "core_three");
    return { form, name, rules, counter, status, submit, ctx, columns, visibility };
  }
  function buildDialogForm(dialog, options, report) {
    const { form, name, rules, counter, status, submit, ctx, columns, visibility } = reportFormControls(options, report);
    const read = () => ({
      ...report && { id: report.id, updated_at: report.updated_at },
      name: name.value.trim(),
      filter_rules: [...rules.children].map((row) => row.readRule()),
      visible_columns: columns.read(),
      visibility_scope: form.elements.visibility_scope.value,
      sort_config: report?.sort_config || []
    });
    const add = () => {
      if (rules.children.length >= 32) return;
      rules.append(ruleEditor({ field: "COMMONNAME", operator: "contains", value: "" }, ctx));
      ctx.refresh();
    };
    ctx.refresh = () => {
      const definition = read();
      const count = options.count(definition.filter_rules);
      counter.textContent = count === null ? "Matching Rows: Loading inventory\u2026" : "Matching Rows: " + count.toLocaleString();
      submit.disabled = options.busy() || count === null || !validDriveReport(definition, options.fields);
      addRule.disabled = rules.children.length >= 32;
    };
    const addRule = button("Add Filter Rule", add);
    for (const rule of report?.filter_rules || [{ field: "COMMONNAME", operator: "contains", value: "" }]) rules.append(ruleEditor(rule, ctx));
    form.append(
      element("h2", report ? "Edit Custom Report" : "Build New Report"),
      labelControl("Report Name", name),
      element("h3", "Filter Rules"),
      rules,
      addRule,
      element("p", "Equals and Contains use any comma-separated value. Positive rules for the same column match any of those rules."),
      counter,
      columns.fieldset,
      visibility,
      status,
      button("Cancel", () => {
        if (!options.busy()) dialog.close();
      }),
      submit
    );
    form.oninput = ctx.refresh;
    form.onsubmit = (event) => {
      event.preventDefault();
      void saveDialogReport(options, dialog, read(), status, ctx.refresh);
    };
    dialog.append(form);
    ctx.refresh();
    return ctx.refresh;
  }
  async function saveDialogReport(options, dialog, definition, status, refresh) {
    if (options.busy() || !validDriveReport(definition, options.fields)) return;
    try {
      status.textContent = "";
      const pending = options.save(definition);
      refresh();
      if (await pending && dialog.open) dialog.close();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      if (dialog.open) refresh();
    }
  }
  function openDriveReportBuilder(options, report) {
    const dialog = element("dialog");
    dialog.className = "drive-custom-report-dialog";
    dialog.setAttribute("aria-label", report ? "Edit Custom Report" : "Build New Report");
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.addEventListener("cancel", (event) => {
      if (options.busy()) event.preventDefault();
    });
    document.body.append(dialog);
    dialog.refreshPreview = buildDialogForm(dialog, options, report);
    dialog.showModal();
    return dialog;
  }

  // src/views/drive/drive-report-transport.js
  var pageSize = 100;
  var timeoutMs = 8e3;
  async function readResponse(response) {
    if (!response.ok) {
      const msg = response.status === 409 ? "The report changed. Refresh the list before retrying." : "Custom Reports request failed (HTTP " + response.status + ").";
      throw Object.assign(new Error(msg), { status: response.status });
    }
    return response.json();
  }
  async function listReports(request, session, signal) {
    const reports = [];
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let cursor;
    for (; ; ) {
      const page = await request({ command: "list", id: cursor }, session, deadline);
      if (!Array.isArray(page) || page.length > pageSize) throw Error("Invalid Saved Drive Reports page.");
      reports.push(...page);
      if (page.length < pageSize) return reports;
      const next = page.at(-1)?.id;
      if (!next || cursor && next <= cursor) throw Error("Invalid Saved Drive Reports cursor.");
      cursor = next;
    }
  }
  function createDriveReportTransport({ url, requireSession, requireOwner, send }) {
    async function request(command, session, signal = AbortSignal.timeout(timeoutMs)) {
      const { headers, owner } = session ?? await requireSession();
      signal.throwIfAborted();
      const receipt = await send(url, {
        method: "POST",
        signal,
        headers,
        body: JSON.stringify({ action: "staging_saved_drive_reports", ...command }),
        cache: "no-store",
        referrerPolicy: "no-referrer",
        recoverableRpcAttempt: true
      }, timeoutMs, "Custom Reports", readResponse);
      await requireOwner(owner);
      signal.throwIfAborted();
      return receipt;
    }
    async function save(definition, actor) {
      const { id, updated_at, ...input } = definition;
      const target = id || crypto.randomUUID();
      const receipt = await request({
        command: id ? "update" : "create",
        id: target,
        expected_revision: updated_at,
        definition: input
      });
      if (receipt?.id !== target || receipt.updated_by !== actor || receipt.name !== input.name || receipt.visibility_scope !== input.visibility_scope || !receipt.updated_at || receipt.updated_at === updated_at) {
        throw Error("The report save receipt did not match this report.");
      }
      return receipt;
    }
    async function remove(report, actor) {
      const receipt = await request({ command: "delete", id: report.id, expected_revision: report.updated_at });
      if (receipt?.id !== report.id || receipt.updated_at !== report.updated_at || receipt.deleted_by !== actor) {
        throw Error("The report deletion receipt did not match this report.");
      }
      return receipt.id;
    }
    async function list(signal) {
      return listReports(request, await requireSession(), signal);
    }
    return { list, save, remove };
  }

  // src/views/drive/drive-report-results.js
  function toolbarButton(label, action) {
    const button2 = document.createElement("button");
    Object.assign(button2, { type: "button", textContent: label, onclick: action });
    return button2;
  }
  function mountReportToolbar(host, report, count, commands) {
    let bar = host?.previousElementSibling;
    if (!bar?.hasAttribute("data-drive-custom-toolbar")) bar = null;
    if (!report) return bar?.remove();
    if (!bar) {
      bar = document.createElement("div");
      bar.dataset.driveCustomToolbar = "";
      bar.className = "drive-custom-report-actions";
      host.before(bar);
    }
    const signature = JSON.stringify([report.id, report.updated_at, report.name, count, !!commands.edit]);
    if (bar.dataset.signature === signature) return;
    const title = document.createElement("strong");
    title.textContent = report.name + " \xB7 " + count.toLocaleString() + " rows";
    bar.replaceChildren(title);
    if (commands.edit) bar.append(toolbarButton("Edit", commands.edit), removeReportControl(commands.remove));
    bar.append(toolbarButton("Clear / All Rows", commands.clear));
    bar.dataset.signature = signature;
  }
  function removeReportControl(remove) {
    const actions = document.createElement("span");
    const start = toolbarButton("Delete", () => {
      actions.replaceChildren(
        toolbarButton("Cancel", () => actions.replaceChildren(start)),
        toolbarButton("Confirm Delete", remove)
      );
      actions.firstElementChild.focus();
    });
    actions.append(start);
    return actions;
  }
  function mountDriveReportCatalog(host, reports, open) {
    let bar = host.querySelector("[data-custom-drive-reports-catalog]");
    if (!bar) {
      bar = document.createElement("div");
      bar.dataset.customDriveReportsCatalog = "";
      bar.className = "drive-custom-report-actions";
      host.prepend(bar);
    }
    bar.hidden = !reports.length;
    const signature = JSON.stringify(reports.map(({ id, name }) => [id, name]));
    if (bar.dataset.signature === signature) return;
    const select2 = document.createElement("select");
    select2.setAttribute("aria-label", "Custom Reports");
    select2.append(new Option("Custom Reports", ""), ...reports.map((report) => new Option(report.name, report.id)));
    select2.onchange = () => {
      if (select2.value) open(select2.value);
      select2.value = "";
    };
    bar.replaceChildren(select2);
    bar.dataset.signature = signature;
  }

  // src/views/drive/drive-report-context.js
  var fieldLabels = {
    CONTSIZE: "Cont Size",
    LOCATIONCODE: "Block / Location",
    LOTCODE: "Lot Code",
    PTRAVAILABLE: "Available",
    HOLDSTOPREASON: "Hold / Stop Reason",
    ASSIGNEDTO: "Eval Owner",
    DESIGITEM: "DesigItem",
    LOC_MATCH_QTY: "Loc Photo Match Qty"
  };
  var evaluationFields = [
    { key: "SPEC", label: "Spec" },
    { key: "CALIPER", label: "Caliper" },
    { key: "AV_NOTE", label: "AV Note" },
    { key: "LOC_MATCH_PCT", label: "Loc Match %", numeric: true },
    { key: "HAS_PHOTOS", label: "Has Photos" }
  ];
  var evaluationKeys = new Set(evaluationFields.map((field) => field.key));
  function reportUsername() {
    if (!nativeAuthSessionActive || window.__agdataSessionBoundary || nativeAuthProfile?.username !== currentUser || borrowedHelpPreview()) return "";
    return ["all", "own"].includes(getActiveEvalReportsAccess().scope) ? currentUser : "";
  }
  function reportIdentity() {
    const username = reportUsername();
    if (!username) return "";
    const views = resolveUserAccessMatrix(username)?.view_permissions;
    return JSON.stringify([getSupabaseReadIdentityScope(), getBloomscapesFarm(), views?.view_drive_mode, views?.view_reports]);
  }
  function reportCacheIdentity() {
    const username = reportUsername();
    if (!username) return "";
    const views = resolveUserAccessMatrix(username)?.view_permissions;
    return JSON.stringify([
      location.origin,
      nativeAuthProfile.id || username,
      getBloomscapesFarm(),
      views?.view_drive_mode,
      views?.view_reports
    ]);
  }
  function recordReportFailure(operation, error) {
    window.GncRuntimeWatchdog?.record?.("RPC_FAILURE", {
      severity: "medium",
      sub_module: "custom_reports",
      error_message: "RPC_FAILURE:custom_reports:" + operation.toUpperCase() + (error.status ? "_HTTP_" + error.status : "_FAILED"),
      suspected_functions: ["DriveReportWorkspace." + (operation === "list" ? "readReports" : "save")]
    });
  }
  function driveCropSettings() {
    return { season: getConfiguredCurrentSeasonCode(), saleyear: getConfiguredCurrentSalesYearCode() };
  }
  function driveReportCropCatalog() {
    const farm = getBloomscapesFarm();
    const rows = getDriveAuthorizedBrowseRows(fullInventory);
    const settings = driveCropSettings();
    const key = JSON.stringify(["drive-crop-catalog", farm, settings]);
    return getCanonicalDriveProjection(rows, key, () => cropReportCatalog(rows.filter((row) => evalReportRowIsInFarm(row, farm)), settings));
  }
  function projectReportRow(row) {
    const drive = projectDriveReport2Row(row);
    let canonical;
    return { row, value: (key) => {
      if (key === "SEASON") return inventoryReportSeason(row);
      if (!evaluationKeys.has(key)) return drive.value(key);
      canonical ||= resolveCanonicalInventoryRow(row) || row;
      if (key === "HAS_PHOTOS") return getLocPhotoEvidenceState(canonical, "drive").photoCount > 0 ? "Yes" : "No";
      if (key === "LOC_MATCH_PCT") return driveReport2Value(canonical.LOC_MATCH_PCT ?? canonical.loc_match_pct ?? canonical.MATCH);
      return driveReport2Value(getItemDisplayValue(canonical, key, "drive"));
    } };
  }
  function authorizedReportRows() {
    const master = getDatasetState("master");
    if (master.rowCompleteness !== "complete" && !master.fullLoaded && productionDisplayMasterReceipt?.rows !== fullInventory) return null;
    const rows = getDriveAuthorizedBrowseRows(getDriveModeItems());
    return getCanonicalDriveProjection(rows, "prod-custom-drive-reports", () => rows.map(projectReportRow));
  }
  function refreshReportView() {
    if (isViewVisible("drive")) renderDrive();
    else if (isViewVisible("reports")) renderReports();
  }
  function openReportDrive() {
    const state = getDriveReport2State(driveReport2Context());
    if (state.scoped) driveReport2ApplySaved(state, "");
    const evaluator = getDriveEvaluatorReportState();
    if (evaluator) evaluator.report = "";
    resetDriveDrillSelectionState();
    if (!isViewVisible("drive")) switchView("drive", { forceRender: true });
    if (!driveReport2BrowseTab(activeDriveTab)) setDriveTab("name", { exitReport: true });
    else refreshReportView();
  }
  function matchPhysicalRows(rows, report, fields) {
    const key = JSON.stringify(["drive-custom-rows", report.id, report.filter_rules, report.sort_config]);
    return getCanonicalDriveProjection(rows, key, () => {
      const projected = getCanonicalDriveProjection(rows, "prod-custom-drive-reports", () => rows.map(projectReportRow));
      const matches = filterDriveReport(projected, report.filter_rules, fields);
      return sortDriveReport(matches, report.sort_config, fields).map((entry) => entry.row);
    });
  }
  async function requireDriveReportSession() {
    const { owner } = await requireBloomscapesSession();
    const headers = await getNativeAuthRequestHeaders();
    await requireBloomscapesOwner(owner);
    if (!headers) throw Object.assign(
      new Error("Custom Reports is waiting for account verification. Try again."),
      { code: "NATIVE_PROFILE_RETRY_REQUIRED" }
    );
    return { headers, owner };
  }
  function liveDriveReportContext() {
    const fields = [...driveReport2Fields(DRIVE_COLUMN_FILTER_ALLOWED_HEADERS), ...evaluationFields];
    return {
      fields: new Map(fields.map((field) => [field.key, { ...field, label: fieldLabels[field.key] || field.label }])),
      username: reportUsername,
      identity: reportIdentity,
      cacheIdentity: reportCacheIdentity,
      recordFailure: recordReportFailure,
      rows: authorizedReportRows,
      project: projectReportRow,
      match: matchPhysicalRows,
      openDrive: openReportDrive,
      cropCatalog: driveReportCropCatalog,
      cropSettings: driveCropSettings,
      projectRows: getCanonicalDriveProjection,
      isDrive: () => isViewVisible("drive"),
      refresh: refreshReportView,
      notice: (message) => showToast("Custom Reports", message, true),
      transport: {
        url: APP_API_FUNCTION_URL,
        requireSession: requireDriveReportSession,
        requireOwner: requireBloomscapesOwner,
        send: fetchWithTimeout
      },
      browse: () => activeDriveMode === "ok" && driveReport2BrowseTab(activeDriveTab)
    };
  }

  // src/views/drive/drive-report-selection.js
  var customPrefix = "custom:";
  var legacyCropRoll = /^\s*crop[\s_-]+roll(?:\b|_)/i;
  var rowId = (row) => String(row.UNIQUE_ID ?? row.unique_id ?? "").trim();
  function customReportKey(report) {
    return customPrefix + report.id;
  }
  function isVisibleSavedReport(report) {
    const name = String(report?.name ?? report?.report_name ?? "");
    return report?.id !== "b90a1a70-4532-4587-b8ca-c469bef71585" && name.trim().toLowerCase() !== shftReportLabel.toLowerCase() && !legacyCropRoll.test(name);
  }
  function driveReportChoices(catalog, reports) {
    return [...catalog.choices, ...reports.map((report) => ({ id: customReportKey(report), label: report.name }))];
  }
  function matchingDriveReportRows(rows, selection, catalog, reports, match2) {
    if (!selection.size) return rows;
    const custom = reports.filter((report) => selection.has(customReportKey(report)));
    const crops = new Set([...selection].filter((id) => !id.startsWith(customPrefix)));
    if (!crops.size && custom.length === 1) return distinctRows(match2(rows, custom[0]));
    const matches = new Set(crops.size ? selectedCropRows(catalog, crops).map(rowId) : []);
    for (const report of custom) {
      for (const row of match2(rows, report)) matches.add(rowId(row));
    }
    return distinctRows(rows.filter((row) => matches.has(rowId(row))));
  }
  function distinctRows(rows) {
    const distinct = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const id = rowId(row);
      if (id && !distinct.has(id)) distinct.set(id, row);
    }
    return [...distinct.values()];
  }

  // src/views/drive/drive-report-library.js
  var prefix = "bloomscapes.custom-drive-reports.v1:";
  var transient = /* @__PURE__ */ new Set([0, 408, 425, 429, 502, 503, 504]);
  function cacheKey(identity) {
    return prefix + identity;
  }
  function usableReports(reports, fields) {
    return Array.isArray(reports) ? reports.filter((report) => typeof report?.id === "string" && isVisibleSavedReport(report) && validDriveReport(report, fields)) : [];
  }
  function cachedDriveReports(identity, fields) {
    if (!identity) return [];
    try {
      const saved = JSON.parse(globalThis.localStorage.getItem(cacheKey(identity)));
      const reports = usableReports(saved, fields);
      if (Array.isArray(saved) && saved.length !== reports.length) storeDriveReports(identity, reports);
      return reports;
    } catch {
      return [];
    }
  }
  function storeDriveReports(identity, reports) {
    if (!identity) return;
    try {
      globalThis.localStorage.setItem(cacheKey(identity), JSON.stringify(reports));
    } catch {
    }
  }
  function wasDriveReportCanceled(error) {
    return error?.name === "AbortError" || error?.code === "REQUEST_ABORTED";
  }
  function waitForRetry(signal) {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, 800);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
  async function loadDriveReports(list, signal, fields) {
    if (globalThis.navigator?.onLine === false) return null;
    let reports;
    try {
      reports = await list(signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!transient.has(error.status) && error.name !== "TimeoutError" && error.code !== "NATIVE_PROFILE_RETRY_REQUIRED" && error.code !== "TRANSPORT_TIMEOUT" && !(error instanceof TypeError)) throw error;
      await waitForRetry(signal);
      signal.throwIfAborted();
      if (globalThis.navigator?.onLine === false) return null;
      reports = await list(signal);
    }
    return usableReports(reports, fields);
  }

  // src/ui/drive-report-multiselect.js
  var allRows = "All Rows (None)";
  var pickers = /* @__PURE__ */ new WeakMap();
  var template = `
    <header class="drive-report-modal-header">
        <div>
            <div class="drive-report-modal-eyebrow">Drive Mode Filter</div>
            <h2 id="drive-report-modal-title" tabindex="-1" autofocus>Select Reports</h2>
        </div>
        <output data-drive-report-count aria-live="polite"></output>
    </header>
    <div class="drive-report-modal-search">
        <input type="search" class="excel-filter-search" aria-label="Search reports" placeholder="Search reports...">
    </div>
    <div role="group" aria-label="Reports" data-drive-report-choices></div>
    <p data-drive-report-empty hidden>No reports match your search.</p>
    <div data-drive-report-status hidden>
        <p role="alert" data-drive-report-error></p>
        <button type="button" data-drive-report-retry>Retry</button>
    </div>
    <footer class="drive-report-modal-footer">
        <button type="button" data-drive-report-build>Build New</button>
        <button type="button" data-drive-report-clear>Clear</button>
        <button type="button" data-drive-report-cancel>Cancel</button>
        <button type="button" data-drive-report-done>Done</button>
    </footer>`;
  function option(choice, checked) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    Object.assign(input, { type: "checkbox", value: choice.id, checked });
    label.append(input, choice.label);
    return label;
  }
  function searchWords(value) {
    return String(value).toLowerCase().trim().split(/\s+/).filter(Boolean);
  }
  function filterChoices(picker) {
    const words = searchWords(picker.search.value);
    for (const label of picker.list.children) {
      const text2 = label.textContent.toLowerCase();
      label.hidden = !words.every((word) => text2.includes(word));
    }
    picker.empty.hidden = Array.from(picker.list.children).some((label) => !label.hidden);
  }
  function paintChecklist(picker) {
    const choices = picker.model.choices;
    const available = new Set(choices.map((choice) => choice.id));
    for (const key of picker.draft) {
      if (!available.has(key)) picker.draft.delete(key);
    }
    const signature = JSON.stringify(choices.map(({ id, label }) => [id, label]));
    if (signature !== picker.list.dataset.signature) {
      picker.list.replaceChildren(...choices.map((choice) => option(choice, picker.draft.has(choice.id))));
      picker.list.dataset.signature = signature;
    } else {
      for (const { firstElementChild: input } of picker.list.children) input.checked = picker.draft.has(input.value);
    }
    filterChoices(picker);
    picker.count.textContent = picker.draft.size + " selected";
  }
  function paintStatus(picker) {
    const message = picker.model.error || "";
    picker.status.hidden = !message;
    picker.error.textContent = message;
  }
  function openPicker(picker) {
    if (picker.dialog.open) return;
    picker.draft = new Set(picker.model.selected);
    picker.search.value = "";
    paintChecklist(picker);
    picker.list.scrollTop = 0;
    picker.dialog.showModal();
    picker.trigger.setAttribute("aria-expanded", "true");
    picker.model.open?.(true);
  }
  function commit(picker, selection) {
    picker.dialog.close();
    picker.model.apply(selection);
  }
  function bindPicker(picker) {
    const { dialog, trigger, list, count, search } = picker;
    trigger.onclick = () => openPicker(picker);
    search.oninput = () => {
      list.scrollTop = 0;
      filterChoices(picker);
    };
    list.onchange = ({ target }) => {
      if (target.checked) picker.draft.add(target.value);
      else picker.draft.delete(target.value);
      count.textContent = picker.draft.size + " selected";
    };
    dialog.onclose = () => {
      if (!dialog.open) {
        trigger.setAttribute("aria-expanded", "false");
        picker.model.open?.(false);
        paintStatus(picker);
      }
    };
    dialog.querySelector("[data-drive-report-retry]").onclick = () => picker.model.retry?.();
    dialog.querySelector("[data-drive-report-done]").onclick = () => commit(picker, picker.draft);
    dialog.querySelector("[data-drive-report-clear]").onclick = () => commit(picker, /* @__PURE__ */ new Set());
    dialog.querySelector("[data-drive-report-cancel]").onclick = () => dialog.close();
    picker.builder.onclick = () => {
      dialog.close();
      picker.model.build?.();
    };
  }
  function mount2(host) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.dataset.driveReportTrigger = "";
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", "drive-report-menu");
    trigger.setAttribute("aria-expanded", "false");
    const dialog = document.createElement("dialog");
    dialog.id = "drive-report-menu";
    dialog.setAttribute("aria-labelledby", "drive-report-modal-title");
    dialog.innerHTML = template;
    host.replaceChildren(trigger, dialog);
    const picker = {
      trigger,
      dialog,
      list: dialog.querySelector("[data-drive-report-choices]"),
      search: dialog.querySelector("input"),
      count: dialog.querySelector("[data-drive-report-count]"),
      empty: dialog.querySelector("[data-drive-report-empty]"),
      builder: dialog.querySelector("[data-drive-report-build]"),
      status: dialog.querySelector("[data-drive-report-status]"),
      error: dialog.querySelector("[data-drive-report-error]")
    };
    bindPicker(picker);
    pickers.set(host, picker);
    return picker;
  }
  function paintDriveReportPicker(host, model) {
    const picker = pickers.get(host) || mount2(host);
    if (picker.dialog.open && picker.model?.owner !== model.owner) picker.dialog.close();
    picker.model = model;
    const labels = new Map(model.choices.map(({ id, label }) => [id, label]));
    const active = [...model.selected].filter((id) => labels.has(id));
    const suffix = active.length > 1 ? " + " + (active.length - 1) + " more" : "";
    picker.trigger.textContent = "Report: " + (labels.get(active[0]) || allRows) + suffix;
    picker.builder.hidden = !model.build;
    if (picker.dialog.open) paintChecklist(picker);
    paintStatus(picker);
  }
  function closeDriveReportPicker(host) {
    const dialog = pickers.get(host)?.dialog;
    if (dialog?.open) dialog.close();
  }

  // src/views/drive/drive-report-workspace.js
  var DriveReportWorkspace = class {
    constructor(context) {
      this.context = context;
      this.transport = createDriveReportTransport(context.transport || {});
    }
    getState() {
      const key = this.context.identity();
      if (this.state?.key !== key) {
        this.state?.dialog?.close();
        this.state?.reader?.abort();
        const cacheIdentity = key ? this.context.cacheIdentity?.() || key : "";
        this.state = {
          key,
          cacheIdentity,
          reports: cachedDriveReports(cacheIdentity, this.context.fields),
          selection: /* @__PURE__ */ new Set(),
          readAfter: 0,
          revision: 0
        };
      }
      return this.state;
    }
    current(candidate) {
      return candidate === this.getState() && Boolean(candidate.key);
    }
    canWrite() {
      return canAuthorDriveReport(this.context.username());
    }
    replaceReports(candidate, reports) {
      candidate.reports = reports;
      storeDriveReports(candidate.cacheIdentity, reports);
      const authorized = new Set(reports.map(customReportKey));
      for (const key of candidate.selection) {
        if (key.startsWith("custom:") && !authorized.has(key)) candidate.selection.delete(key);
      }
    }
    async readReports(candidate, foreground = false) {
      if (!this.current(candidate) || candidate.reader && !candidate.reader.signal.aborted || candidate.busy || !foreground && Date.now() < candidate.readAfter) return;
      const reader = new AbortController();
      const revision = candidate.revision;
      candidate.reader = reader;
      candidate.readAfter = Date.now() + 3e4;
      candidate.loadError = "";
      try {
        const reports = await loadDriveReports(this.transport.list, reader.signal, this.context.fields);
        if (!reader.signal.aborted && reports && this.current(candidate) && candidate.revision === revision) {
          this.replaceReports(candidate, reports);
          this.context.refresh();
        }
      } catch (error) {
        this.reportReadFailure(candidate, error, reader);
      } finally {
        if (candidate.reader === reader) candidate.reader = null;
      }
    }
    reportReadFailure(candidate, error, reader) {
      if (reader.signal.aborted || wasDriveReportCanceled(error) || !this.current(candidate) || !candidate.pickerOpen || !this.context.isDrive() || globalThis.document?.hidden || globalThis.navigator?.onLine === false) return;
      candidate.loadError = "Saved reports could not be loaded. Retry to refresh the list.";
      this.context.recordFailure?.("list", error);
      this.context.refresh();
    }
    setPickerOpen(candidate, open) {
      if (!this.current(candidate)) return;
      candidate.pickerOpen = open;
      candidate.loadError = "";
      if (open) void this.readReports(candidate, true);
      else candidate.reader?.abort();
    }
    selectReport(candidate, id) {
      if (!this.current(candidate) || !candidate.reports.some((report) => report.id === id)) return;
      candidate.selection = /* @__PURE__ */ new Set([customReportKey({ id })]);
      this.context.openDrive();
    }
    async save(candidate, definition) {
      if (!this.current(candidate) || !this.canWrite() || candidate.busy) return false;
      candidate.busy = true;
      candidate.revision += 1;
      try {
        const receipt = await this.transport.save(definition, this.context.username());
        if (!this.current(candidate) || !this.canWrite()) return false;
        this.replaceReports(candidate, [...candidate.reports.filter((row) => row.id !== receipt.id), receipt].filter(isVisibleSavedReport));
        if (this.context.isDrive()) this.selectReport(candidate, receipt.id);
        return true;
      } catch (error) {
        if (wasDriveReportCanceled(error) || !this.current(candidate)) return false;
        if (error.status !== 409 && globalThis.navigator?.onLine !== false) this.context.recordFailure?.("save", error);
        throw error;
      } finally {
        candidate.busy = false;
      }
    }
    async remove(candidate, report) {
      if (!this.current(candidate) || !this.canWrite() || candidate.busy) return;
      candidate.busy = true;
      candidate.revision += 1;
      try {
        const id = await this.transport.remove(report, this.context.username());
        if (!this.current(candidate)) return;
        this.replaceReports(candidate, candidate.reports.filter((row) => row.id !== id));
        this.context.refresh();
      } catch (error) {
        if (this.current(candidate)) this.context.notice(error.message);
      } finally {
        candidate.busy = false;
      }
    }
    openEditor(candidate, report) {
      if (!this.current(candidate) || !this.canWrite() || candidate.dialog?.open) return;
      let result;
      candidate.dialog = openDriveReportBuilder({
        fields: this.context.fields,
        count: (rules) => {
          const rows = this.context.rows();
          if (!rows) return null;
          const signature = JSON.stringify(rules);
          if (result?.rows !== rows || result.signature !== signature) {
            result = { rows, signature, count: filterDriveReport(rows, rules, this.context.fields).length };
          }
          return result.count;
        },
        busy: () => candidate.busy,
        save: (definition) => this.save(candidate, definition)
      }, report);
    }
    selected() {
      const candidate = this.getState();
      if (candidate.selection.size !== 1) return;
      return candidate.reports.find((report) => candidate.selection.has(customReportKey(report)));
    }
    selectionSignature() {
      const { selection, reports } = this.getState();
      if (!selection.size || !this.context.browse()) return "";
      const custom = reports.filter((report) => selection.has(customReportKey(report)));
      return JSON.stringify([...selection, this.context.cropSettings(), custom.map((report) => [report.id, report.updated_at])]);
    }
    scopeRows(rows) {
      const signature = this.selectionSignature();
      if (!signature || !rows.length) return rows;
      const { selection, reports } = this.getState();
      return this.context.projectRows(rows, "drive-report-union:" + signature, () => matchingDriveReportRows(
        rows,
        selection,
        this.context.cropCatalog(),
        reports,
        (input, report) => this.context.match(input, report, this.context.fields)
      ));
    }
    cardRenderer(render, report) {
      const extras = report.visible_columns.filter((key) => !driveReportCoreColumns.includes(key));
      if (!extras.length) return render;
      return (item) => {
        const row = this.context.project(item);
        const card = render(item);
        const chips = extras.filter((key) => !card.includes('data-inventory-card-field="' + key.toLowerCase() + '"')).map((key) => '<span class="drive-custom-field">' + esc(this.context.fields.get(key).label) + " \xB7 " + esc(row.value(key) || "\u2014") + "</span>");
        const details = '<div class="app-drive-card-details">';
        return chips.length ? card.replace(details, () => details + "<div>" + chips.join("") + "</div>") : card;
      };
    }
    updateSelection(candidate, keys = []) {
      if (!this.current(candidate) || !this.context.isDrive()) return;
      candidate.selection = new Set(keys);
      if (this.context.browse()) this.context.refresh();
      else this.context.openDrive();
    }
    mountMode() {
      const host = document.querySelector("[data-drive-crop-reports]");
      if (!host) return;
      const candidate = this.getState();
      const scope = getActiveEvalReportsAccess().scope;
      host.hidden = !candidate.key || activeDriveMode !== "ok" || isBloomscapesDriveTour();
      if (host.hidden) return closeDriveReportPicker(host);
      syncDriveBrowseEntry(candidate);
      const catalog = scope === "hidden" ? { choices: [] } : this.context.cropCatalog();
      const choices = driveReportChoices(catalog, candidate.reports);
      const available = new Set(choices.map((choice) => choice.id));
      for (const key of candidate.selection) {
        if (!available.has(key) && (scope === "hidden" || key.startsWith("custom:"))) candidate.selection.delete(key);
      }
      host.hidden = !catalog.choices.length && !candidate.reports.length && !this.canWrite();
      if (host.hidden) return closeDriveReportPicker(host);
      paintDriveReportPicker(host, {
        choices,
        owner: candidate,
        selected: candidate.selection,
        apply: (keys) => this.updateSelection(candidate, keys),
        build: this.canWrite() ? () => this.openEditor(candidate) : null,
        error: candidate.loadError,
        open: (open) => this.setPickerOpen(candidate, open),
        retry: () => {
          void this.readReports(candidate, true);
          this.context.refresh();
        }
      });
      if (candidate.dialog?.open) candidate.dialog.refreshPreview();
    }
    render(host, crumb) {
      if (!host) return false;
      const report = this.context.browse() && this.selected();
      const count = report ? renderDriveReportBrowse(host, crumb, report) : 0;
      this.toolbar(host, count);
      return Boolean(report);
    }
    toolbar(host, count) {
      const candidate = this.getState();
      const report = this.context.browse() && this.selected();
      mountReportToolbar(host, report, count, {
        edit: this.canWrite() ? () => this.openEditor(candidate, report) : null,
        remove: () => void this.remove(candidate, report),
        clear: () => this.updateSelection(candidate)
      });
    }
    mountCatalog(host) {
      if (!host) return;
      const candidate = this.getState();
      mountDriveReportCatalog(host, candidate.reports, (id) => this.selectReport(candidate, id));
      void this.readReports(candidate);
    }
  };
  var driveReportWorkspace;
  function currentWorkspace() {
    if (!driveReportWorkspace) {
      driveReportWorkspace = new DriveReportWorkspace(liveDriveReportContext());
      connectDriveReportBrowse(driveReportWorkspace, window);
    }
    return driveReportWorkspace;
  }
  if (globalThis.window) window.GncCustomDriveReports = { get: currentWorkspace, av: avShftReport };
})();
