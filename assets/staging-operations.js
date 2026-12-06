"use strict";
(() => {
  // src/ui/continuous-list.js
  var continuousListObservers = /* @__PURE__ */ new WeakMap();
  function observeContinuousListEnd(sentinel, load) {
    const previous = continuousListObservers.get(sentinel);
    if (previous) previous.disconnect();
    continuousListObservers.delete(sentinel);
    if (!load || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver((entries) => {
      if (!sentinel.isConnected) {
        observer.disconnect();
        return;
      }
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void load();
    }, { rootMargin: "80px" });
    continuousListObservers.set(sentinel, observer);
    observer.observe(sentinel);
  }

  // src/ui/prod-schedule-list-hydrator.js
  var work = /* @__PURE__ */ new WeakMap();
  function cancelListHydration(host) {
    const pending = work.get(host);
    if (!pending) return;
    pending.clock.cancelAnimationFrame(pending.frame);
    work.delete(host);
  }
  function appendChunk(host, entries, draw, start, size, replace) {
    const fragment = host.ownerDocument.createDocumentFragment();
    const end = Math.min(start + size, entries.length);
    for (let index = start; index < end; index++) draw(fragment, entries[index]);
    if (replace) host.replaceChildren(fragment);
    else host.append(fragment);
    return end;
  }
  function continueList(host, pending) {
    if (work.get(host) !== pending) return;
    if (!host.isConnected || !pending.current()) {
      work.delete(host);
      return;
    }
    pending.offset = appendChunk(host, pending.entries, pending.draw, pending.offset, 250, false);
    if (pending.offset < pending.entries.length) queueChunk(host, pending);
    else work.delete(host);
  }
  function queueChunk(host, pending) {
    pending.frame = pending.clock.requestAnimationFrame(() => continueList(host, pending));
  }
  function hydrateFullList(host, entries, draw, { current = () => true, append = false } = {}) {
    cancelListHydration(host);
    const offset = appendChunk(host, entries, draw, 0, 80, !append);
    if (offset >= entries.length) return;
    const pending = { clock: host.ownerDocument.defaultView, entries, draw, offset, current, frame: 0 };
    if (!pending.clock?.requestAnimationFrame) {
      appendChunk(host, entries, draw, offset, entries.length, false);
      return;
    }
    work.set(host, pending);
    queueChunk(host, pending);
  }
  function deferCardLayout(card2) {
    card2.style.contentVisibility = "auto";
    card2.style.containIntrinsicSize = "auto 80px";
  }

  // src/services/staging-grower-notes.js
  var columns = "id,warehouse_id,itemcode,blockalpha,blocknumber,locationcode,lotcode,variety,note_for_grower,eval_spec,eval_photo_urls,created_by,created_at";
  var growerNotePageSize = 20;
  function confirmed(result) {
    if (result.error) throw new Error(result.error.message || "Grower Eval Notes are unavailable.");
    return result.data;
  }
  function growerNoteCommands({ client, farm }, check) {
    const table = () => client.from("eval_grower_notes");
    async function notes(offset) {
      check();
      const rows = confirmed(await table().select(columns).eq("warehouse_id", farm).order("created_at", { ascending: false }).order("id").range(offset, offset + growerNotePageSize - 1));
      check();
      if (rows.some((row) => row.warehouse_id !== farm)) throw new Error("Eval Notes returned a different farm.");
      return rows;
    }
    async function saveNote(row, note, spec) {
      check();
      const { id, itemcode, blockalpha, blocknumber, locationcode, lotcode, variety } = row;
      const fields3 = { note_for_grower: note, eval_spec: spec };
      const identity = { warehouse_id: farm, itemcode, blockalpha, blocknumber, locationcode, lotcode };
      const query = id ? table().update(fields3).eq("warehouse_id", farm).eq("id", id) : table().insert({ ...identity, variety, ...fields3 });
      const receipt = confirmed(await query.select(columns).single());
      check();
      if (!receipt?.id || id && receipt.id !== id || Object.entries({ ...identity, ...fields3 }).some(([key2, value]) => receipt[key2] !== value)) {
        throw new Error("Eval Note save could not be confirmed.");
      }
      return receipt;
    }
    return { notes, saveNote };
  }

  // src/services/staging-grower-service.js
  var receiptKey = /* @__PURE__ */ Symbol.for("gnc.growerInspectionReceipts");
  var receiptLifetime = 3e4;
  function scopeRecords(client, scope2) {
    const clients = globalThis[receiptKey] ??= /* @__PURE__ */ new WeakMap();
    if (!clients.has(client)) clients.set(client, /* @__PURE__ */ new Map());
    const scopes = clients.get(client);
    if (!scopes.has(scope2)) scopes.set(scope2, /* @__PURE__ */ new Map());
    const records = scopes.get(scope2);
    for (const [id, entry] of records) {
      if (entry.until <= Date.now()) records.delete(id);
    }
    return records;
  }
  function inspectionReceipts(client, username, farm, check) {
    const auth = () => typeof getSupabaseReadIdentityScope === "function" ? getSupabaseReadIdentityScope() : "";
    const records = () => scopeRecords(client, JSON.stringify([username, farm, auth()]));
    function publish(row) {
      check();
      const cache = records();
      cache.delete(row.id);
      cache.set(row.id, { row, until: Date.now() + receiptLifetime });
      if (cache.size > 32) cache.delete(cache.keys().next().value);
      globalThis.dispatchEvent?.(new CustomEvent("gnc:grower-inspection-confirmed", { detail: { username, farm } }));
    }
    function attach(id, path) {
      check();
      const entry = records().get(id);
      if (!entry) return;
      const row = entry.row;
      publish({ ...row, photos: [.../* @__PURE__ */ new Set([...row.photos || [], path])] });
    }
    function merge(rows, accept) {
      check();
      const merged = new Map(rows.map((row) => [row.id, row]));
      for (const { row } of records().values()) {
        if (!accept(row)) continue;
        const live = merged.get(row.id);
        const serverTime = Date.parse(live?.updated_at), receiptTime = Date.parse(row.updated_at);
        const liveIsCurrent = serverTime > receiptTime || serverTime === receiptTime && (row.photos || []).every((path) => live.photos?.includes(path));
        if (!liveIsCurrent) merged.set(row.id, row);
      }
      return [...merged.values()];
    }
    return { publish, attach, merge };
  }
  var fields = "id,warehouse_id,blockalpha,blocknumber,block_label,itemcode,variety,sale_year,container_size,average_spec,aggregated_on_hand,aggregated_available,category,grower_notes,photos,ml_scan_result,inspected_at,expires_at,updated_at";
  function data(result) {
    if (result.error) throw new Error(result.error.message || "Grower service unavailable");
    return result.data;
  }
  var permissionReads = /* @__PURE__ */ new WeakMap();
  async function requestPermissions(context) {
    const { client, farm, active, pendingInventory } = context;
    await pendingInventory?.();
    if (!active()) throw new Error("The Grower session has changed.");
    const receipt = data(await client.rpc("staging_production_permissions_v1", { p_farm: farm }));
    if (!active()) throw new Error("The Grower session has changed.");
    if (receipt?.farm_code !== farm || receipt.pest?.farm_code !== farm || !receipt.grower) {
      throw new Error("Production permissions did not confirm this farm.");
    }
    return receipt;
  }
  function readStagingProductionPermissions(context) {
    const { client, farm, owner } = context;
    const key2 = JSON.stringify([owner, farm]);
    const prior = permissionReads.get(client);
    if (prior?.key === key2 && prior.until > Date.now()) return prior.pending;
    const entry = { key: key2, until: Infinity };
    entry.pending = requestPermissions(context).finally(() => {
      entry.until = Date.now() + 3e4;
    });
    permissionReads.set(client, entry);
    return entry.pending;
  }
  async function readInspections({ client, farm }, check, receipts, history2) {
    const rows = [];
    const at = (/* @__PURE__ */ new Date()).toISOString();
    const size = 200;
    let after;
    for (; ; ) {
      check();
      let query = client.from("grower_inspections").select(fields).eq("warehouse_id", farm).lte("inspected_at", at);
      if (!history2) query = query.gt("expires_at", at);
      if (after) query = query.gt("id", after);
      const page = data(await query.order("id").limit(size));
      rows.push(...page);
      if (page.length < size) return receipts.merge(rows, (row) => history2 || Date.parse(row.expires_at) > Date.parse(at));
      after = page.at(-1).id;
    }
  }
  function inspectionCommands({ client, farm, send }, check, receipts) {
    async function save(id, item, category, grower_notes, average_spec) {
      check();
      const { blockalpha, blocknumber, itemcode, variety, sale_year, container_size, aggregated_on_hand, aggregated_available } = item;
      const receipt = await send({
        action: "grower_save_inspection",
        id: id || null,
        warehouse_id: farm,
        blockalpha,
        blocknumber,
        itemcode,
        variety,
        sale_year,
        container_size,
        aggregated_on_hand,
        aggregated_available,
        category,
        grower_notes,
        average_spec
      });
      if (!receipt?.id || id && receipt.id !== id || receipt.warehouse_id !== farm || ["blockalpha", "blocknumber", "itemcode"].some((key2) => receipt[key2] !== item[key2])) {
        throw new Error("Inspection receipt did not match.");
      }
      receipts.publish(receipt);
      return receipt;
    }
    async function upload(id, file) {
      check();
      const result = data(await client.functions.invoke("app-api/grower_scan_photo", { body: file, headers: {
        "content-type": file.type,
        "x-grower-inspection-id": id
      } }));
      if (result?.id !== id || !result.path?.startsWith("grower-inspections/" + id + "/")) {
        throw new Error("Photo attachment was not confirmed.");
      }
      receipts.attach(id, result.path);
      return result;
    }
    async function photos(row) {
      check();
      const expiresIn = Math.min(300, Math.floor((Date.parse(row.expires_at) - Date.now()) / 1e3));
      const paths = row.photos.filter((path) => typeof path === "string" && path.startsWith("grower-inspections/" + row.id + "/"));
      if (!paths.length || expiresIn < 1) return [];
      const result = await send({ action: "grower_sign_photos", paths, expiresIn });
      check();
      return result;
    }
    return { save, upload, photos };
  }
  function growerService(context) {
    const { client, username, farm, active } = context;
    function check() {
      if (!active()) throw new Error("The Grower session has changed.");
    }
    const receipts = inspectionReceipts(client, username, farm, check);
    async function totals(block) {
      check();
      const rows = data(await client.rpc("get_grower_block_item_totals_v1", {
        p_blockalpha: block.alpha,
        p_blocknumber: block.number,
        p_warehouse_id: farm
      }));
      check();
      if (!Array.isArray(rows) || rows.some((row) => row.blockalpha !== block.alpha || row.blocknumber !== block.number)) {
        throw new Error("Crop totals did not confirm this block.");
      }
      return rows;
    }
    return {
      totals,
      inspections: (history2) => readInspections(context, check, receipts, history2),
      ...inspectionCommands(context, check, receipts),
      ...growerNoteCommands(context, check)
    };
  }

  // src/views/grower/grower-reports.js
  function el(tag2, text3, attrs = {}) {
    const node = document.createElement(tag2);
    if (text3 !== void 0 && text3 !== null) node.textContent = text3;
    for (const [key2, value] of Object.entries(attrs)) node.setAttribute(key2, value);
    return node;
  }
  function button(text3, action) {
    const node = el("button", text3, { type: "button" });
    node.onclick = action;
    return node;
  }
  function field(label, control) {
    const wrapper = el("label");
    control.setAttribute("aria-label", label);
    wrapper.append(el("span", label), control);
    return wrapper;
  }
  function metrics(item) {
    const list2 = el("dl", null, { class: "metrics" });
    for (const [key2, label] of Object.entries({
      aggregated_on_hand: "Total On Hand",
      aggregated_available: "Total Available",
      aggregated_open_stock: "Open Stock",
      lot_count: "Lot count"
    })) {
      const pair = el("div");
      const value = item?.[key2];
      pair.append(el("dt", label), el("dd", value == null ? "\u2014" : Number(value).toLocaleString()));
      list2.append(pair);
    }
    return list2;
  }
  function dateLabel(date) {
    return new Date(date).toLocaleDateString(void 0, { year: "numeric", month: "short", day: "numeric" });
  }
  var categories = ["Nutrients", "Grower", "Crew", "Pests", "Needs Graded", "Shearing", "Shotgun"];
  function writer(access) {
    return access?.view_grower_tab === "Y" && access?.edit_grower_inspections === "Y";
  }
  function blockOf(row) {
    const alpha = String(row.blockalpha ?? row.BLOCKALPHA ?? "").trim();
    const number2 = String(row.blocknumber ?? row.BLOCKNUMBER ?? "").trim();
    return alpha && number2 ? { alpha, number: number2, label: number2 + alpha } : null;
  }
  function filterRows(rows, filters2, now = Date.now()) {
    return rows.filter((row) => (filters2.history || Date.parse(row.expires_at) > now) && (!filters2.category || row.category === filters2.category) && (!filters2.year || row.sale_year === filters2.year) && (!filters2.size || row.container_size === filters2.size) && (!filters2.matches || filters2.matches(row, { alpha: row.blockalpha, number: row.blocknumber, label: row.block_label }))).sort((a, b) => Date.parse(b.inspected_at) - Date.parse(a.inspected_at) || a.id.localeCompare(b.id));
  }
  function scanText(row, path) {
    const scan = row.ml_scan_result?.[path];
    if (!scan) return "Scan pending or unavailable";
    if (!Array.isArray(scan.flags)) return "Scan unavailable";
    return scan.flags.length ? scan.flags.map((flag) => String(flag).replaceAll("_", " ")).join(", ") : "No visible signs flagged";
  }
  async function addPhotos(section, row, service, active) {
    const expires = Date.parse(row.expires_at);
    if (!row.photos?.length || expires <= Date.now()) return;
    section.append(el("h4", "Private Grower Photos"), el("h4", "AI Pest & Disease Scanner"));
    const figures = /* @__PURE__ */ new Map();
    for (const path of row.photos) {
      const figure = el("figure");
      figure.append(el("figcaption", scanText(row, path), { class: "badge" }));
      figures.set(path, figure);
      section.append(figure);
    }
    try {
      const signed = await service.photos(row);
      if (!active() || expires <= Date.now()) return;
      for (const record2 of signed) {
        if (!record2.signedUrl || record2.error) continue;
        figures.get(record2.path)?.prepend(el("img", null, { src: record2.signedUrl, alt: "Private grower photo", loading: "lazy", referrerpolicy: "no-referrer" }));
      }
    } catch {
      section.append(el("p", "Private thumbnails could not be loaded."));
    }
  }
  function inspectionCard(row, liveTotals, service, active, edit, { showNotes = true } = {}) {
    const card2 = el("article", null, { "data-inspection": row.id });
    const days = Math.ceil((Date.parse(row.expires_at) - Date.now()) / 864e5);
    card2.append(
      el("small", "Block " + row.block_label + " \xB7 " + dateLabel(row.inspected_at)),
      el("h3", row.variety),
      el("p", row.itemcode + " \xB7 SY " + (row.sale_year || "\u2014") + " \xB7 " + (row.container_size || "\u2014")),
      el("h4", "Average Spec"),
      el("p", row.average_spec || "\u2014"),
      el("h4", "Issue Category"),
      el("span", row.category, { class: "badge" }),
      el("span", days > 0 ? "Expires in " + days + " days" : "Expired", { class: "badge" })
    );
    if (showNotes) card2.append(el("h4", "Grower Notes"), el("p", row.grower_notes || "\u2014"));
    const summary = el("div", "Loading live totals\u2026");
    card2.append(summary);
    liveTotals(blockOf(row)).then((items) => {
      if (!active()) return;
      const item = items.find((i) => i.itemcode === row.itemcode);
      summary.replaceChildren(metrics(item));
      if (!item) summary.append(el("small", "No current inventory for this block and item."));
    }).catch(() => {
      summary.textContent = "Live totals could not be loaded.";
    });
    void addPhotos(card2, row, service, active);
    if (edit) card2.append(button("Edit", () => edit(row)));
    return card2;
  }
  var mimeTypes = ["image/jpeg", "image/png", "image/webp"];
  function growerCameraPicker(choose, { label = "TAKE GROWER PHOTO", accept = "image/*", capture = true } = {}) {
    const input2 = el("input", null, { type: "file", accept, hidden: "" });
    if (capture) input2.setAttribute("capture", "environment");
    input2.id = "grower-photo-" + crypto.randomUUID();
    input2.onchange = () => {
      choose([...input2.files]);
      input2.value = "";
    };
    const action = el("label", null, { class: "task-detail-camera-card", for: input2.id, tabindex: "0", "aria-label": capture && label === "TAKE GROWER PHOTO" ? "Take Grower Photo" : label });
    function activate(event) {
      event.preventDefault();
      input2.click();
    }
    action.onclick = activate;
    action.onkeydown = (event) => {
      if (["Enter", " "].includes(event.key)) activate(event);
    };
    action.append(el("i", null, { class: "ph-fill ph-camera", "aria-hidden": "true" }), el("span", label));
    return [action, input2];
  }
  function preview(entry, remove) {
    const tile2 = el("li", null, { class: "saved-photo-tile relative shrink-0" });
    const close = button("\xD7", remove);
    close.setAttribute("aria-label", "Remove " + entry.file.name);
    tile2.append(el("img", null, { src: entry.url, alt: entry.file.name, class: "w-20 h-20 object-cover rounded-lg border border-gray-300 shadow-sm" }), close);
    return tile2;
  }
  function inspectionPhotos(existing, { label } = {}) {
    const group = el("div", null, { class: "grower-inspection-photos" });
    const strip = el("ul", null, { class: "grower-photo-strip flex gap-2 overflow-x-auto pb-2", "data-photo-slots": "", "aria-label": "Photo previews", hidden: "" });
    const actions = el("div", null, { class: "grower-photo-actions task-detail-camera-quick--request" });
    const status = el("p", null, { role: "status" });
    const pending = /* @__PURE__ */ new Map();
    function remove(tile2) {
      URL.revokeObjectURL(pending.get(tile2).url);
      pending.delete(tile2);
      const next = tile2.nextElementSibling || tile2.previousElementSibling;
      tile2.remove();
      strip.hidden = pending.size === 0;
      (next?.querySelector("button") || actions.firstElementChild).focus();
    }
    function choose(files) {
      const invalid = files.some((file) => !mimeTypes.includes(file.type) || file.size > 5 * 1024 * 1024 || !file.size);
      const full = files.length + pending.size + existing > 24;
      status.textContent = invalid ? "Choose a JPEG, PNG or WebP photo up to 5 MB." : full ? "Choose up to 24 photos per inspection." : "";
      if (status.textContent) return;
      for (const file of files) {
        const entry = { file, url: URL.createObjectURL(file) };
        const tile2 = preview(entry, () => remove(tile2));
        pending.set(tile2, entry);
        strip.append(tile2);
      }
      strip.hidden = pending.size === 0;
    }
    function dispose() {
      for (const entry of pending.values()) URL.revokeObjectURL(entry.url);
      pending.clear();
    }
    actions.append(...growerCameraPicker(choose, { label }));
    group.append(actions, strip, status);
    return { group, files: () => [...pending.values()].map((entry) => entry.file), dispose };
  }

  // src/views/drive/drive-grower-badges.js
  var tag = "bloomscapes-drive-grower-badge";
  var cropKey = (row) => JSON.stringify([row.blockalpha, row.blocknumber, row.itemcode]);
  var mounted = /* @__PURE__ */ new Set();
  var session;
  function scopedContext() {
    const context = stagingProductionContext();
    return context?.active() && canAccessView("drive") && !isBloomscapesDriveTour() ? context : null;
  }
  function driveStore() {
    const context = scopedContext();
    if (!context) {
      session = null;
      return null;
    }
    const { owner, farm } = context;
    if (session?.owner === owner && session.farm === farm && session.active()) return session;
    const service = growerService(context);
    session = { ...context, service };
    return session;
  }
  async function loadBadgeIndex(store) {
    const { grower } = await readStagingProductionPermissions(store);
    const index = /* @__PURE__ */ new Map();
    if (!store.active() || grower.view_grower_in_drive !== "Y") return index;
    for (const row of await store.service.inspections(false)) {
      const key2 = cropKey(row);
      if (!index.has(key2)) index.set(key2, []);
      index.get(key2).push(row);
    }
    return index;
  }
  function badgeIndex(store) {
    if (store.badges && store.badges.until > Date.now()) return store.badges.pending;
    const cache = { until: Infinity };
    cache.pending = loadBadgeIndex(store).finally(() => {
      cache.until = Date.now() + 3e4;
    });
    store.badges = cache;
    return cache.pending;
  }
  function paintBadge(node, rows, active) {
    const current = rows.filter((row) => Date.parse(row.expires_at) > Date.now());
    const categories3 = [...new Set(current.map((row) => row.category))];
    node.replaceChildren();
    if (!categories3.length) return;
    const label = document.createElement("span");
    label.className = "app-drive-card-source-chip";
    label.textContent = "Grower: " + categories3.join(", ");
    node.append(label);
    const deadline = Math.min(...current.map((row) => Date.parse(row.expires_at)));
    node.expiry = setTimeout(() => {
      if (active()) paintBadge(node, current, active);
    }, Math.min(2147483647, Math.max(1, deadline - Date.now())));
  }
  async function refreshBadge(node) {
    clearTimeout(node.expiry);
    const revision = ++node.revision;
    const store = driveStore();
    const active = () => node.isConnected && revision === node.revision && store?.active() && store.farm === node.dataset.farm && node.closest("#drive-content");
    if (!active()) {
      node.replaceChildren();
      return;
    }
    try {
      const index = await badgeIndex(store);
      if (active()) paintBadge(node, index.get(decodeURIComponent(node.dataset.crop)) || [], active);
    } catch {
      if (active()) node.replaceChildren();
    }
  }
  function growerBadgeMarkup(row) {
    const farm = getBloomscapesFarm();
    const block = blockOf(row);
    const itemcode = String(row.itemcode ?? row.ITEMCODE ?? "").trim();
    if (!block || !itemcode || bloomscapesRowFarm(row, farm) !== farm) return "";
    const key2 = encodeURIComponent(cropKey({ blockalpha: block.alpha, blocknumber: block.number, itemcode }));
    return "<" + tag + ' data-farm="' + encodeURIComponent(farm) + '" data-crop="' + key2 + '"></' + tag + ">";
  }
  function refreshMountedBadges() {
    for (const node of mounted) void refreshBadge(node);
  }
  if (globalThis.customElements && !customElements.get(tag)) {
    customElements.define(tag, class extends HTMLElement {
      revision = 0;
      connectedCallback() {
        mounted.add(this);
        void refreshBadge(this);
      }
      disconnectedCallback() {
        this.revision++;
        mounted.delete(this);
        clearTimeout(this.expiry);
        this.replaceChildren();
      }
    });
    globalThis.addEventListener("bloomscapes-farm-ready", refreshMountedBadges);
    globalThis.addEventListener("gnc:grower-inspection-confirmed", (event) => {
      if (session?.farm !== event.detail.farm || session.username !== event.detail.username) return;
      session.badges = null;
      refreshMountedBadges();
    });
  }

  // src/engine/prod-schedule-formulas.js
  var DISCRIMINATORS = [
    "warehouseid",
    "itemcode",
    "locationcode",
    "lotcode",
    "source",
    "effective_plant_date",
    "house_zone",
    "source_cont_or_cell",
    "desigcust",
    "desigitem",
    "sched_line_id"
  ];
  function scheduleDiscriminatorKey(row) {
    return "[" + DISCRIMINATORS.map((field2) => JSON.stringify(row[field2] ?? null)).join(", ") + "]";
  }
  function isScheduleNumber(value) {
    return Number.isFinite(value) && value >= 0;
  }
  function roundScheduleDecimal(value) {
    const cents = value * 100;
    return Math.round(cents + cents * Number.EPSILON) / 100;
  }
  function mediaVolume(row, container2, units) {
    const ccy = row.source === "SH" || row.plant_method === "SH" ? container2?.shift_ccy_by_donor?.[row.donor_contsize + "/S"] : container2?.direct_ccy;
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
      also4_lbs: scaledQuantity(media, rates?.also4_lbs_per_yd, roundScheduleDecimal)
    };
  }
  function calculateScheduleFormulas(row, inputs = {}) {
    const units = row.sched_planned_qty;
    const propagationUnits = inputs.propagation_units ?? units;
    const media = isScheduleNumber(units) ? mediaVolume(row, inputs.container, units) : null;
    const cull = isScheduleNumber(inputs.cull_factor_pct) ? 1 + inputs.cull_factor_pct / 100 : null;
    const cuttings = scaledQuantity(propagationUnits, inputs.cuttings_per_liner, (value) => value * 1.1);
    const weight = inputs.window_shares?.[inputs.ddc_window_index];
    const beds = isScheduleNumber(units) && isScheduleNumber(row.cpb) && row.cpb > 0 ? roundScheduleDecimal(units / row.cpb) : null;
    return {
      row_discriminator_key: scheduleDiscriminatorKey(row),
      media_yds: media,
      fert_lbs: scaledQuantity(media, inputs.fert_rate_lbs_yd ?? row.fert_lbs_per_yd, roundScheduleDecimal),
      nc_amendments: row.warehouseid === 40 ? ncAmendments(media, inputs.nc_amendment_rates) : null,
      x_liners_required: scaledQuantity(propagationUnits, 1.05),
      x_cut_required: cuttings === null ? null : Math.round(cuttings),
      gross_y_reserve_qty: scaledQuantity(units, cull),
      beds_required: beds,
      suggested_qty: scaledQuantity(inputs.ddc_total_qty ?? row.demand_qty, weight)
    };
  }

  // src/engine/prod-schedule-planting-type-resolver.js
  var text = (value) => String(value ?? "").trim().toUpperCase();
  var marked = (value) => /^(?:X|Y|YES|TRUE|1)$/.test(text(value));
  var container = (value) => /^(?:#\s*\d+[A-Z]*|\d+DP|\d+\s*(?:IN\.?|"))(?:\/S)?$/.test(text(value));
  var heavyTarget = (value) => /^#(?:7|10|15|25|45)(?:$|\s)/.test(text(value));
  function classifyPlantingType(source, targetSize) {
    const label = text(source);
    if (/\bDRILL SHIFT\b/.test(label)) return "S";
    if (/\bSHOVEL SHIFT\b/.test(label)) return "SS";
    const shift = /(?:\/S\b|\b(?:SH|SHIFT|SHIFTER|(?:NC|OK|TX|PUR)SHIFT)\b|^S$|^\.?Y$)/.test(label);
    const direct = /\b(?:LD|LINERS?|PLUGS?|CUTTINGS?|(?:NC|OK|TX)?PROP|PURLINER|TRAYED|TRYD)\b/.test(label) || label === "L";
    const bare = /\b(?:BR|BRS|BRL|BARE[- ]?ROOT|WHIPS?)\b/.test(label);
    if (Number(shift) + Number(direct) + Number(bare) > 1) return null;
    if (shift) return heavyTarget(targetSize) && /(?:#(?:3|5|7|10)|3DP)\s*\/S\b/.test(label) ? "SS" : "S";
    if (bare) return "BR";
    if (direct) return "LD";
    return /^(?:>|CO|C\/O|CARRY[ -]?OVER|PUSH[ -]?BACK)$/.test(label) ? "CO" : null;
  }
  function exactKey(farm, item) {
    const normalizedFarm = /^\d+/.exec(String(farm ?? ""))?.[0];
    const normalizedItem = text(item);
    return normalizedFarm && normalizedItem ? normalizedFarm + ":" + normalizedItem : null;
  }
  function workbookType(row, meta) {
    const target = row.contsize || meta.size;
    const source = text(meta.source || row.source);
    const group = text(meta.csv_plant_group);
    if (/\b(?:DRILL|SHOVEL) SHIFT\b/.test(group)) return classifyPlantingType(group, target);
    if (/\bBR\b/.test(group) || /\.991(?:\.|$)/.test(row.itemcode)) return "BR";
    if (/\bLD\b/.test(group)) return "LD";
    const donorSize = container(meta.source_size) ? meta.source_size : meta.shift_from_contsize;
    if (/^(?:NC|OK|TX|PUR)SHIFT$/.test(source) && container(donorSize)) {
      return classifyPlantingType(text(donorSize).replace(/\/S$/, "") + "/S", target);
    }
    if (container(source)) return classifyPlantingType(source.replace(/\/S$/, "") + "/S", target);
    const primary = classifyPlantingType(source, target);
    if (primary && primary !== "CO") return primary;
    if (/\b(?:LD|LINER|BR)\b.*(?:\/S\b|\bSH\b)/.test(source)) return "CONFLICT";
    const extra = classifyPlantingType(meta.source_size, target);
    if (extra === "BR") return extra;
    const area = text(meta.area_management_group);
    const direct = extra === "LD" || marked(meta.in_prop_schedule) || marked(meta.in_color_schedule) || (Number(row.warehouseid) !== 20 || !meta.shift) && Number(meta.cuttings) * Number(meta.liners_per) > 0 || /\b(?:L|LD|LINER)\b/.test(area);
    const donor = [source, meta.source_size, meta.shift].find(container);
    const shift = donor || marked(meta.shift) || text(meta.shift) === "SHIFT" || /\bSHIFT\b/.test(group + " " + area) || /\bS\b/.test(area) && container(meta.shift_from_contsize);
    if (shift && direct) return "CONFLICT";
    if (shift) return classifyPlantingType(text(donor || meta.shift_from_contsize).replace(/\/S$/, "") + "/S", target);
    return direct ? "LD" : primary;
  }
  function resolvePlantingType(row, index) {
    const meta = row.source_metadata ?? row.workbook_source?.values ?? {};
    if (["LD", "S", "SS", "BR", "CO"].includes(meta.planting_type)) {
      return { type: meta.planting_type, evidence: meta.planting_type_updated_by ? "MANUAL" : meta.planting_type_evidence || "SCHEDULE" };
    }
    const type = workbookType(row, meta);
    if (type === "CONFLICT") return { type: null, evidence: "CONFLICTING_WORKBOOK" };
    if (type) return { type, evidence: "WORKBOOK" };
    const mined = index?.get(exactKey(row.warehouseid, row.itemcode));
    if (mined?.size === 1) return { type: [...mined][0], evidence: "DRIVEAROUND" };
    return { type: null, evidence: mined?.size > 1 ? "CONFLICTING_DRIVEAROUND" : "UNVERIFIED" };
  }

  // src/engine/prod-schedule-planting-ops-engine.js
  var EPSILON = 1e-8;
  var PLANTING_STAGES = Object.freeze(["CLEAR_BLOCK", "CONSOLIDATE", "DETAIL_BLOCK", "CAN_FILL", "PLANT"]);
  var plantingTypes = ["LD", "S", "SS", "BR"];
  var text2 = (value) => String(value ?? "").trim().toUpperCase();
  var key = (...parts) => JSON.stringify(parts.map(text2));
  function measured(value) {
    if (typeof value !== "string" && typeof value !== "number" || text2(value) === "") return null;
    const number2 = Number(value);
    return isScheduleNumber(number2) ? number2 : null;
  }
  function normalizeBlock(value) {
    const match = /^([A-Z]+)\.?0*(\d+)([A-Z]?)$/.exec(text2(value));
    return match ? match[1] + match[2] + match[3] : null;
  }
  function normalizeExposure(value) {
    const exposure = text2(value);
    if (/^(?:OPEN|FULL SUN|SUN|OPEN SUN)$/.test(exposure)) return "OPEN";
    if (/^73\s*%\s*SHADE$/.test(exposure)) return "SHADE_73";
    if (/^(?:SHADE|SHADE HOUSE)$/.test(exposure)) return "SHADE";
    if (/^(?:OWS|POLY|OWS\s*\/\s*POLY|OVERWINTERING)$/.test(exposure)) return "OWS";
    return null;
  }
  var normalizeWaterBand = (value) => /^(?:VH|H|MH|M|ML|L|VL)$/.test(text2(value)) ? text2(value) : null;
  function hydroCompatible(plant, site) {
    const band = normalizeWaterBand(plant.cropWaterUse ?? plant.waterUse ?? plant.siteWaterUse);
    const useMl = measured(plant.cropWaterMlPerDay ?? plant.waterMlPerDay ?? plant.siteWaterMlPerDay);
    const restriction = text2(plant.cropExposure ?? plant.exposure);
    const exposure = normalizeExposure(/^(?:|SUN[_/ ](?:OR )?SHADE)$/.test(restriction) ? plant.siteExposure : restriction);
    const waterType = text2(plant.cropWaterType ?? plant.waterType ?? plant.siteWaterType);
    const measures = band ? band === normalizeWaterBand(site.siteWaterUse ?? site.waterUse) : useMl > 0 && measured(site.siteWaterMlPerDay ?? site.waterMlPerDay) === useMl;
    return measures && Boolean(exposure && exposure === normalizeExposure(site.siteExposure ?? site.exposure)) && (!waterType || waterType === text2(site.siteWaterType ?? site.waterType));
  }
  function requiredBeds(row) {
    const quantity2 = measured(row.quantity);
    const cpb = measured(row.cpb);
    return quantity2 > 0 && cpb > 0 ? quantity2 / cpb : null;
  }
  function eligibleBlock(row, block) {
    const type = row.plantingType ?? classifyPlantingType(row.source, row.contsize);
    const sameType = plantingTypes.includes(type) && block.sourceCounts?.[type] > 0 && plantingTypes.every((other) => other === type || Number(block.sourceCounts[other] ?? 0) === 0);
    return normalizeBlock(block.block) && sameType && !block.reserved && hydroCompatible(row, block) && key(row.farmCode) === key(block.farmCode);
  }
  var includesKey = (values, value) => Array.isArray(values) && text2(value) && values.some((entry) => text2(entry) === text2(value));
  function affinity(row, block) {
    return [
      normalizeBlock(row.historicalBlockFallback) === normalizeBlock(block.block) ? Number(row.historicalBlockYear) === 2026 ? 2 : 1 : 0,
      Number(includesKey(block.varieties, row.varietyCode)),
      Number(includesKey(block.plantGroups, row.plantGroupCode)),
      Number(includesKey(block.containerSizes, row.contsize))
    ];
  }
  function compareBlocks(a, b) {
    return b.affinity[0] - a.affinity[0] || b.affinity[1] - a.affinity[1] || b.affinity[2] - a.affinity[2] || b.affinity[3] - a.affinity[3] || b.bedsAvailable - a.bedsAvailable || a.block.block.localeCompare(b.block.block);
  }
  function recommendPlantingBlocks(row, blocks, inventory) {
    const beds = requiredBeds(row);
    if (beds === null || !["", "-", "0", "UNASSIGNED"].includes(text2(row.block))) return [];
    return blocks.filter((block) => eligibleBlock(row, block)).map((block) => {
      const clearance = planBlockClearance(block, blocks, inventory);
      const bedsAvailable = clearance.ok ? clearance.bedsAvailable : measured(block.openBeds);
      return { block, beds, bedsAvailable, clearance, affinity: affinity(row, block) };
    }).filter((result) => result.bedsAvailable !== null && result.bedsAvailable + EPSILON >= beds).sort(compareBlocks);
  }
  var activeCrop = (row) => Boolean(text2(row.itemcode) && text2(row.locationcode) && text2(row.saleYear) && measured(row.ptronhand) > 0);
  function groupSourceLots(rows) {
    const groups = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const id = key(row.itemcode, row.locationcode, row.saleYear);
      const group = groups.get(id) ?? { ...row, units: 0, beds: 0, requirements: [] };
      group.units += Number(row.ptronhand);
      group.beds += Number(row.ptronhand) / Number(row.cpb);
      group.requirements.push(row);
      groups.set(id, group);
    }
    return [...groups.values()].sort((a, b) => b.units - a.units || a.locationcode.localeCompare(b.locationcode));
  }
  function destinationFor(group, matching, capacity) {
    const best = matching.filter((row) => text2(row.locationcode) !== text2(group.locationcode) && group.requirements.every((requirement) => hydroCompatible(requirement, row)) && measured(row.cpb) > 0 && capacity.has(normalizeBlock(row.block)) && capacity.get(normalizeBlock(row.block)) + EPSILON >= group.units / Number(row.cpb));
    return best.sort((a, b) => Number(b.cpb) - Number(a.cpb) || a.locationcode.localeCompare(b.locationcode))[0];
  }
  function destinationInventory(inventory, block, capacity) {
    const index = /* @__PURE__ */ new Map();
    for (const row of inventory) {
      if (key(row.farmCode) !== key(block.farmCode) || !activeCrop(row) || row.reserved || !capacity.has(normalizeBlock(row.block))) continue;
      const id = key(row.itemcode, row.saleYear);
      const group = index.get(id) ?? [];
      group.push(row);
      index.set(id, group);
    }
    return index;
  }
  function exactSourceRows(block, inventory) {
    const expected = measured(block.ptronhand);
    if (expected === null) return null;
    const rows = inventory.filter((row) => key(row.farmCode) === key(block.farmCode) && normalizeBlock(row.block) === normalizeBlock(block.block));
    if (rows.some((row) => measured(row.ptronhand) === null)) return null;
    const active = rows.filter((row) => measured(row.ptronhand) > 0);
    if (active.some((row) => !activeCrop(row) || !(measured(row.cpb) > 0))) return null;
    const quantity2 = active.reduce((total, row) => total + Number(row.ptronhand), 0);
    return Math.abs(quantity2 - expected) <= EPSILON ? active : null;
  }
  function planBlockClearance(block, blocks, inventory) {
    const target = normalizeBlock(block.block);
    const openBeds = measured(block.openBeds);
    const bedCapacity = measured(block.bedCapacity);
    const source = exactSourceRows(block, inventory);
    if (!target || openBeds === null || bedCapacity === null || !source)
      return { ok: false, reason: "UNVERIFIED_BLOCK_OCCUPANCY" };
    const eligible = blocks.filter((candidate) => key(candidate.farmCode) === key(block.farmCode) && !candidate.reserved && normalizeBlock(candidate.block) && normalizeBlock(candidate.block) !== target && measured(candidate.openBeds) > 0);
    const capacity = new Map(eligible.map((candidate) => [normalizeBlock(candidate.block), Number(candidate.openBeds)]));
    const destinations = destinationInventory(inventory, block, capacity);
    const moves = [];
    const blocked = [];
    for (const group of groupSourceLots(source)) {
      const matching = destinations.get(key(group.itemcode, group.saleYear)) ?? [];
      const destination = destinationFor(group, matching, capacity);
      if (!destination) {
        blocked.push({ itemcode: group.itemcode, saleYear: group.saleYear, location: group.locationcode });
        continue;
      }
      const toBlock = normalizeBlock(destination.block);
      capacity.set(toBlock, capacity.get(toBlock) - group.units / Number(destination.cpb));
      moves.push({
        itemcode: group.itemcode,
        saleYear: group.saleYear,
        units: group.units,
        lots: group.requirements.map((lot) => lot.lotcode ?? null),
        fromLocation: group.locationcode,
        toLocation: destination.locationcode,
        sourceBeds: group.beds
      });
    }
    if (blocked.length)
      return { ok: false, reason: "WHOLE_GROUP_DESTINATION_REQUIRED", location: blocked[0].location, blocked, moves };
    const cleared = moves.reduce((total, move) => total + move.sourceBeds, 0);
    return { ok: true, moves, bedsAvailable: Math.min(bedCapacity, openBeds + cleared) };
  }
  function canFillBatchKey(row) {
    const rate = measured(row.fertilizerRate);
    if (!text2(row.mediaType) || !text2(row.fertilizerType) || rate === null) return null;
    return key(row.mediaType, row.fertilizerType, rate);
  }
  function buildCanFillBatches(rows) {
    const batches = /* @__PURE__ */ new Map();
    const unresolved = [];
    for (const row of rows) {
      const id = canFillBatchKey(row);
      const cans = measured(row.quantity);
      const yards = measured(row.mediaYards);
      const pounds = measured(row.fertilizerTotal);
      if (!id || !(cans > 0) || !text2(row.contsize) || yards === null || pounds === null) {
        unresolved.push(row.id);
        continue;
      }
      const batch = batches.get(id) ?? {
        mediaType: row.mediaType,
        fertilizerType: row.fertilizerType,
        fertilizerRate: Number(row.fertilizerRate),
        cans: 0,
        mediaYards: 0,
        fertilizerTotal: 0,
        containers: /* @__PURE__ */ new Map()
      };
      batch.cans += cans;
      batch.mediaYards += yards;
      batch.fertilizerTotal += pounds;
      const containerKey = key(row.contsize, row.containerColor);
      const container2 = batch.containers.get(containerKey) ?? {
        contsize: row.contsize,
        color: row.containerColor ?? null,
        cans: 0,
        lines: []
      };
      container2.cans += cans;
      container2.lines.push(row.id);
      batch.containers.set(containerKey, container2);
      batches.set(id, batch);
    }
    return { batches: [...batches.values()].map((batch) => ({ ...batch, containers: [...batch.containers.values()] })), unresolved };
  }
  function allocateShifters(lots, demand, available) {
    if (!(demand > 0) || lots.reduce((total, lot) => total + available.get(lot), 0) < demand) return [];
    const sources = [];
    for (const lot of lots) {
      const availableUnits = available.get(lot);
      const units = Math.min(availableUnits, demand);
      if (units <= 0) continue;
      available.set(lot, availableUnits - units);
      sources.push({ ...lot, units });
      demand -= units;
      if (demand === 0) break;
    }
    return sources;
  }
  function plantingInputs(row, inventory, available) {
    const type = row.plantingType ?? classifyPlantingType(row.source, row.contsize);
    if (type === "LD") {
      return {
        id: row.id,
        type,
        liner: row.linerSpec ?? null,
        cutting: row.cuttingSpec ?? null,
        tag: row.tagSpec ?? null,
        stake: row.stakeSpec ?? null,
        ready: Boolean(row.linerSpec || row.cuttingSpec)
      };
    }
    if (type === "BR") return {
      id: row.id,
      type,
      bareRoot: row.bareRootSpec ?? null,
      tag: row.tagSpec ?? null,
      stake: row.stakeSpec ?? null,
      ready: Boolean(row.bareRootSpec)
    };
    const shifters = (type === "S" || type === "SS") && text2(row.shiftFromContsize) && text2(row.shiftFromItemcode) && text2(row.shiftFromSaleYear) ? inventory.filter((lot) => available.has(lot) && !lot.reserved && /(?:^|\.)Y$/i.test(text2(lot.lotcode)) && key(lot.farmCode, lot.itemcode, lot.contsize, lot.saleYear) === key(row.farmCode, row.shiftFromItemcode, row.shiftFromContsize, row.shiftFromSaleYear)) : [];
    const sources = allocateShifters(shifters, Number(row.quantity), available);
    return { id: row.id, type, shifters: sources, ready: sources.length > 0 };
  }
  function buildPlantingExecutionPlan(rows, block, blocks, inventory) {
    const clearance = planBlockClearance(block, blocks, inventory);
    const canFill2 = buildCanFillBatches(rows);
    const available = new Map(inventory.filter(activeCrop).map((lot) => [lot, Number(lot.ptronhand)]));
    const plant = rows.map((row) => plantingInputs(row, inventory, available));
    const beds = rows.map(requiredBeds);
    const totalBeds = beds.every((bed) => bed !== null) ? beds.reduce((total, bed) => total + bed, 0) : null;
    const fits = clearance.ok && totalBeds !== null && totalBeds > 0 && totalBeds <= clearance.bedsAvailable + EPSILON && rows.every((row) => eligibleBlock(row, block));
    const detail = rows.map((row, index) => ({
      id: row.id,
      beds: beds[index],
      bedsPerSection: measured(row.bedsPerSection),
      checks: ["GROUND", "POLY", "IRRIGATION"]
    }));
    return {
      ok: fits && canFill2.unresolved.length === 0 && plant.every((row) => row.ready),
      stages: [
        { stage: "CLEAR_BLOCK", ok: clearance.ok, source: block.block },
        { stage: "CONSOLIDATE", ...clearance },
        { stage: "DETAIL_BLOCK", ok: fits, totalBeds, detail },
        { stage: "CAN_FILL", ...canFill2 },
        { stage: "PLANT", rows: plant }
      ]
    };
  }

  // src/engine/prod-schedule-planting-execution-engine.js
  function plantingProgress(row, additional = 0) {
    const total = Number(row.sched_planned_qty), before = Number(row.planted_qty ?? 0);
    if (![total, before, additional].every(Number.isSafeInteger) || total < 1 || before < 0 || additional < 0 || before + additional > total) throw new RangeError("Quantity exceeds the remaining schedule.");
    const planted = before + additional;
    return { planted, remaining: total - planted, complete: planted === total };
  }
  function eligibleSub(row, candidate) {
    const size = (value) => String(value ?? "").trim().replace(/\s+/g, "").toUpperCase();
    return candidate?.warehouseid === row.warehouseid && !!size(row.contsize) && size(candidate.contsize) === size(row.contsize) && candidate.itemcode !== row.itemcode && Number.isFinite(Number(candidate.unit_list_price)) && Number(row.unit_list_price) > 0 && Number(candidate.unit_list_price) >= Number(row.unit_list_price);
  }
  function driveHeaderPreview(receipt) {
    return Object.entries(receipt.headers).map(([key2, value]) => [key2.toUpperCase(), value ?? "\u2014"]);
  }
  function replaceFarmGroup(rows, farm, group, confirmedRows) {
    const active = new Map(rows?.filter((row) => !row.retired_at && row.sched_planned_qty > 0 && row.planting_group_uid === group).map((row) => [row.sched_line_id, row]));
    const replacement = new Map(confirmedRows.map((row) => [row.sched_line_id, row]));
    const omitted = [...active.values()].filter((row) => !replacement.has(row.sched_line_id));
    const total = confirmedRows.reduce((sum, row) => sum + row.sched_planned_qty, 0);
    if (!group || !rows || !replacement.size || replacement.size !== confirmedRows.length || omitted.length > 1 || omitted.some((row) => !["UNSPLIT", "OPEN_BALANCE"].includes(row.row_split_role)) || confirmedRows.some((row) => row.warehouseid !== farm || row.planting_group_uid !== group || !active.has(row.sched_line_id) || row.row_split_role !== active.get(row.sched_line_id).row_split_role || row.retired_at || !(row.sched_planned_qty > 0) || row.group_planned_qty !== total)) {
      throw new Error("Confirmed rows do not match the cached schedule planting group.");
    }
    return rows.flatMap((row) => active.has(row.sched_line_id) ? replacement.get(row.sched_line_id) ?? [] : row);
  }
  function plantingSourceFields(row, receipt) {
    return {
      target_plant_date: receipt.target_plant_date,
      unit_list_price: receipt.unit_list_price,
      source_metadata: { ...row.source_metadata, date_precision: receipt.date_precision }
    };
  }
  function verifyPlantingResponse(receipt, args) {
    if (receipt?.farm !== args.p_farm || receipt.line !== args.p_line || receipt.row !== args.p_row) throw new Error("Planting response has a different row or account.");
    if (args.p_command === "plant_context") return;
    if (args.p_command === "plant_source") {
      if (args.p_target && receipt.target_plant_date !== args.p_target) throw new Error("Unconfirmed target date.");
      if (args.p_price != null && Number(receipt.unit_list_price) !== args.p_price) throw new Error("Unconfirmed unit price.");
      return;
    }
    if (receipt.commandId !== args.p_client_op_id || receipt.headers?.itemcode !== args.p_item || receipt.headers.ptronhand !== args.p_qty || receipt.headers.locationnotedate !== args.p_date || receipt.preview !== (args.p_command === "plant_preview")) throw new Error("Unconfirmed planting receipt.");
    if (receipt.preview) return;
    if (receipt.driveRow !== "schedule-" + args.p_client_op_id) throw new Error("Missing DriveAround row receipt.");
  }
  function plantingRollup(receipt) {
    return {
      planted_qty: receipt.planted_qty,
      planted_qty_total: receipt.planted_qty,
      remaining_qty: receipt.remaining_qty,
      planting_complete: receipt.planting_complete,
      has_substitute: receipt.has_substitute
    };
  }

  // src/core/interco-po-api.js
  var PAGE_SIZE = 100;
  var REQUEST_OPTIONS = Object.freeze({ cache: "no-store", referrerPolicy: "no-referrer", includeSession: false });
  var UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  var TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
  var CACHE_NAME = "bloomscapes-staging-schedule-pages-v1";
  var STAGING_FILTERS = /* @__PURE__ */ new Set([
    "warehouseid",
    "itemcode",
    "sched_line_id",
    "po_id",
    "shipment_id",
    "row_id",
    "unique_id",
    "provisional",
    "issue_status",
    "station"
  ]);
  var INTERCO_RELATIONS = Object.freeze({
    orders: "gnc_00_core_intercompany_pos",
    orderLines: "gnc_00_core_intercompany_po_lines",
    shipments: "gnc_00_core_intercompany_shipments",
    shipmentLines: "gnc_00_core_intercompany_shipment_lines",
    reconciliation: "v_farm_po_inventory_reconciliation"
  });
  var LEGACY_PO = Object.freeze({
    hl: "gnc_10_ph_hl_po",
    nc: "gnc_10_ph_nc_po",
    tx: "gnc_10_ph_tx_po",
    prePost: "gnc_10_ph_pre_post_po"
  });
  function assertPageOffset(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1e4) {
      throw new RangeError("The staging page offset must be between 0 and 10000.");
    }
  }
  function responsePage(rows, offset, watermarkColumn, source) {
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new Error("Invalid staging page response.");
    return {
      rows,
      source,
      nextOffset: rows.length === PAGE_SIZE ? offset + PAGE_SIZE : null,
      watermark: watermarkColumn ? rows.at(-1)?.[watermarkColumn] ?? null : null
    };
  }
  function assertReadScope(port, scope2, signal) {
    signal?.throwIfAborted();
    if (!scope2 || port.readScope() !== scope2) throw new Error("The active staging access scope changed.");
  }
  function isTransientTransportFailure(error) {
    if (error?.status) return [502, 503, 504].includes(error.status);
    return error?.code === "TRANSPORT_TIMEOUT" || /failed to fetch|fetch failed|network(?:error| error| connection| request)|load failed|timed? out/i.test(error?.message);
  }
  function cacheRequestKey(scope2, query) {
    const key2 = new URL("https://bloomscapes.app/.well-known/staging-schedule-page");
    key2.searchParams.set("scope", scope2);
    key2.searchParams.set("query", JSON.stringify(query));
    return key2.href;
  }
  async function readCachedPage(cacheStorage, key2) {
    try {
      return await (await cacheStorage?.match(key2, { cacheName: CACHE_NAME }))?.json();
    } catch {
      return void 0;
    }
  }
  async function retainSuccessfulPage(cacheStorage, key2, rows) {
    try {
      const cache = await cacheStorage?.open(CACHE_NAME);
      await cache?.put(key2, new Response(JSON.stringify(rows), { headers: { "Content-Type": "application/json" } }));
    } catch {
    }
  }
  async function readThroughCache(port, query, readRows, { signal, offset, watermarkColumn }) {
    const scope2 = port.readScope();
    assertReadScope(port, scope2, signal);
    const cacheStorage = port.cacheStorage ?? globalThis.caches;
    const key2 = cacheRequestKey(scope2, query);
    let page;
    try {
      page = responsePage(await readRows(), offset, watermarkColumn, "network");
    } catch (error) {
      assertReadScope(port, scope2, signal);
      if (!isTransientTransportFailure(error)) throw error;
      const cached = await readCachedPage(cacheStorage, key2);
      assertReadScope(port, scope2, signal);
      if (!Array.isArray(cached)) throw error;
      return responsePage(cached, offset, watermarkColumn, "cache");
    }
    assertReadScope(port, scope2, signal);
    await retainSuccessfulPage(cacheStorage, key2, page.rows);
    assertReadScope(port, scope2, signal);
    return page;
  }
  function stagingPageBody(relation, filters2, offset, after) {
    const body = { action: "staging_schedule_read", relation, offset };
    if (after != null) {
      if (typeof after !== "string" || !TIMESTAMP.test(after) || !Number.isFinite(Date.parse(after))) {
        throw new TypeError("Use a timestamp returned by the staging reader as the cursor.");
      }
      body.after = after;
    }
    for (const [field2, value] of Object.entries(filters2)) {
      if (value === void 0) continue;
      if (!STAGING_FILTERS.has(field2) || !/^[a-z0-9_.:-]{1,180}$/i.test(String(value))) {
        throw new Error("Invalid staging page filter.");
      }
      body[field2] = value;
    }
    return body;
  }
  function readStagingSchedulePage(port, relation, { offset = 0, after, signal, ...filters2 } = {}) {
    assertPageOffset(offset);
    const body = stagingPageBody(relation, filters2, offset, after);
    return readThroughCache(port, body, async () => {
      const reply = await port.postAppFunction(body, { ...REQUEST_OPTIONS, signal });
      if (reply?.ok !== true) throw new Error("Staging app-api did not confirm the read.");
      return reply.data;
    }, { signal, offset, watermarkColumn: "updated_at" });
  }
  function prepareCommandArgs(args, required, optional) {
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new TypeError("Staging command arguments are required.");
    if (required.some((key2) => !Object.hasOwn(args, key2) || args[key2] === void 0) || Object.keys(args).some((key2) => !required.includes(key2) && !optional.includes(key2))) {
      throw new TypeError("Arguments do not match the installed staging RPC signature.");
    }
    if (required.includes("p_client_op_id") && (typeof args.p_client_op_id !== "string" || !UUID.test(args.p_client_op_id))) {
      throw new TypeError("A caller-owned p_client_op_id UUID is required for each logical mutation.");
    }
    return structuredClone(args);
  }
  function bindStagingScheduleRpc(port, command3, required, optional = []) {
    return async (args, { signal } = {}) => {
      const scope2 = port.readScope();
      assertReadScope(port, scope2, signal);
      const body = { action: "staging_schedule_rpc", command: command3, args: prepareCommandArgs(args, required, optional) };
      const send = () => port.postAppFunction(body, { ...REQUEST_OPTIONS, signal });
      let receipt;
      try {
        receipt = await send();
      } catch (error) {
        assertReadScope(port, scope2, signal);
        if (!isTransientTransportFailure(error)) throw error;
        receipt = await send();
      }
      assertReadScope(port, scope2, signal);
      return receipt;
    };
  }

  // src/core/prod-schedule-api.js
  var DIVISIONS = Object.freeze({
    10: "gnc_10_ph_prod_schedule",
    20: "gnc_20_tx_prod_schedule",
    40: "gnc_40_nc_prod_schedule",
    60: "gnc_60_hl_prod_schedule"
  });
  var farmSnapshots = /* @__PURE__ */ new Map();
  var pageSize = 100;
  var farmCodes = Object.fromEntries(Object.entries(DIVISIONS).map(([id, name]) => [id, name.split("_").slice(1, 3).join("-").toUpperCase()]));
  var lastOffset = 1e4;
  var pagesPerBatch = 4;
  var snapshotFreshMs = 3e4;
  function assertScheduleDivision(warehouseId) {
    if (!Number.isInteger(warehouseId) || !Object.hasOwn(DIVISIONS, warehouseId)) {
      throw new RangeError("Use a staging schedule division ID (10, 20, 40 or 60).");
    }
  }
  function readDivisionSchedule(port, warehouseId, { schedLineId, ...options } = {}) {
    assertScheduleDivision(warehouseId);
    return readStagingSchedulePage(port, DIVISIONS[warehouseId], {
      ...options,
      warehouseid: warehouseId,
      sched_line_id: schedLineId
    });
  }
  function requireFarmScope(port, farm, signal) {
    assertScheduleDivision(farm);
    signal?.throwIfAborted();
    const scope2 = port.readScope();
    if (!scope2) throw new Error("The active staging access scope changed.");
    return scope2;
  }
  function retainFarmEntry(key2) {
    let entry = farmSnapshots.get(key2);
    if (entry) farmSnapshots.delete(key2);
    else entry = { snapshot: null, flight: null, freshUntil: 0 };
    farmSnapshots.set(key2, entry);
    if (farmSnapshots.size > 8) farmSnapshots.delete(farmSnapshots.keys().next().value);
    return entry;
  }
  function mergeFarmPage(state, page, farm) {
    if (state.done && page.rows.length) throw new Error("The staging schedule changed during paging.");
    if (state.source && state.source !== page.source) {
      throw Object.assign(new Error("Only part of the staging schedule could be refreshed."), { code: "MIXED_SCHEDULE" });
    }
    state.source = page.source;
    for (const row of page.rows) {
      if (row?.warehouseid !== farm || !row.sched_line_id || state.rows.has(row.sched_line_id)) {
        throw new Error("The staging schedule page has invalid farm or line identities.");
      }
      state.rows.set(row.sched_line_id, row);
    }
    state.done = page.nextOffset == null;
  }
  async function fetchFarmPages(port, farm, signal) {
    const fetchPage = (offset) => readDivisionSchedule(port, farm, { offset, signal });
    const state = { rows: /* @__PURE__ */ new Map(), done: false, source: "" };
    mergeFarmPage(state, await fetchPage(0), farm);
    for (let offset = pageSize; !state.done && offset <= lastOffset; offset += pageSize * pagesPerBatch) {
      const offsets = Array.from({ length: pagesPerBatch }, (_, index) => offset + pageSize * index).filter((value) => value <= lastOffset);
      const pages = await Promise.all(offsets.map(fetchPage));
      for (const page of pages) mergeFarmPage(state, page, farm);
    }
    if (!state.done) throw new Error("The staging schedule exceeds the available paging range.");
    return { rows: [...state.rows.values()], source: state.source };
  }
  function canUseSavedFarm(error) {
    return ["MIXED_SCHEDULE", "TRANSPORT_TIMEOUT"].includes(error?.code) || [502, 503, 504].includes(error?.status) || !error?.status && /failed to fetch|fetch failed|network(?:error| error| connection| request)|load failed|timed? out/i.test(error?.message);
  }
  async function refreshFarmSnapshot(port, farm, scope2, entry, flight, { signal }) {
    const previous = entry.snapshot;
    try {
      const snapshot = await fetchFarmPages(port, farm, signal);
      if (requireFarmScope(port, farm, signal) !== scope2) throw new Error("The active staging access scope changed.");
      if (entry.flight !== flight || entry.snapshot !== previous) return entry.snapshot ?? snapshot;
      if (snapshot.source === "cache" && previous) return { ...previous, source: "cache" };
      entry.snapshot = snapshot;
      entry.freshUntil = snapshot.source === "network" ? Date.now() + snapshotFreshMs : 0;
      return snapshot;
    } catch (error) {
      if (requireFarmScope(port, farm, signal) !== scope2 || entry.flight !== flight) throw error;
      if (canUseSavedFarm(error) && entry.snapshot) return { ...entry.snapshot, source: "cache" };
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
    const scope2 = requireFarmScope(port, farm, signal);
    const entry = retainFarmEntry(JSON.stringify([scope2, farm]));
    if (!refresh && entry.snapshot && Date.now() < entry.freshUntil) return { ...entry.snapshot, source: "cache" };
    if (entry.flight?.port === port && entry.flight.signal === signal && !signal?.aborted) return entry.flight.promise;
    const flight = { port, signal };
    entry.flight = flight;
    flight.promise = refreshFarmSnapshot(port, farm, scope2, entry, flight, { signal });
    return flight.promise;
  }
  function updateFullFarmSchedule(port, farm, group, confirmedRows, visibleRows) {
    const scope2 = requireFarmScope(port, farm);
    const entry = farmSnapshots.get(JSON.stringify([scope2, farm]));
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
  function readReconcileIssues(port, { warehouseId, status = "OPEN", ...options } = {}) {
    if (warehouseId !== void 0) assertScheduleDivision(warehouseId);
    if (!["OPEN", "RESOLVED", "IGNORED"].includes(status)) throw new Error("Unknown schedule issue status.");
    return readStagingSchedulePage(port, "gnc_00_core_schedule_reconcile_issues", {
      ...options,
      warehouseid: warehouseId,
      issue_status: status
    });
  }
  async function executePlanting(call, port, args, options) {
    const scope2 = requireFarmScope(port, args.p_farm, options?.signal);
    const receipt = await call(args, options);
    if (requireFarmScope(port, args.p_farm) !== scope2) throw new Error("Planting account changed.");
    verifyPlantingResponse(receipt, args);
    if (receipt.preview || args.p_command === "plant_context") return receipt;
    const entry = farmSnapshots.get(JSON.stringify([scope2, args.p_farm]));
    const rows = entry?.snapshot?.rows;
    const line = rows?.find((row) => row.schedule_row_id === receipt.row && row.sched_line_id === receipt.line);
    if (line) Object.assign(line, args.p_command === "plant_source" ? plantingSourceFields(line, receipt) : plantingRollup(receipt));
    return receipt;
  }
  function retainConfirmedAssignments(port, args, receipt) {
    const entry = farmSnapshots.get(JSON.stringify([port.readScope(), args.p_farm]));
    if (!entry?.snapshot) return;
    const ids = new Set(receipt.lines);
    entry.snapshot = { ...entry.snapshot, rows: entry.snapshot.rows.map((row) => ids.has(row.sched_line_id) ? { ...row, locationcode: receipt.block } : row) };
  }
  function plantingOperation(call, command3, port) {
    return async (args, options) => {
      assertScheduleDivision(args.p_farm);
      const receipt = await call({ ...args, p_command: command3 }, options);
      if (command3 === "read") {
        const validFarm = Array.isArray(receipt) && receipt.every((row) => row?.farmCode === farmCodes[args.p_farm]);
        if (!validFarm) throw new Error("Planting profiles response contains an invalid farm.");
        return receipt;
      }
      if (receipt?.ok !== true || receipt.commandId !== args.p_client_op_id || receipt.farm !== args.p_farm || receipt.block !== args.p_block || command3 === "stage" && receipt.stage !== args.p_stage || command3 === "assign" && JSON.stringify(receipt.lines) !== JSON.stringify(args.p_lines)) {
        throw new Error("Planting operation receipt does not match the submitted command.");
      }
      if (command3 === "assign") retainConfirmedAssignments(port, args, receipt);
      return receipt;
    };
  }
  function readPlantingInventory(call, farm, filter, options) {
    assertScheduleDivision(farm);
    const selection = filter.items ? { p_items: filter.items } : { p_block: filter.alpha + filter.number };
    return call({ p_farm: farm, p_command: "inventory", ...selection }, options).then((lots) => {
      if (!Array.isArray(lots) || lots.some((lot) => !lot?.uniqueId || lot.farmCode !== farmCodes[farm])) {
        throw new Error("Planting inventory response has an invalid farm or lot.");
      }
      return lots;
    });
  }
  async function savePlantingType(call, port, args, options) {
    assertScheduleDivision(args.p_farm);
    const receipt = await call({ ...args, p_command: "type" }, options);
    if (receipt?.ok !== true || receipt.commandId !== args.p_client_op_id || receipt.farm !== args.p_farm || receipt.line !== args.p_line || receipt.type !== args.p_type || !receipt.updatedBy || !receipt.updatedAt) {
      throw new Error("Planting type receipt does not match the submitted command.");
    }
    const entry = farmSnapshots.get(JSON.stringify([port.readScope(), args.p_farm]));
    if (entry?.snapshot) entry.snapshot = { ...entry.snapshot, rows: entry.snapshot.rows.map((row) => row.sched_line_id === receipt.line ? {
      ...row,
      updated_at: receipt.updatedAt,
      source_metadata: {
        ...row.source_metadata,
        planting_type: receipt.type,
        planting_type_updated_by: receipt.updatedBy,
        planting_type_updated_at: receipt.updatedAt
      }
    } : row) };
    return receipt;
  }
  function createProdScheduleApi(port) {
    const read = (relation, options) => readStagingSchedulePage(port, relation, options);
    const rpc = (name, required, optional) => bindStagingScheduleRpc(port, name, required, optional);
    const planting = rpc(
      "staging_planting_ops_v1",
      ["p_farm", "p_command"],
      [
        "p_block",
        "p_after",
        "p_lines",
        "p_stage",
        "p_client_op_id",
        "p_items",
        "p_line",
        "p_type",
        "p_expected_type",
        "p_row",
        "p_item",
        "p_qty",
        "p_date",
        "p_location",
        "p_expected_price",
        "p_search"
      ]
    );
    return Object.freeze({
      executePlanting: executePlanting.bind(null, planting, port),
      readSchedule: readDivisionSchedule.bind(null, port),
      readFullFarmSchedule: readFullFarmSchedule.bind(null, port),
      updateFullFarmSchedule: updateFullFarmSchedule.bind(null, port),
      readProvisionalAliases: readProvisionalAliases.bind(null, port),
      readReconcileIssues: readReconcileIssues.bind(null, port),
      readCfLedger: read.bind(null, "gnc_00_core_prod_sched_cf_ledger"),
      readShiftReservations: read.bind(null, "gnc_00_core_shift_y_reservations"),
      readCropLineage: read.bind(null, "gnc_00_core_crop_lineage_events"),
      readBasketLinerBom: read.bind(null, "gnc_40_nc_basket_liner_bom"),
      readPropagationSpace: read.bind(null, "gnc_40_nc_prop_space"),
      readPlantingBlocks: plantingOperation(planting, "read"),
      readPlantingInventory: readPlantingInventory.bind(null, planting),
      savePlantingType: savePlantingType.bind(null, planting, port),
      assignPlantingBlock: plantingOperation(planting, "assign", port),
      advancePlantingBlock: plantingOperation(planting, "stage"),
      splitOrMergeCustomerRows: rpc("rpc_split_or_merge_schedule_customer_rows_v1", [
        "p_client_op_id",
        "p_warehouseid",
        "p_planting_group_uid",
        "p_lines"
      ]),
      applyCfChange: rpc("rpc_apply_schedule_cf_change_v1", [
        "p_client_op_id",
        "p_warehouseid",
        "p_planting_group_uid",
        "p_cf_number",
        "p_group_qty"
      ]),
      reserveShiftSeasonY: rpc("rpc_reserve_shift_season_y_v1", [
        "p_client_op_id",
        "p_warehouseid",
        "p_sched_line_id",
        "p_y_row_id",
        "p_prior_row_id",
        "p_units"
      ]),
      completeShiftHaul: rpc("rpc_complete_shift_haul_v1", [
        "p_client_op_id",
        "p_reservation_id",
        "p_hauled_good",
        "p_culled",
        "p_released_back"
      ]),
      completePlanting: rpc("rpc_complete_schedule_planting_v1", [
        "p_client_op_id",
        "p_warehouseid",
        "p_sched_line_id",
        "p_planted_on",
        "p_units"
      ]),
      advanceCrewGate: rpc("rpc_advance_crew_gate_and_ncr_v1", [
        "p_client_op_id",
        "p_warehouseid",
        "p_sched_line_id",
        "p_gate"
      ], ["p_qty", "p_method"])
    });
  }

  // src/core/crop-gdd-and-reserves-api.js
  var STATIONS = Object.freeze(["park_hill_ok", "hidden_lake_ok", "tx_division", "nc_division"]);
  var MASTER_TABLES = Object.freeze({
    ph_customer_consignee_sales_reps: "gnc_00_core_sales_coverage",
    ph_nursery_items_cpb: "ph_nursery_items_cpb",
    ph_company_directory_beds: "gnc_00_core_block_beds_cpb",
    gnc_00_core_shift_cull_factors: "gnc_00_core_shift_cull_factors",
    gnc_00_core_plt_grp_dates: "gnc_00_core_plt_grp_dates",
    gnc_00_core_container_calcs: "gnc_00_core_container_calcs",
    gnc_00_core_item_demand_weights: "gnc_00_core_item_demand_weights"
  });
  function readWeather(port, { station, ...options } = {}) {
    if (station !== void 0 && !STATIONS.includes(station)) throw new Error("Unknown staging weather station.");
    return readStagingSchedulePage(port, "ph_weather_daily", { ...options, station });
  }
  function readMaster(port, relation, options) {
    if (!Object.hasOwn(MASTER_TABLES, relation)) throw new Error("Unknown staging master relation.");
    return readStagingSchedulePage(port, relation, options);
  }
  function bindMasterRealtime(port, dispatch) {
    if (!port.realtime) return () => {
    };
    const channel = port.realtime.channel("staging-master-cascade-" + crypto.randomUUID());
    for (const [relation, table] of Object.entries(MASTER_TABLES)) {
      channel.on("postgres_changes", { event: "*", schema: "public", table }, () => dispatch("realtime", [relation]));
    }
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") dispatch("resume", Object.keys(MASTER_TABLES));
    });
    return () => port.realtime.removeChannel(channel);
  }
  function subscribeMasterCascadeEvents(port, onMasterChange) {
    const scope2 = port.readScope();
    if (!scope2) throw new Error("A staging access scope is required.");
    let active = true;
    const dispatch = (source, relations) => {
      if (active && port.readScope() === scope2) onMasterChange({ source, relations });
    };
    const stopResume = port.subscribeForegroundResume(() => dispatch("resume", Object.keys(MASTER_TABLES)));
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
  function bindRotationalShearCommand(port, command3, additionalRequired = [], optional = []) {
    const locationKeys = ["p_warehouseid", "p_itemcode", "p_locationcode"];
    const send = bindStagingScheduleRpc(port, command3, ["p_client_op_id", ...locationKeys, ...additionalRequired], optional);
    return async (input2, options) => {
      const { allowReviewSpill = false, ...submitted } = input2 ?? {};
      if (additionalRequired.length) submitted.p_allow_review_spill ??= allowReviewSpill;
      const receipt = await send(submitted, options);
      const keys = ["p_client_op_id", ...locationKeys];
      if (keys.some((key2) => submitted[key2] !== receipt?.[key2.slice(2)])) {
        throw new Error("Rotational shear did not return a matching location receipt.");
      }
      return receipt;
    };
  }
  function bindMasterLookupWrite(port, alias = false) {
    const args = alias ? ["p_client_op_id", "p_warehouseid", "p_source_key", "p_alias", "p_expected_updated_at"] : ["p_client_op_id", "p_relation", "p_key", "p_patch"];
    const write = bindStagingScheduleRpc(
      port,
      alias ? "rpc_bind_provisional_customer_alias_v1" : "rpc_upsert_master_lookup_row_v1",
      args,
      alias ? [] : ["p_expected_updated_at"]
    );
    return async (input2, options) => {
      const operationId = input2?.p_client_op_id;
      const relation = alias ? "ph_customer_consignee_sales_reps" : input2?.p_relation;
      const keys = structuredClone(alias ? { warehouseid: input2?.p_warehouseid, source_key: input2?.p_source_key } : input2?.p_key);
      const receipt = await write(input2, options);
      if (receipt?.client_op_id !== operationId || receipt?.relation !== relation || !receipt.row || !keys || Object.entries(keys).some(([key2, value]) => receipt.row[key2] !== value) || alias && (!Number.isSafeInteger(receipt.bound_count) || receipt.bound_count < 1 || receipt.bound_count !== receipt.sched_line_ids?.length)) {
        throw new Error("Master lookup write did not return a matching receipt.");
      }
      return receipt;
    };
  }
  function createCropGddAndReservesApi(port) {
    const read = (relation, options) => readStagingSchedulePage(port, relation, options);
    return Object.freeze({
      readWeather: readWeather.bind(null, port),
      readHoldLearning: read.bind(null, "ph_hold_learning_profiles"),
      readPestLocationRisk: read.bind(null, "gnc_00_core_pest_location_risk_profiles"),
      readReserveAllocations: read.bind(null, "gnc_00_core_customer_reserve_allocations"),
      readMaster: readMaster.bind(null, port),
      saveMasterLookupRow: bindMasterLookupWrite(port),
      bindProvisionalCustomerAlias: bindMasterLookupWrite(port, true),
      matchReservesToPlantedLocations: bindStagingScheduleRpc(port, "rpc_match_reserves_to_planted_locations_v1", [
        "p_client_op_id",
        "p_warehouseid",
        "p_sched_line_id",
        "p_reserve_row_id",
        "p_qty"
      ]),
      queueLocationForShearList: bindRotationalShearCommand(port, "rpc_queue_location_shear_list_v1"),
      recordRotationalShearPass: bindRotationalShearCommand(
        port,
        "rpc_record_rotational_shear_pass_v1",
        ["p_pct_sheared"],
        ["p_basis_mode", "p_sheared_date", "p_allow_review_spill"]
      ),
      subscribeMasterCascadeEvents: subscribeMasterCascadeEvents.bind(null, port)
    });
  }

  // src/core/prod-schedule-perms-api.js
  var permissionAction = "staging_prod_schedule_permissions";
  var PROD_SCHEDULE_LEVELS = Object.freeze(["HIDDEN", "VIEW_ONLY", "FULL_EDIT"]);
  var permissionLevels = new Set(PROD_SCHEDULE_LEVELS);
  var farmNames = /* @__PURE__ */ new Map([[10, "10-PH"], [20, "20-TX"], [40, "40-NC"], [60, "60-HL"]]);
  var selfPermissions;
  function validScheduleResource(resource) {
    return typeof resource?.id === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(resource.id) && typeof resource.label === "string" && resource.label.length > 0;
  }
  function validScheduleFarm(farm, resources) {
    return farmNames.has(farm?.id) && farmNames.get(farm.id) === farm.label && farm.levels && Object.keys(farm.levels).length === resources.length && resources.every((resource) => permissionLevels.has(farm.levels[resource.id]));
  }
  function verifyPermissionReceipt(matrix, username) {
    const resources = matrix?.resources;
    const farms = matrix?.farms;
    if (matrix?.username !== username || typeof matrix?.editable !== "boolean" || !Array.isArray(resources) || resources.length !== 17 || resources[0]?.id !== "schedule" || !resources.every(validScheduleResource) || new Set(resources.map((resource) => resource.id)).size !== 17 || !Array.isArray(farms) || farms.length !== 4 || new Set(farms.map((farm) => farm?.id)).size !== 4 || !farms.every((farm) => validScheduleFarm(farm, resources))) {
      throw new Error("Production Schedule permissions returned an invalid receipt.");
    }
    return matrix;
  }
  async function sendPermissionCommand(port, command3, username) {
    if (!port.active()) throw new Error("The signed-in account changed.");
    const response = await port.send({ action: permissionAction, ...command3 });
    if (!port.active()) throw new Error("The signed-in account changed.");
    if (response?.ok !== true) throw new Error(response?.message || "Production Schedule permissions are unavailable.");
    return verifyPermissionReceipt(response.data, username);
  }
  function createProdSchedulePermsApi(port) {
    return Object.freeze({
      self: () => sendPermissionCommand(port, { operation: "self" }, port.username),
      read: (username) => sendPermissionCommand(port, { operation: "read", username }, username),
      save: (username, farm, resource, level) => sendPermissionCommand(
        port,
        { operation: "save", username, farm, resource, level },
        username
      )
    });
  }
  function visibleProdScheduleFarms(matrix) {
    return matrix?.farms.filter((farm) => farm.levels.schedule !== "HIDDEN") || [];
  }
  function permissionOwner(port) {
    try {
      const scope2 = JSON.parse(port.owner);
      if (Array.isArray(scope2) && scope2.length > 1 && scope2.at(-1) === port.farm && farmNames.get(Number(port.farm?.split("-")[0])) === port.farm) return JSON.stringify(scope2.slice(0, -1));
    } catch {
      return port.owner;
    }
    return port.owner;
  }
  function schedulePermissionState(port) {
    const owner = permissionOwner(port);
    if (selfPermissions?.owner !== owner || selfPermissions?.username !== port.username) {
      selfPermissions = { owner, username: port.username, matrix: null, refreshAt: 0, flight: null };
    }
    return selfPermissions;
  }
  function cachedProdSchedulePermissions(port) {
    return port.active() ? schedulePermissionState(port).matrix : null;
  }
  function permissionFlightCurrent(state, flight) {
    return selfPermissions === state && state.flight === flight && flight.port.active();
  }
  async function refreshPermissionState(state, flight) {
    try {
      const matrix = await createProdSchedulePermsApi(flight.port).self();
      if (!permissionFlightCurrent(state, flight)) throw new Error("The signed-in account changed.");
      state.matrix = matrix;
      state.refreshAt = Date.now() + 3e4;
      return matrix;
    } catch (error) {
      if (permissionFlightCurrent(state, flight)) {
        if (error.status === 401 || error.status === 403) state.matrix = null;
        state.refreshAt = Date.now() + 1e4;
      }
      throw error;
    } finally {
      if (state.flight === flight) state.flight = null;
    }
  }
  async function readMyProdSchedulePermissions(port) {
    if (!port.active()) throw new Error("The signed-in account changed.");
    const state = schedulePermissionState(port);
    if (state.matrix && Date.now() < state.refreshAt) return state.matrix;
    if (!state.flight?.port.active()) {
      const flight = { port };
      state.flight = flight;
      flight.promise = refreshPermissionState(state, flight);
    }
    const matrix = await state.flight.promise;
    if (!port.active() || selfPermissions !== state) throw new Error("The signed-in account changed.");
    return matrix;
  }
  function managerProdScheduleAccess(port, changed) {
    if (!port.active()) return false;
    const state = schedulePermissionState(port);
    const matrix = state.matrix;
    if (!state.flight?.port.active() && Date.now() >= state.refreshAt) {
      const repaint = () => {
        if (port.active() && selfPermissions === state && state.matrix !== matrix) changed();
      };
      void readMyProdSchedulePermissions(port).then(repaint, repaint);
    }
    return visibleProdScheduleFarms(matrix).length !== 0;
  }
  function createProdScheduleWorkspaceApi(native, farm, current) {
    if (!farmNames.has(farm)) throw new RangeError("Unknown Production Schedule farm.");
    const port = {
      readScope: () => current() ? JSON.stringify([native.owner, native.username, farm]) : "",
      postAppFunction: (body, options) => native.send(
        body.action === "staging_schedule_read" ? { ...body, farm } : body,
        options
      )
    };
    const schedule = createProdScheduleApi(port);
    const masters = createCropGddAndReservesApi(port);
    return {
      port,
      api: {
        readSchedule: (options) => schedule.readSchedule(farm, options),
        readTable: (relation, options) => readStagingSchedulePage(port, relation, options),
        saveMasterLookupRow: masters.saveMasterLookupRow,
        bindProvisionalCustomerAlias: masters.bindProvisionalCustomerAlias
      },
      canWrite: native.username === "dylan_collyge"
    };
  }

  // src/engine/prod-schedule-drill-engine.js
  var natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  var alphabetical = new Intl.Collator("en", { sensitivity: "base" });
  var unassignedBlock = "Unassigned Block";
  var unassignedName = "Unassigned Common Name";
  var unknownSize = "Unspecified Size";
  var linerDirectBadge = "Planting: Liner Direct (LD)";
  var scheduleShiftStockBadge = "For Shift (.Y)";
  var sourceBuckets = ["Liner / LD", "Bare Root / PUR", "Carryover (>)", unknownSize];
  var sourceSizes = /(?:^|[^\w])(#\s*\d+(?:\s*(?:DP?|GP)|\+)?|\d+\s*(?:DP|GP|INCH(?:ES)?|IN|")|QT)(?![\w])/g;
  function firstText(...values) {
    for (const value of values) {
      if (typeof value !== "string" && typeof value !== "number") continue;
      const text3 = String(value).trim();
      if (text3 && !/^(?:[-–—]+|0|#N\/A|#REF!|#VALUE!|#DIV\/0!)$/i.test(text3)) return text3;
    }
    return "";
  }
  function readSourceField(row, ...keys) {
    const { source_metadata: meta, workbook_source: book } = row;
    for (const source of [row, meta?.values, meta, book?.values, book]) {
      if (!source) continue;
      const value = firstText(...keys.map((key2) => source[key2]));
      if (value) return value;
    }
    return "";
  }
  function normalizeScheduleContsize(value) {
    const size = firstText(value).toUpperCase().replace(/\\(?=")/g, "").replace(/[”″]/g, '"');
    const deep = /^#?\s*(\d+)\s*DP?(?=$|\s|\()/.exec(size);
    if (deep) return deep[1] + "DP" + size.slice(deep[0].length);
    const inches = /^(\d+)\s*(?:"|INCH(?:ES)?\b|IN(?:\.|\b))/.exec(size);
    if (inches) return inches[1] + '"' + size.slice(inches[0].length);
    if (!size || size === "#") return unknownSize;
    return size.replace(/^#\s+/, "#");
  }
  function sizeRank(value) {
    const bucket = sourceBuckets.indexOf(value);
    if (bucket >= 0) return 1e4 + bucket;
    const quarts = /^(\d*)QT/.exec(value);
    if (quarts) return (Number(quarts[1]) || 1) / 1e3;
    const inches = /^(\d+)"/.exec(value);
    if (inches) return Number(inches[1]) / 100;
    const gallons = /^#?(\d+)/.exec(value);
    return gallons ? Number(gallons[1]) : 9999;
  }
  function compareScheduleContsizes(a, b) {
    const first = a.split(" / ", 1)[0];
    const second = b.split(" / ", 1)[0];
    return sizeRank(sourceBuckets.includes(a) ? a : first) - sizeRank(sourceBuckets.includes(b) ? b : second) || natural.compare(a, b);
  }
  function parseScheduleShiftFrom(value) {
    const source = firstText(value).toUpperCase().replace(/\\(?=")/g, "").replace(/[”″]/g, '"');
    const sizes = new Set(Array.from(source.matchAll(sourceSizes), (match) => normalizeScheduleContsize(match[1])));
    if (sizes.size) return [...sizes].sort(compareScheduleContsizes).join(" / ");
    if (/\b(?:LD|LINERS?|(?:NC|OK|TX)?PROP|PURLINER|TRAYED|TRYD)\b/.test(source)) return sourceBuckets[0];
    if (/\b(?:BR|PUR[A-Z]*|CORPURCH|BARE\s+ROOT)\b/.test(source)) return sourceBuckets[1];
    if (source.includes(">") || /\bCARRY\s*OVER\b/.test(source)) return sourceBuckets[2];
    return unknownSize;
  }
  function metric(value) {
    const clean = String(value ?? "").trim().replace(/,/g, "");
    const number2 = clean ? Number(clean) : NaN;
    return Number.isFinite(number2) && number2 >= 0 ? number2 : null;
  }
  function scheduleLocation(row) {
    const explicit = firstText(row.block, row["2027 - Blk Sch"], row["2026 Block"]);
    const scheduled = readSourceField(row, "2027 - Blk Sch", "2026 Block", "block", "scheduled_block", "location");
    const fallback = readSourceField(row, "Area Management Group", "area_management_group", "Exposure", "exposure");
    const location = firstText(explicit, row.locationcode, scheduled, fallback);
    return location ? location.toUpperCase() : unassignedBlock;
  }
  function scheduleSeasonLot(row) {
    const lot = readSourceField(row, "lotcode", "season", "lot", "LOT", "Lot");
    const saleYear = readSourceField(row, "sale_year", "sales_year", "SY", "Sales Year");
    if (/^\d{2,4}[.\s-][A-Z]/i.test(lot)) return lot.toUpperCase();
    const year = saleYear || firstText(row.production_year);
    return [year, lot.toUpperCase()].filter(Boolean).join(".") || "Unassigned Season / Lot";
  }
  function shiftFrom(row) {
    const explicit = readSourceField(row, "shift_from_contsize", "donor_contsize");
    const source = readSourceField(row, "Plt-Sft Source", "2026 Source", "Source Code", "source");
    const candidate = explicit && !/^\d+$/.test(explicit) ? explicit : source;
    const size = parseScheduleShiftFrom(candidate);
    if (size !== unknownSize) return size;
    if (explicit) return normalizeScheduleContsize(/^\d+$/.test(explicit) ? "#" + explicit : explicit);
    const material = parseScheduleShiftFrom(readSourceField(row, "source_size"));
    if (material !== unknownSize) return material;
    return parseScheduleShiftFrom(readSourceField(row, "Shift", "shift"));
  }
  function scheduledContainer(row) {
    return readSourceField(row, "contsize", "2027 -SIZE", "Size Type", "Size Type (NC)", "CONT", "size");
  }
  function isShiftStock(row) {
    if (/(?:^|[.\s-])Y$/i.test(readSourceField(row, "lotcode", "lot", "LOT", "Lot"))) return true;
    const notes = ["note", "NOTE", "planting_notes", "schedule_notes", "location_notes", "source_comment"];
    if (notes.some((key2) => /(?:^\s*for\s+shift\s*$|\(\s*for\s+shift\s*\))/i.test(readSourceField(row, key2)))) return true;
    if (!(metric(readSourceField(row, "gross_y_reserve_qty", "shift_reserve", "Shift Reserve")) > 0)) return false;
    const from = sizeRank(normalizeScheduleContsize(scheduledContainer(row)));
    const target = sizeRank(normalizeScheduleContsize(readSourceField(row, "shift_to_contsize", "Shift To Contsize", "Shift To")));
    return target < 9999 && target > from;
  }
  function normalizeProdScheduleDrillRow(raw) {
    const units = metric(raw?.sched_planned_qty ?? raw?.sch_total ?? raw?.["SCH TOTAL"]);
    if (!units || raw.retired_at) return null;
    const commonName = readSourceField(raw, "common_name", "commonname", "Common Name", "Common name") || unassignedName;
    const block = scheduleLocation(raw);
    const seasonLot = scheduleSeasonLot(raw);
    const plantingType = resolvePlantingType(raw).type ?? "UNRESOLVED";
    const destination = plantingType === "LD" ? "" : readSourceField(raw, "shift_to_contsize");
    const shiftTo = normalizeScheduleContsize(destination || scheduledContainer(raw));
    const cpb = metric(raw.cpb) || metric(readSourceField(raw, "cpb", "CPB", "Bed Quantity"));
    const beds = metric(raw.beds_required) ?? (cpb ? units / cpb : metric(readSourceField(raw, "beds", "2027 BEDS", "BED SPACE")));
    const from = shiftFrom(raw);
    const haystack = [raw.itemcode, raw.sched_line_id, raw.cf_number, commonName, block, seasonLot, shiftTo, from].join(" ").toLowerCase();
    const row = { raw, plantingType, id: raw.sched_line_id, units, beds, cpb, shiftTo, shiftFrom: from, commonName, block, seasonLot, haystack };
    return { ...row, badge: plantingBadge(row), forShift: plantingType === "LD" && isShiftStock(raw) };
  }
  function groupKey(row, mode) {
    return (mode === "block" ? row.block : row.commonName).toLowerCase();
  }
  function groupLabel(row, mode) {
    return mode === "block" ? row.block : row.commonName;
  }
  function bucketRows(rows, keyOf) {
    const buckets = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const key2 = keyOf(row);
      const bucket = buckets.get(key2);
      if (bucket) bucket.push(row);
      else buckets.set(key2, [row]);
    }
    return buckets;
  }
  function measure(rows, key2, label, flowOf) {
    let units = 0;
    let beds = 0;
    const flows = /* @__PURE__ */ new Set();
    const badges = new Set(flowOf && rows.some((row) => row.forShift) ? [linerDirectBadge, scheduleShiftStockBadge] : []);
    for (const row of rows) {
      units += row.units;
      beds += row.beds ?? 0;
      if (flowOf) {
        flows.add(flowOf(row));
        badges.add(row.badge);
      }
    }
    return { key: key2, label, units, beds, lines: rows.length, badges: [...badges], flows: [...flows].sort(compareScheduleContsizes) };
  }
  function plantingBadge(row) {
    if (row.plantingType === "S" || row.plantingType === "SS") {
      const donor = sourceBuckets.includes(row.shiftFrom) ? "Unspecified container" : row.shiftFrom;
      return (row.plantingType === "SS" ? "Shovel Shift: " : "Shift: ") + donor + " \u2192 " + row.shiftTo;
    }
    const labels3 = { LD: linerDirectBadge, BR: "Planting: Bare Root / PUR", CO: "Carryover (>)" };
    return labels3[row.plantingType] ?? "Needs Type";
  }
  function compareGroup(a, b, mode) {
    const missing = mode === "block" ? unassignedBlock : unassignedName;
    return Number(a.label === missing) - Number(b.label === missing) || (mode === "block" ? natural : alphabetical).compare(a.label, b.label);
  }
  function shapeMode(rows, mode) {
    const buckets = bucketRows(rows, (row) => groupKey(row, mode));
    const cards = [...buckets].map(([key2, members]) => ({
      key: key2,
      label: groupLabel(members[0], mode),
      to: measure(members, key2, groupLabel(members[0], mode), (row) => row.shiftTo),
      from: measure(members, key2, groupLabel(members[0], mode), (row) => row.shiftFrom)
    })).sort((a, b) => compareGroup(a, b, mode));
    return { buckets, to: cards.map((card2) => card2.to), from: cards.map((card2) => card2.from) };
  }
  function createProdScheduleDrillIndex(rawRows) {
    const rows = rawRows.map(normalizeProdScheduleDrillRow).filter(Boolean);
    const plantingGroups = bucketRows(
      rows.filter((row) => row.raw.planting_group_uid).map((row) => row.raw),
      (row) => row.planting_group_uid
    );
    const seasonLots = bucketRows(rows, (row) => row.seasonLot);
    return {
      rows,
      plantingGroups,
      seasonLots: [...seasonLots.keys()].sort(natural.compare),
      seasonRows: seasonLots,
      common: shapeMode(rows, "common"),
      block: shapeMode(rows, "block"),
      totals: measure(rows)
    };
  }
  function sizeCards(rows, sizeOf, counterpartOf) {
    const buckets = bucketRows(rows, sizeOf);
    const sizes = [...buckets].map(([key2, members]) => measure(members, key2, key2, counterpartOf)).sort((a, b) => compareScheduleContsizes(a.key, b.key));
    return [measure(rows, "", "All Sizes", counterpartOf), ...sizes];
  }
  function rowSearch(rows, search) {
    const words = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!words.length) return rows;
    if (words.length === 1) return rows.filter((row) => row.haystack.includes(words[0]));
    return rows.filter((row) => words.every((word) => row.haystack.includes(word)));
  }
  function queryProdScheduleDrill(index, {
    perspective = "to",
    mode = "common",
    search = "",
    seasonLot = "",
    group = "",
    size = "",
    level = ""
  } = {}) {
    const shape = mode === "block" ? index.block : index.common;
    const direction = perspective === "from" ? "from" : "to";
    const sizeOf = direction === "from" ? (row) => row.shiftFrom : (row) => row.shiftTo;
    const counterpartOf = direction === "from" ? (row) => row.shiftTo : (row) => row.shiftFrom;
    const base = group ? shape.buckets.get(group.toLowerCase()) ?? [] : index.rows;
    if (!group && !search.trim() && !seasonLot) {
      return { groups: shape[direction], sizes: [], rows: [], totals: index.totals };
    }
    const scoped = seasonLot ? group ? base.filter((row) => row.seasonLot === seasonLot) : index.seasonRows.get(seasonLot) ?? [] : base;
    const matching = rowSearch(scoped, search);
    if (!group) {
      const groups = [...bucketRows(matching, (row) => groupKey(row, mode))].map(([key2, rows2]) => measure(rows2, key2, groupLabel(rows2[0], mode), sizeOf)).sort((a, b) => compareGroup(a, b, mode));
      return { groups, sizes: [], rows: [], totals: measure(matching) };
    }
    const rows = size ? matching.filter((row) => sizeOf(row) === size) : matching;
    const sizes = level === "ROW_LIST" ? [] : sizeCards(matching, sizeOf, counterpartOf);
    return { groups: [], sizes, rows, totals: measure(rows) };
  }

  // src/views/prod-schedule-planting-recorder.js
  function localPlantingDay(date = /* @__PURE__ */ new Date()) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }
  function plantingStatus(row, pending = 0) {
    const p = plantingProgress(row, pending);
    const text3 = p.planted + " / " + row.sched_planned_qty;
    if (pending) return text3 + " \xB7 Saving\u2026";
    if (p.complete) return text3 + " \u2713 Complete" + (row.has_substitute ? " [SUB]" : "");
    return text3 + (p.planted ? " (" + p.remaining + " Left)" : "");
  }
  var documentBadges = /* @__PURE__ */ new WeakMap();
  function badgeRefs(doc, id) {
    let rows = documentBadges.get(doc);
    if (!rows) {
      rows = /* @__PURE__ */ new Map();
      documentBadges.set(doc, rows);
    }
    let refs = rows.get(id);
    if (!refs) {
      refs = /* @__PURE__ */ new Set();
      rows.set(id, refs);
    }
    for (const ref of refs) if (!ref.deref()) refs.delete(ref);
    return refs;
  }
  function paintPlantingProgress(host, row, pending) {
    const refs = documentBadges.get(host.ownerDocument)?.get(row.schedule_row_id);
    if (!refs) return;
    const value = plantingStatus(row, pending);
    for (const ref of refs) {
      const badge = ref.deref();
      if (!badge) refs.delete(ref);
      else if (host.contains(badge)) badge.textContent = value;
    }
  }
  function plantingLabel(parent, row) {
    const badge = appendProdScheduleElement(parent, "span", plantingStatus(row));
    badge.dataset.plantingProgress = row.schedule_row_id ?? "";
    if (row.schedule_row_id) badgeRefs(parent.ownerDocument, row.schedule_row_id).add(new WeakRef(badge));
    return badge;
  }
  function command(s, mode, fields3) {
    return s.context.send({
      p_command: mode,
      p_farm: s.row.warehouseid,
      p_line: s.row.sched_line_id,
      p_row: s.row.schedule_row_id,
      ...fields3
    });
  }
  function alive(s) {
    return s.root.isConnected && s.context.current();
  }
  function history(s, rows) {
    s.history.replaceChildren();
    for (const e of rows) appendProdScheduleElement(s.history, "li", e.date + " \xB7 " + e.qty + " \xD7 " + e.item + (e.sub ? " [SUB]" : "") + " \xB7 " + e.driveRow);
    if (!rows.length) appendProdScheduleElement(s.history, "li", "No planting events recorded.");
  }
  function addCandidate(s, c) {
    if (!eligibleSub(s.row, c)) return;
    const delta = Number(c.unit_list_price) - s.row.unit_list_price;
    const label = c.itemcode + " \xB7 " + c.commonname + " \xB7 " + c.contsize + " \xB7 $" + Number(c.unit_list_price).toFixed(2) + " vs $" + Number(s.row.unit_list_price).toFixed(2) + " (+$" + delta.toFixed(2) + "/unit)";
    appendProdScheduleElement(s.items, "option", label).value = c.itemcode;
  }
  async function loadContext(s, more = false) {
    const generation = ++s.searchRevision;
    try {
      const data2 = await command(s, "plant_context", { p_search: s.search?.value ?? "", p_after: more ? s.after : "" });
      if (!alive(s) || generation !== s.searchRevision) return;
      history(s, data2.events);
      if (!s.items) return;
      if (!more) s.items.replaceChildren();
      for (const c of data2.candidates) addCandidate(s, c);
      s.after = data2.candidates.at(-1)?.itemcode ?? "";
      s.next.hidden = data2.candidates.length !== 40;
      if (s.sub && !s.items.length) s.status.textContent = "No eligible substitutes match.";
    } catch (error) {
      if (alive(s) && generation === s.searchRevision) s.status.textContent = error.message;
    }
  }
  function invalidate(s) {
    s.revision++;
    s.preview = null;
    s.id = null;
    s.confirm.disabled = true;
    s.fields.replaceChildren();
  }
  function selectMode(s, sub) {
    if (s.saving) return;
    s.sub = sub;
    s.choices.hidden = !sub;
    s.original.setAttribute("aria-pressed", String(!sub));
    s.substitute.setAttribute("aria-pressed", String(sub));
    s.confirm.textContent = sub ? "Confirm Sub Planting" : "Confirm Planting";
    invalidate(s);
  }
  function argumentsFor(s) {
    return {
      p_item: s.sub ? s.items.value : s.row.itemcode,
      p_qty: Number(s.qty.value),
      p_date: s.date.value,
      p_location: s.location.value.trim().toUpperCase(),
      p_client_op_id: s.id ??= crypto.randomUUID()
    };
  }
  async function preview2(s) {
    const revision = ++s.revision;
    s.confirm.disabled = true;
    s.status.textContent = "Checking DriveAround row\u2026";
    try {
      const args = argumentsFor(s);
      const result = await command(s, "plant_preview", args);
      if (!alive(s) || revision !== s.revision) return;
      s.preview = { ...args, p_expected_price: result.headers.listprice };
      s.fields.replaceChildren();
      for (const [key2, value] of driveHeaderPreview(result)) appendProdScheduleElement(s.fields, "li", key2 + " \xB7 " + value);
      s.confirm.disabled = false;
      s.status.textContent = "Review the new DriveAround row and confirm.";
    } catch (error) {
      if (alive(s) && revision === s.revision) s.status.textContent = error.message;
    }
  }
  async function record(s) {
    if (!s.preview || s.saving || !alive(s)) return;
    s.saving = true;
    s.controls.setAttribute("aria-disabled", "true");
    const args = s.preview;
    s.context.progress(s.row, args.p_qty);
    try {
      await Promise.resolve();
      if (!alive(s)) return;
      const receipt = await command(s, "plant_record", args);
      if (!s.context.current()) return;
      s.context.confirm(s.row, receipt);
      if (!alive(s)) return;
      s.status.textContent = "Created DriveAround row " + receipt.driveRow;
      s.qty.value = receipt.remaining_qty;
      invalidate(s);
      s.controls.hidden = receipt.planting_complete;
      void loadContext(s);
    } catch (error) {
      if (alive(s)) s.status.textContent = error.message;
    } finally {
      s.saving = false;
      s.controls.removeAttribute("aria-disabled");
      if (s.context.current()) s.context.progress(s.row, 0);
    }
  }
  function mountItems(s) {
    s.choices = appendProdScheduleElement(s.controls, "div");
    s.search = scheduleInput(s.choices, "Find substitute", "search", "");
    scheduleButton(s.choices, "Search catalog").onclick = () => {
      invalidate(s);
      void loadContext(s);
    };
    s.items = appendProdScheduleElement(s.choices, "select");
    s.items.setAttribute("aria-label", "Eligible substitute item");
    s.next = scheduleButton(s.choices, "Next catalog page");
    s.next.onclick = () => {
      void loadContext(s, true);
    };
  }
  function protectSavingControls(s) {
    const block = (event) => {
      if (!s.saving || event.key === "Tab") return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ["pointerdown", "click", "keydown", "beforeinput", "paste", "drop"]) {
      s.controls.addEventListener(type, block, true);
    }
  }
  function mountFields(s) {
    s.controls = appendProdScheduleElement(s.root, "fieldset");
    protectSavingControls(s);
    s.original = scheduleButton(s.controls, "Plant Scheduled Item");
    s.substitute = scheduleButton(s.controls, "Plant Substitute (Sub)");
    s.original.onclick = () => selectMode(s, false);
    s.substitute.disabled = !(Number(s.row.unit_list_price) > 0);
    if (s.substitute.disabled) appendProdScheduleElement(s.controls, "p", "Verified unit list price required on scheduled line before substituting (>= Unit $ rule).");
    s.substitute.onclick = () => selectMode(s, true);
    mountItems(s);
    s.qty = scheduleInput(s.controls, "Qty Planted", "number", plantingProgress(s.row).remaining, true);
    s.qty.min = "1";
    s.qty.step = "1";
    s.qty.max = s.qty.value;
    s.date = scheduleInput(s.controls, "Planting Date", "date", localPlantingDay(), true);
    s.location = scheduleInput(s.controls, "Block / Location", "text", s.row.locationcode || "", true);
    s.location.placeholder = "E.08.000";
    scheduleButton(s.controls, "Preview DriveAround row").onclick = () => {
      void preview2(s);
    };
    s.fields = appendProdScheduleElement(s.controls, "ul");
    s.confirm = scheduleButton(s.controls, "Confirm Planting");
    s.confirm.onclick = () => {
      void record(s);
    };
    s.controls.addEventListener("input", () => invalidate(s));
    selectMode(s, false);
  }
  function mountPlantingRecorder(host, row, context) {
    const root = host.ownerDocument.createElement("section");
    root.className = "prod-planting-recorder";
    root.addEventListener("click", (event) => event.stopPropagation());
    root.setAttribute("aria-label", "Record planting");
    appendProdScheduleElement(root, "h3", "PS " + row.sched_line_id);
    plantingLabel(root, row);
    const s = { root, row, context, revision: 0, searchRevision: 0 };
    if (context.level === "FULL_EDIT" && !row.planting_complete && row.schedule_row_id) {
      mountFields(s);
    }
    s.status = appendProdScheduleElement(root, "p");
    s.status.setAttribute("role", "status");
    appendProdScheduleElement(root, "h4", "Planting Events & Created DriveAround Rows");
    s.history = appendProdScheduleElement(root, "ol");
    host.append(root);
    if (row.schedule_row_id) queueMicrotask(() => {
      if (alive(s)) void loadContext(s);
    });
    return root;
  }

  // src/engine/prod-schedule-cost-and-cascade.js
  var CPB_COLUMNS = {
    STANDARD: "cpb_standard",
    C: "cpb_tight_c",
    W: "cpb_wide_w",
    VW: "cpb_very_wide_vw",
    VC: "cpb_very_close_vc",
    AFTER_SPREAD: "cpb_after_spread"
  };
  var REFERENCE_FIELDS = {
    ph_nursery_items_cpb: ["warehouseid", "itemcode"],
    ph_customer_consignee_sales_reps: ["warehouseid", "unique_id"],
    ph_company_directory_beds: ["warehouseid", "blockalpha", "blocknumber", "house_zone"],
    gnc_00_core_shift_cull_factors: ["warehouseid", "donor_contsize", "target_contsize", "plant_method"],
    gnc_00_core_plt_grp_dates: ["warehouseid", "production_year", "planting_group_code"],
    gnc_00_core_container_calcs: ["contsize", "variant_no"],
    gnc_00_core_item_demand_weights: ["warehouseid", "itemcode"]
  };
  var SCHEDULE_FIELDS = {
    ...REFERENCE_FIELDS,
    ph_customer_consignee_sales_reps: ["warehouseid", "coverage_source_key"],
    gnc_00_core_shift_cull_factors: ["warehouseid", "donor_contsize", "contsize", "plant_method"],
    gnc_00_core_container_calcs: ["contsize", "container_variant_no"]
  };
  function costBucket(entries) {
    let qty = 0;
    let extended = 0;
    for (const { quantity: quantity2, unit_cost } of entries) {
      if (!isScheduleNumber(quantity2) || !isScheduleNumber(unit_cost)) return null;
      qty += quantity2;
      extended += quantity2 * unit_cost;
    }
    return qty > 0 ? { unit_cost: roundScheduleDecimal(extended / qty), extended_cost: roundScheduleDecimal(extended) } : null;
  }
  function rollUpScheduleCosts(row, costs = {}) {
    const quantity2 = row.sched_planned_qty;
    const value = isScheduleNumber(quantity2) && isScheduleNumber(row.unit_sale_price) ? roundScheduleDecimal(quantity2 * row.unit_sale_price) : null;
    return {
      row_discriminator_key: scheduleDiscriminatorKey(row),
      lot: costBucket(costs.lot ?? [{ quantity: quantity2, unit_cost: row.unit_cost }]),
      shift: costBucket(costs.shift ?? []),
      po: costBucket(costs.po ?? []),
      gross_crop_value: value,
      gross_value_per_bed: value !== null && row.beds_required > 0 ? roundScheduleDecimal(value / row.beds_required) : null
    };
  }
  function calculateCfChange(rows, nextQuantity) {
    const prior = rows.reduce((total, row) => total + row.sched_planned_qty, 0);
    const committed = rows.reduce((total, row) => row.row_split_role === "CUSTOMER_SPLIT" ? total + row.sched_planned_qty : total, 0);
    if (!Number.isSafeInteger(nextQuantity) || nextQuantity <= 0 || nextQuantity < committed) {
      throw new RangeError("CF quantity must cover the existing customer commitments.");
    }
    return { prior, delta: nextQuantity - prior, committed, openBalance: nextQuantity - committed };
  }
  function referenceKey(row, fields3) {
    const values = fields3.map((field2) => row[field2]);
    if (fields3 === REFERENCE_FIELDS.ph_company_directory_beds) {
      const [, alpha, number2] = /^([A-Z]+)\.(\d+)(?:\.|$)/i.exec(row.locationcode ?? "") ?? [];
      values[1] = (values[1] ?? alpha)?.toUpperCase();
      values[2] = (values[2] ?? number2)?.toString().replace(/^0+(?=\d)/, "");
    }
    return values.some((value) => value == null || value === "") ? null : JSON.stringify(values);
  }
  function indexChanges(changes, fields3) {
    const changed = /* @__PURE__ */ new Map();
    for (const row of changes) {
      const key2 = referenceKey(row, fields3);
      if (key2 === null) continue;
      if (changed.has(key2)) throw new Error("Use one current master revision per schedule lookup key.");
      changed.set(key2, row);
    }
    return changed;
  }
  function withCpb(row, master) {
    const cpb = master[CPB_COLUMNS[row.cpb_spacing ?? "STANDARD"]] ?? null;
    const next = { ...row, cpb };
    const { beds_required } = calculateScheduleFormulas(next);
    return { ...next, beds_required };
  }
  function withCoverage(row, master) {
    const fields3 = {
      desigcust: master.desigcust ?? null,
      salesrepid: master.deleted ? null : master.salesrepid ?? row.salesrepid,
      salesrepname: master.deleted ? null : master.source_row?.salesrepname ?? row.salesrepname
    };
    const next = { ...row, ...fields3 };
    return { ...next, row_discriminator_key: scheduleDiscriminatorKey(next) };
  }
  function withMedia(row, master) {
    const { media_yds, fert_lbs, nc_amendments } = calculateScheduleFormulas(row, {
      container: master,
      nc_amendment_rates: row.nc_amendment_rates
    });
    return { ...row, media_yds, fert_lbs, nc_amendments };
  }
  function withCull(row, master) {
    const { gross_y_reserve_qty } = calculateScheduleFormulas(row, master);
    return { ...row, gross_y_reserve_qty };
  }
  function withDemand(row, master) {
    const { suggested_qty } = calculateScheduleFormulas(row, {
      ddc_total_qty: row.ddc_total_qty,
      ddc_window_index: row.ddc_window_index,
      window_shares: master.window_shares
    });
    return { ...row, suggested_qty };
  }
  var APPLY_REFERENCE = {
    ph_nursery_items_cpb: withCpb,
    ph_customer_consignee_sales_reps: withCoverage,
    ph_company_directory_beds: (row, master) => ({
      ...row,
      full_beds: master.full_beds ?? null,
      half_beds: master.half_beds ?? null
    }),
    gnc_00_core_shift_cull_factors: withCull,
    gnc_00_core_plt_grp_dates: (row, master) => ({
      ...row,
      target_plant_date: master.target_plant_date ?? null,
      csv_sub_code: master.csv_sub_code ?? null
    }),
    gnc_00_core_container_calcs: withMedia,
    gnc_00_core_item_demand_weights: withDemand
  };
  function recomputeClientStateAfterMasterEdit(masterTable, changedRows, state) {
    if (!Object.hasOwn(REFERENCE_FIELDS, masterTable) || !changedRows.length) return state;
    const changes = indexChanges(changedRows, REFERENCE_FIELDS[masterTable]);
    let edited = false;
    const rows = state.rows.map((row) => {
      if (row.retired_at || row.planting_completed_at) return row;
      const change = changes.get(referenceKey(row, SCHEDULE_FIELDS[masterTable]));
      if (!change) return row;
      edited = true;
      return APPLY_REFERENCE[masterTable](row, change.deleted ? { deleted: true } : change);
    });
    return edited ? { ...state, rows } : state;
  }

  // src/engine/prod-schedule-split-engine.js
  var ASSIGNMENT_FIELDS = [
    "coverage_source_key",
    "desigcust",
    "customername",
    "consigneename",
    "salesrepid",
    "salesrepname",
    "requested_ship_date"
  ];
  function allocationFields(allocation) {
    return Object.fromEntries(ASSIGNMENT_FIELDS.map((field2) => [field2, allocation[field2] ?? null]));
  }
  function assertGroup(rows) {
    const template = rows[0];
    if (!template?.planting_group_uid || !template.base_sched_line_id || !Number.isInteger(template.warehouseid)) {
      throw new Error("An exact active planting group is required.");
    }
    if (rows.some((row) => row.retired_at || row.block_detailed_at || row.planting_completed_at || row.warehouseid !== template.warehouseid || row.planting_group_uid !== template.planting_group_uid || row.base_sched_line_id !== template.base_sched_line_id || row.group_planned_qty !== template.group_planned_qty || !Number.isSafeInteger(row.sched_planned_qty) || row.sched_planned_qty <= 0)) {
      throw new Error("Rows must belong to the same active planting group.");
    }
    const ids = new Set(rows.map((row) => row.sched_line_id));
    const total = rows.reduce((sum, row) => sum + row.sched_planned_qty, 0);
    if (ids.size !== rows.length || total !== template.group_planned_qty) {
      throw new Error("The active planting group does not conserve its planned quantity.");
    }
    return template;
  }
  function groupTotal(template, allocated, expansion) {
    const prior = template.group_planned_qty;
    const delta = expansion?.delta ?? 0;
    if (expansion && (!expansion.cf_number?.trim() || !Number.isSafeInteger(delta) || delta <= 0)) {
      throw new RangeError("A CF number and positive expansion delta are required.");
    }
    const total = prior + delta;
    if (total > 2147483647 || allocated > total) throw new RangeError("Customer splits exceed the planned group total.");
    return total;
  }
  function allocationLineId(existing, used, base, allocation, numbering) {
    const id = allocation.sched_line_id;
    if (id != null) {
      if (!existing.has(id) || used.has(id)) throw new Error("Unknown or repeated customer split line.");
      return id;
    }
    let next;
    do {
      next = base + "." + String(numbering.suffix++).padStart(2, "0");
    } while (existing.has(next));
    return next;
  }
  function projectedLine(template, line, total, expansion, formulaInputs) {
    const row = { ...template, ...line, group_planned_qty: total, cf_number: expansion?.cf_number ?? template.cf_number };
    const calculated = { ...row, ...calculateScheduleFormulas(row, formulaInputs) };
    const costs = rollUpScheduleCosts(calculated);
    return { ...calculated, extended_crop_cost: costs.lot?.extended_cost ?? null, gross_crop_value: costs.gross_crop_value };
  }
  function buildCustomerLines(rows, allocations, base) {
    const existing = new Map(rows.filter((row) => row.row_split_role === "CUSTOMER_SPLIT").map((row) => [row.sched_line_id, row]));
    const used = /* @__PURE__ */ new Set();
    const numbering = { suffix: 1 };
    return allocations.map((allocation) => {
      if (typeof allocation.customername !== "string" || !allocation.customername.trim() || !Number.isSafeInteger(allocation.sched_planned_qty) || allocation.sched_planned_qty <= 0) {
        throw new TypeError("Each customer split needs a customer and a positive whole quantity.");
      }
      const id = allocationLineId(existing, used, base, allocation, numbering);
      used.add(id);
      return {
        ...allocationFields({ ...existing.get(id), ...allocation }),
        sched_line_id: id,
        row_split_role: "CUSTOMER_SPLIT",
        sched_planned_qty: allocation.sched_planned_qty
      };
    });
  }
  function balanceLine(base, total, allocated) {
    return {
      ...allocationFields({}),
      sched_line_id: allocated ? base + ".00" : base,
      row_split_role: allocated ? "OPEN_BALANCE" : "UNSPLIT",
      sched_planned_qty: total - allocated
    };
  }
  function projectScheduleCustomerSplit(rows, allocations, { expansion, formulaInputs } = {}) {
    const template = assertGroup(rows);
    const base = template.base_sched_line_id;
    const lines = buildCustomerLines(rows, allocations, base);
    const allocated = lines.reduce((sum, line) => sum + line.sched_planned_qty, 0);
    const total = groupTotal(template, allocated, expansion);
    const byId = new Map(rows.map((row) => [row.sched_line_id, row]));
    if (allocated < total) lines.unshift(balanceLine(base, total, allocated));
    return {
      warehouseid: template.warehouseid,
      planting_group_uid: template.planting_group_uid,
      group_planned_qty: total,
      lines,
      rows: lines.map((line) => projectedLine(byId.get(line.sched_line_id) ?? template, line, total, expansion, formulaInputs))
    };
  }
  function cfArgs(plan, cfNumber, operationId) {
    return {
      p_client_op_id: operationId,
      p_warehouseid: plan.warehouseid,
      p_planting_group_uid: plan.planting_group_uid,
      p_cf_number: cfNumber,
      p_group_qty: plan.group_planned_qty
    };
  }
  async function submitCf(api, args, options) {
    const receipt = await api.applyCfChange(args, options);
    if (receipt?.planting_group_uid !== args.p_planting_group_uid || receipt.cf_number !== args.p_cf_number || receipt.group_planned_qty !== args.p_group_qty) {
      throw new Error("The CF receipt does not match the change.");
    }
    return receipt;
  }
  var COMMAND_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  function prepareScheduleCfEdit(port, rows, { cfNumber, groupQuantity, operationId, formulaInputs }) {
    const group = assertGroup(rows);
    if (!cfNumber?.trim() || !COMMAND_UUID.test(operationId) || groupQuantity > 2147483647) {
      throw new TypeError("A CF number, operation UUID and valid group total are required.");
    }
    const cf = calculateCfChange(rows, groupQuantity);
    if (cf.prior === cf.committed && cf.delta !== 0) throw new Error("The installed CF command requires an active balance line.");
    const projected = rows.filter((row) => row.row_split_role === "CUSTOMER_SPLIT" || cf.openBalance > 0).map((row) => {
      const quantity2 = row.row_split_role === "CUSTOMER_SPLIT" ? row.sched_planned_qty : cf.openBalance;
      return projectedLine(row, { sched_planned_qty: quantity2 }, groupQuantity, { cf_number: cfNumber }, formulaInputs);
    });
    const args = cfArgs({ ...group, group_planned_qty: groupQuantity }, cfNumber, operationId);
    const scope2 = port.readScope();
    const api = createProdScheduleApi(port);
    return {
      rows: projected,
      delta: cf.delta,
      submit: (options) => {
        if (!scope2 || scope2 !== port.readScope()) throw new Error("The active staging access scope changed.");
        return submitCf(api, args, options);
      }
    };
  }

  // src/engine/prod-schedule-crew-gates.js
  function hasTimestamp(value) {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
  }
  function canFillReady(row) {
    return !row.retired_at && hasTimestamp(row.block_detailed_at) && Boolean(row.media_code && row.fertilizer_recipe);
  }
  function batchCanFillQueue(rows) {
    const ready = /* @__PURE__ */ new Map();
    const blocked = [];
    for (const row of rows) {
      if (!canFillReady(row)) {
        blocked.push(row);
        continue;
      }
      const key2 = JSON.stringify([row.media_code, row.fertilizer_recipe]);
      if (!ready.has(key2)) ready.set(key2, []);
      ready.get(key2).push(row);
    }
    return { ready, blocked };
  }

  // src/views/prod-schedule-row-editor.js
  function appendProdScheduleElement(parent, tag2, text3 = "") {
    const element2 = parent.ownerDocument.createElement(tag2);
    element2.textContent = text3;
    parent.append(element2);
    return element2;
  }
  var add = appendProdScheduleElement;
  function scheduleButton(parent, label) {
    const button3 = add(parent, "button", label);
    button3.type = "button";
    return button3;
  }
  function openScheduleDialog(parent, title, dispose = (dialog) => dialog.remove()) {
    const dialog = add(parent, "dialog");
    dialog.className = "staging-plant-health prod-schedule-permission-drawer";
    dialog.setAttribute("aria-label", title);
    add(dialog, "h3", title);
    const form = add(dialog, "form");
    const status = add(dialog, "p");
    status.setAttribute("role", "status");
    scheduleButton(dialog, "Close").onclick = () => dialog.close();
    dialog.addEventListener("close", () => dispose(dialog), { once: true });
    return { dialog, form, status };
  }
  function scheduleInput(parent, name, type, value, required = false) {
    const input2 = add(add(parent, "label", name), "input");
    input2.type = type;
    input2.value = value ?? "";
    input2.required = required;
    if (type === "number") input2.step = "any";
    return input2;
  }
  function finishScheduleSave(editor, unchanged) {
    if (!editor.dialog.open) return;
    editor.status.textContent = unchanged ? "Saved." : "Saved. Newer edits are still in this form.";
    if (unchanged) editor.dialog.close();
  }
  async function executeScheduleSave(state, values, submit) {
    const { current, save, editor, publish } = state;
    if (!current() || save.disabled) return;
    const key2 = JSON.stringify(values);
    if (state.operation?.key !== key2) state.operation = { key: key2, id: crypto.randomUUID() };
    const revision = state.revision;
    save.disabled = true;
    editor.status.textContent = "Saving\u2026";
    try {
      const receipt = await submit(state.operation.id);
      if (!current()) return;
      state.operation = null;
      publish(receipt);
      finishScheduleSave(editor, revision === state.revision);
    } catch (error) {
      if (editor.dialog.open && current()) editor.status.textContent = error.message;
    } finally {
      save.disabled = false;
    }
  }
  function createScheduleSave(editor, current, publish) {
    const save = add(editor.form, "button", "Save");
    save.type = "submit";
    const state = { editor, current, publish, save, revision: 0 };
    editor.form.addEventListener("input", () => {
      state.revision++;
    });
    return executeScheduleSave.bind(null, state);
  }
  function splitSummary(group) {
    const allocated = group.filter((line) => line.row_split_role === "CUSTOMER_SPLIT");
    const plan = projectScheduleCustomerSplit(group, allocated);
    const open = plan.lines.find((line) => line.row_split_role !== "CUSTOMER_SPLIT");
    return allocated.length + " customer splits \xB7 " + (open?.sched_planned_qty ?? 0) + " open units";
  }
  function crewSummary(row) {
    if (row.ncr_completed_at) return "NCR complete";
    if (row.post_spread_counted_at) return "NCR review";
    if (row.spread_at) return "Post-spread count";
    if (row.covered_at) return "Spread";
    if (row.winter_counted_at) return "Cover";
    if (row.bunch_completed_at) return "Winter count";
    if (row.planting_completed_at) return "Bunch";
    return batchCanFillQueue([row]).blocked.length ? "Can Fill requires block and recipe evidence" : "Ready for Can Fill";
  }
  function previewMetrics(row) {
    const formula = calculateScheduleFormulas(row);
    const costs = rollUpScheduleCosts(row);
    return [
      "Beds " + (formula.beds_required ?? row.beds_required ?? "\u2014"),
      "Media yd\xB3 " + (row.media_yds ?? "\u2014"),
      "Fertilizer lb " + (row.fert_lbs ?? "\u2014"),
      "Extended cost " + (costs.lot?.extended_cost ?? row.extended_crop_cost ?? "\u2014")
    ].join(" \xB7 ");
  }
  function paintCfPreview(output, row, group, quantity2) {
    try {
      if (row.retired_at) throw new Error("Retired schedule line.");
      if (group.reduce((sum, line) => sum + line.sched_planned_qty, 0) !== row.group_planned_qty) {
        throw new Error("Load the remaining lines to preview this planting group.");
      }
      const splits = splitSummary(group);
      const change = calculateCfChange(group, quantity2);
      const next = row.row_split_role === "CUSTOMER_SPLIT" ? row : {
        ...row,
        sched_planned_qty: change.openBalance,
        media_yds: null,
        fert_lbs: null,
        beds_required: null,
        extended_crop_cost: null
      };
      output.textContent = [
        splits,
        "CF change " + change.delta + " \xB7 " + change.openBalance + " open units after save",
        previewMetrics(quantity2 === row.group_planned_qty ? row : next)
      ].join(" | ");
    } catch (error) {
      output.textContent = previewMetrics(row) + " | " + error.message;
    }
  }
  function confirmScheduleCf(context, group, values, operationId) {
    const command3 = prepareScheduleCfEdit(context.port, group, { ...values, operationId });
    const previous = new Map(group.map((row) => [row.sched_line_id, row]));
    return command3.submit().then((receipt) => ({
      receipt,
      rows: command3.rows.map((row) => {
        const prior = previous.get(row.sched_line_id);
        const changed = prior.sched_planned_qty !== row.sched_planned_qty;
        return {
          ...prior,
          sched_planned_qty: row.sched_planned_qty,
          beds_required: changed ? row.beds_required : prior.beds_required,
          group_planned_qty: receipt.group_planned_qty,
          cf_number: receipt.cf_number
        };
      })
    }));
  }
  function editCf(editor, context, row, group, formula) {
    const cf = scheduleInput(editor.form, "CF number", "text", row.cf_number, true);
    const qty = scheduleInput(editor.form, "Group planned quantity", "number", row.group_planned_qty, true);
    qty.min = "1";
    qty.max = "2147483647";
    qty.step = "1";
    cf.maxLength = 120;
    const getGroup = context.groupFor ?? (() => group);
    const update = () => {
      const active = getGroup();
      const current = active.find((line) => line.sched_line_id === row.sched_line_id) ?? row;
      paintCfPreview(formula, current, active, qty.valueAsNumber);
    };
    qty.addEventListener("input", update);
    const submit = createScheduleSave(editor, context.current, ({ receipt, rows }) => context.confirmed(receipt, rows));
    editor.form.onsubmit = (event) => {
      event.preventDefault();
      const values = { cfNumber: cf.value.trim(), groupQuantity: qty.valueAsNumber };
      void submit(values, (operationId) => confirmScheduleCf(context, getGroup(), values, operationId));
    };
    return update;
  }
  function paintInlineSummary(editor, update, crew, row) {
    const { dialog } = editor;
    const paint2 = () => {
      if (!dialog.open || !dialog.isConnected) return;
      update();
      crew.textContent = "Crew gate \xB7 " + crewSummary(row);
    };
    const view = dialog.ownerDocument.defaultView;
    if (view?.requestAnimationFrame) view.requestAnimationFrame(paint2);
    else queueMicrotask(paint2);
  }
  function paintReadOnlyFormula(formula, row, group) {
    if (group.length) paintCfPreview(formula, row, group, row.group_planned_qty);
    else formula.textContent = previewMetrics(row);
  }
  function prepareInlineEditor(line, row) {
    line.parentElement.querySelector("[data-schedule-editor-row]")?.remove();
    const extension = line.ownerDocument.createElement("tr");
    extension.dataset.scheduleEditorRow = "";
    const cell = add(extension, "td");
    cell.colSpan = line.cells.length;
    const editor = openScheduleDialog(cell, (row.itemcode || "Schedule line") + " \xB7 " + row.sched_line_id, () => {
      extension.remove();
      line.querySelector("button")?.focus({ preventScroll: true });
    });
    editor.dialog.classList.add("prod-schedule-inline-editor");
    return { ...editor, extension };
  }
  async function confirmPlantingType(editor, context, type, id, buttons, status) {
    for (const button3 of buttons) button3.disabled = true;
    status.textContent = "Saving " + type + "\u2026";
    try {
      const receipt = await context.savePlantingType(type, id);
      if (context.current() && editor.dialog.isConnected) status.textContent = "Saved " + receipt.type + " by " + receipt.updatedBy;
    } catch (error) {
      if (!context.current() || !editor.dialog.isConnected) return;
      status.textContent = error.message;
      for (const button3 of buttons) button3.disabled = false;
    }
  }
  function mountTypeReview(editor, context, row) {
    if (resolvePlantingType(row).type || !context.savePlantingType || !context.canWrite || context.level !== "FULL_EDIT" || row.retired_at || row.block_detailed_at || row.planting_completed_at) return;
    const status = add(editor.dialog, "p", "Needs Type");
    status.setAttribute("role", "status");
    const buttons = ["LD", "S", "SS", "BR", "CO"].map((type) => {
      const button3 = scheduleButton(editor.dialog, "Set " + type);
      let id;
      button3.onclick = () => {
        void confirmPlantingType(editor, context, type, id ??= crypto.randomUUID(), buttons, status);
      };
      return button3;
    });
  }
  function openProdScheduleRowEditor(line, context, row, group) {
    if (!context.current() || context.level === "HIDDEN" || line.nextElementSibling?.hasAttribute("data-schedule-editor-row")) return;
    const editor = prepareInlineEditor(line, row);
    if (context.recording) mountPlantingRecorder(editor.dialog, row, context.recording);
    mountTypeReview(editor, context, row);
    const formula = add(editor.dialog, "p");
    const crew = add(editor.dialog, "p");
    const editable = context.level === "FULL_EDIT" && context.canWrite && row.planting_group_uid && !row.retired_at && !group.some((line2) => line2.retired_at || line2.block_detailed_at || line2.planting_completed_at);
    const update = editable ? editCf(editor, context, row, group, formula) : () => paintReadOnlyFormula(formula, row, group);
    if (!editable && context.level === "FULL_EDIT") add(editor.dialog, "p", "CF editing is unavailable for this line or account.");
    editor.dialog.open = true;
    line.after(editor.extension);
    paintInlineSummary(editor, update, crew, row);
  }

  // src/ui/prod-schedule-type-tabs.js
  var choices = [
    ["LD", "Liner Direct (LD)"],
    ["S", "Shift (S)"],
    ["SS", "Shovel Shift"],
    ["BR", "Bare Root (BR)"],
    ["CO", "Carryover (>)"],
    ["ALL", "All Plantings"],
    ["UNRESOLVED", "Needs Type"]
  ];
  var fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
  function plantingTypeCounts(rows) {
    const counts = new Map(choices.map(([type]) => [type, { lines: 0, beds: 0, unknownBeds: 0 }]));
    for (const row of rows) {
      for (const type of [row.plantingType, "ALL"]) {
        const value = counts.get(type);
        value.lines++;
        if (row.beds == null) value.unknownBeds++;
        else value.beds += row.beds;
      }
    }
    return counts;
  }
  function mountPlantingTypeTabs(host, select) {
    const nav = host.ownerDocument.createElement("nav");
    nav.setAttribute("aria-label", "Planting type views");
    nav.className = "prod-schedule-type-tabs";
    host.append(nav);
    const buttons = choices.map(([type, label]) => {
      const button3 = nav.ownerDocument.createElement("button");
      button3.type = "button";
      button3.dataset.plantingType = type;
      button3.hidden = type === "UNRESOLVED";
      button3.textContent = label;
      button3.onclick = () => select(type);
      nav.append(button3);
      return { type, label, button: button3 };
    });
    return (counts, active) => {
      for (const { type, label, button: button3 } of buttons) {
        const value = counts.get(type);
        button3.hidden = type === "UNRESOLVED" && !value.lines;
        button3.setAttribute("aria-pressed", String(type === active));
        const title = type === "UNRESOLVED" ? label + " (" + value.lines + ")" : label;
        const beds = fmt.format(value.beds) + " beds" + (value.unknownBeds ? " + unmeasured" : "");
        button3.textContent = title + " \xB7 " + fmt.format(value.lines) + " rows \xB7 " + beds;
      }
    };
  }
  function paintSeasonLots(state) {
    const control = state.controls.season;
    const options = control.ownerDocument.createDocumentFragment();
    appendProdScheduleElement(options, "option", "All seasons / lots").value = "";
    for (const lot of state.index.seasonLots) appendProdScheduleElement(options, "option", lot).value = lot;
    control.replaceChildren(options);
    control.value = state.selection.seasonLot;
  }
  function refreshTypeIndex(state) {
    const scoped = state.type === "ALL" ? null : state.fullIndex.rows.filter((row) => row.plantingType === state.type);
    state.index = scoped ? createProdScheduleDrillIndex(scoped.map((row) => row.raw)) : state.fullIndex;
    state.paintTypes(state.counts, state.type);
  }
  function chooseType(state, type, navigate) {
    if (!state.fullIndex || !state.context.current() || type === state.type) return;
    state.type = type;
    refreshTypeIndex(state);
    state.selection = { ...state.selection, search: "", seasonLot: "", perspective: "to", mode: "common" };
    state.controls.search.value = "";
    paintSeasonLots(state);
    state.planting.rows(state.rows, true, type);
    navigate(state);
  }
  function showDates(state, labels3, card2, go2) {
    appendProdScheduleElement(state.body, "h3", "CSV Planting Date");
    const grid = appendProdScheduleElement(state.body, "div");
    grid.className = "prod-planting-grid";
    state.list = grid;
    const selected = state.selectedType;
    const days = [...state.days.values()].filter((day) => !selected || day[selected].length);
    hydrateFullList(grid, days, (parent, day) => {
      const lines = selected ? day[selected] : Object.keys(labels3).flatMap((type) => day[type]);
      const beds = lines.reduce((sum, { demand }) => sum + (demand.cpb > 0 ? demand.quantity / demand.cpb : 0), 0);
      const unmeasured = lines.some(({ demand }) => !(demand.cpb > 0));
      const caption = lines.length + " rows \xB7 " + fmt.format(beds) + " beds" + (unmeasured ? " + unmeasured" : "");
      card2(parent, day.key, caption, () => go2(state, { day: day.key, type: selected }));
    });
  }
  function showTypes(state, day, labels3, card2, go2) {
    appendProdScheduleElement(state.body, "h3", day.key + " \xB7 Planting Type");
    const grid = appendProdScheduleElement(state.body, "div");
    grid.className = "prod-planting-grid";
    for (const type of Object.keys(labels3)) {
      if (!day[type].length) continue;
      card2(grid, labels3[type] + " (" + day[type].length + ")", "", () => go2(state, { type }));
    }
  }

  // src/views/prod-schedule-drill-cards.js
  var schedulePerspectives = { to: "Shift To Contsize", from: "Shift From Contsize" };
  var scheduleDrillModes = { common: "Common Name", block: "Block / Location" };
  var unitsFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  var scheduleRowHeaders = ["Itemcode", "Common Name", "Block", "Lot / SY", "Container flow", "SCH Total", "Beds / CPB", "CF#", "Target Plant Date", "Status / Progress", "Planting"];
  function scheduleNumber(value) {
    return value == null ? "\u2014" : unitsFormat.format(value);
  }
  function mountToggle(parent, label, choices2, select) {
    const group = appendProdScheduleElement(parent, "div");
    group.className = "prod-schedule-toggle";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    return new Map(Object.entries(choices2).map(([key2, title]) => {
      const button3 = scheduleButton(group, title);
      button3.onclick = () => select(key2);
      return [key2, button3];
    }));
  }
  function textNode(parent, value = "") {
    return parent.appendChild(parent.ownerDocument.createTextNode(value));
  }
  function paintText(node, value) {
    if (node.data !== value) node.data = value;
  }
  function paintAttribute(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }
  function mountScheduleDrillControls(parent, actions) {
    const strip = appendProdScheduleElement(parent, "div");
    strip.className = "prod-schedule-drill-controls";
    const perspective = mountToggle(strip, "Container perspective", schedulePerspectives, actions.perspective);
    const mode = mountToggle(strip, "Drill mode", scheduleDrillModes, actions.mode);
    const filters2 = appendProdScheduleElement(strip, "div");
    filters2.className = "prod-schedule-toolbar";
    const search = appendProdScheduleElement(appendProdScheduleElement(filters2, "label", "Search schedule"), "input");
    search.type = "search";
    search.oninput = () => actions.search(search.value);
    const season = appendProdScheduleElement(appendProdScheduleElement(filters2, "label", "Season / Lot"), "select");
    appendProdScheduleElement(season, "option", "All seasons / lots").value = "";
    season.onchange = () => actions.seasonLot(season.value);
    const breadcrumb = appendProdScheduleElement(strip, "nav");
    breadcrumb.className = "prod-schedule-breadcrumbs";
    breadcrumb.setAttribute("aria-label", "Schedule breadcrumb");
    const crumbs = Array.from({ length: 5 }, () => textNode(scheduleButton(breadcrumb, "")));
    const back = scheduleButton(strip, "Back one schedule level");
    back.hidden = true;
    back.onclick = actions.back;
    return { perspective, mode, search, season, crumbs, back };
  }
  function paintPressed(choices2, selected) {
    for (const [value, button3] of choices2) paintAttribute(button3, "aria-pressed", String(value === selected));
  }
  function paintBreadcrumb(text3, crumb, current) {
    const button3 = text3.parentElement;
    button3.toggleAttribute("hidden", !crumb);
    paintText(text3, crumb?.[0] ?? "");
    button3.onclick = crumb?.[1] ?? null;
    button3.toggleAttribute("disabled", !button3.onclick);
    if (current) paintAttribute(button3, "aria-current", "step");
    else button3.removeAttribute("aria-current");
  }
  function paintScheduleDrillControls(controls, selection, navigation) {
    controls.perspective.get("to").parentElement.hidden = !navigation.shifts;
    paintPressed(controls.perspective, selection.perspective);
    paintPressed(controls.mode, selection.mode);
    const labels3 = [
      [navigation.farm, navigation.home],
      ...navigation.shifts ? [[schedulePerspectives[selection.perspective], navigation.groups]] : [],
      [scheduleDrillModes[selection.mode], navigation.groups]
    ];
    if (selection.group) labels3.push([selection.groupLabel, navigation.sizes]);
    if (selection.level === "ROW_LIST") labels3.push([selection.sizeLabel]);
    controls.crumbs.forEach((button3, index) => paintBreadcrumb(button3, labels3[index], index === labels3.length - 1));
    controls.back.toggleAttribute("data-module-back", navigation.active && selection.level !== "GROUP_LIST");
  }
  function mountCardMetrics(button3) {
    const metrics2 = appendProdScheduleElement(button3, "span");
    metrics2.className = "prod-schedule-card-metrics";
    return ["SCH TOTAL", "BEDS", "LINES"].map((label) => {
      const metric2 = appendProdScheduleElement(metrics2, "span");
      appendProdScheduleElement(metric2, "span", label);
      return textNode(appendProdScheduleElement(metric2, "strong"));
    });
  }
  function mountCardFlows(button3) {
    const container2 = appendProdScheduleElement(button3, "span");
    container2.className = "prod-schedule-card-flows";
    const label = textNode(appendProdScheduleElement(container2, "span"));
    const chips = Array.from({ length: 4 }, () => {
      const chip = appendProdScheduleElement(container2, "span");
      chip.className = "prod-schedule-flow";
      return textNode(chip);
    });
    const overflow = textNode(appendProdScheduleElement(container2, "span"));
    return { container: container2, label, chips, overflow };
  }
  function mountCardSlot(parent) {
    const button3 = scheduleButton(parent, "");
    button3.className = "prod-schedule-drill-card";
    deferCardLayout(button3);
    const identity = appendProdScheduleElement(button3, "span");
    identity.className = "prod-schedule-card-identity";
    const title = appendProdScheduleElement(identity, "strong");
    title.className = "prod-schedule-card-title";
    return { button: button3, title: textNode(title), flows: mountCardFlows(identity), metrics: mountCardMetrics(button3) };
  }
  function paintFlowText(node, value) {
    node.parentElement.toggleAttribute("hidden", !value);
    paintText(node, value || "");
  }
  function paintCardFlows({ container: container2, label, chips, overflow }, values, prefix) {
    container2.toggleAttribute("hidden", !values.length);
    paintText(label, prefix);
    chips.forEach((chip, index) => paintFlowText(chip, values[index]));
    paintFlowText(overflow, values.length > chips.length ? "+" + (values.length - chips.length) + " more" : "");
  }
  function paintCardSlot(slot, entry, { level, select }) {
    const { button: button3 } = slot;
    button3.onclick = () => select(entry);
    if (button3.dataset.scheduleCard !== level) button3.dataset.scheduleCard = level;
    paintAttribute(button3, "aria-label", entry.label);
    const metrics2 = [entry.units, entry.beds, entry.lines].map(scheduleNumber);
    paintAttribute(button3, "aria-description", [
      metrics2[0] + " scheduled units",
      metrics2[1] + " beds",
      metrics2[2] + " lines",
      ...entry.flows
    ].join(", "));
    paintText(slot.title, entry.label);
    slot.metrics.forEach((metric2, index) => paintText(metric2, metrics2[index]));
    paintCardFlows(slot.flows, entry.badges, "Planting details");
  }
  function appendScheduleCard(parent, entry, options) {
    paintCardSlot(mountCardSlot(parent), entry, options);
  }
  function followScheduleDrillFocus(root, origin) {
    if (!origin?.matches(".prod-schedule-drill-card")) return;
    const document2 = root.ownerDocument;
    document2.defaultView?.requestAnimationFrame?.(() => {
      if (!root.isConnected || root.closest(".hidden,[hidden]") || document2.activeElement !== origin && document2.activeElement !== document2.body || origin.isConnected && !origin.closest("[hidden]")) return;
      const target = root.querySelector(".prod-schedule-drill-grid:not([hidden]) [data-schedule-card],.prod-schedule-row-list:not([hidden]) [data-sched-line-id] button");
      target?.focus({ preventScroll: true });
    });
  }
  function createScheduleTable(parent, titles) {
    const scroller = appendProdScheduleElement(parent, "div");
    scroller.className = "prod-schedule-scroll";
    const table = appendProdScheduleElement(scroller, "table");
    const headers = appendProdScheduleElement(appendProdScheduleElement(table, "thead"), "tr");
    for (const title of titles) appendProdScheduleElement(headers, "th", title).scope = "col";
    return appendProdScheduleElement(table, "tbody");
  }
  function paintFlowCell(cell, row) {
    cell.className = "prod-schedule-row-flow";
    appendProdScheduleElement(cell, "span", plantingBadge(row)).className = "prod-schedule-flow";
    if (row.forShift) appendProdScheduleElement(cell, "span", scheduleShiftStockBadge).className = "prod-schedule-flow";
    if (row.plantingType === "LD") {
      const meta = row.raw.source_metadata ?? {};
      const inputs = [meta.cuttings && meta.cuttings + " Cut", meta.liners_per && meta.liners_per + " Liners / pot"];
      appendProdScheduleElement(cell, "span", inputs.filter(Boolean).join(" \xD7 ") || row.raw.source_cont_or_cell || "Liner");
    }
  }
  function paintScheduleLineMetrics(line, row) {
    line.cells[5].textContent = scheduleNumber(row.units);
    line.cells[6].textContent = scheduleNumber(row.beds) + " / " + scheduleNumber(row.cpb);
    line.cells[7].textContent = row.raw.cf_number || "\u2014";
  }
  function appendScheduleLine(parent, row, open) {
    const line = appendProdScheduleElement(parent, "tr");
    line.dataset.schedLineId = row.id;
    const item = scheduleButton(appendProdScheduleElement(line, "td"), row.raw.itemcode || row.id);
    item.title = "Open schedule line " + row.id;
    line.onclick = () => open(line, row);
    for (const label of scheduleRowHeaders.slice(1)) appendProdScheduleElement(line, "td").dataset.label = label;
    const [, common, block, lot, flow] = line.cells;
    common.textContent = row.commonName;
    block.textContent = row.block;
    lot.textContent = row.seasonLot || "\u2014";
    paintFlowCell(flow, row);
    line.cells[8].textContent = row.raw.target_plant_date || "Unscheduled";
    plantingLabel(line.cells[9], row.raw);
    if (row.raw.schedule_row_id) scheduleButton(line.cells[10], row.raw.planting_complete ? "History" : "+ Plant");
    paintScheduleLineMetrics(line, row);
  }
  function mountScheduleModeTabs(root, changed) {
    const nav = appendProdScheduleElement(root, "nav");
    nav.setAttribute("aria-label", "Production Schedule mode");
    const drillTab = scheduleButton(nav, "Contsize Drill-Down");
    const plantingTab = scheduleButton(nav, "Planting & Block Prep");
    const upcomingTab = scheduleButton(nav, "Upcoming Plantings");
    const upcoming = appendProdScheduleElement(root, "section");
    upcoming.hidden = true;
    const drill = appendProdScheduleElement(root, "div");
    const panel = appendProdScheduleElement(root, "section");
    panel.className = "prod-planting-ops";
    panel.hidden = true;
    drillTab.setAttribute("aria-pressed", "true");
    plantingTab.setAttribute("aria-pressed", "false");
    const select = (active) => {
      upcoming.hidden = active !== "upcoming";
      upcomingTab.setAttribute("aria-pressed", String(!upcoming.hidden));
      drill.hidden = !!active;
      panel.hidden = active !== true;
      drillTab.setAttribute("aria-pressed", String(!active));
      plantingTab.setAttribute("aria-pressed", String(active === true));
      changed(active);
    };
    drillTab.onclick = () => select(false);
    plantingTab.onclick = () => select(true);
    upcomingTab.onclick = () => select("upcoming");
    return { drill, panel, upcoming };
  }

  // src/views/prod-schedule-block-pipeline.js
  var steps = ["CLEAR_BLOCK", "CONSOLIDATE", "DETAIL_BLOCK", "CAN_FILL", "PLANTED"];
  var labels = ["Mark Block Clear", "Mark Consolidation Complete", "Mark Block Detailed", "Mark Cans Filled", "Mark Planted"];
  var number = new Intl.NumberFormat(void 0, { maximumFractionDigits: 2 });
  function plantingDemand(row, plantingType, farmCode) {
    const m = row.source_metadata ?? {};
    return {
      id: row.sched_line_id,
      farmCode,
      itemcode: row.itemcode,
      plantingType,
      source: row.source ?? m.source,
      block: normalizeBlock(row.locationcode),
      quantity: row.sched_planned_qty,
      cpb: row.cpb ?? m.cpb,
      exposure: m.shade_exposure,
      waterUse: m.water_use,
      waterType: m.water_type,
      historicalBlockFallback: m.historical_block_fallback,
      historicalBlockYear: m.historical_block_year,
      plantGroupCode: row.planting_group_code,
      varietyCode: m.variety,
      contsize: row.contsize ?? m.size,
      mediaType: m.media_type,
      fertilizerType: m.fertilizer_type,
      fertilizerRate: row.fert_lbs_per_yd ?? m.fertilizer_rate,
      mediaYards: row.media_yds ?? m.media_yards,
      fertilizerTotal: row.fert_lbs ?? m.fertilizer_total,
      containerColor: m.container_color,
      bedsPerSection: m.detail_sections,
      shiftFromContsize: row.donor_contsize ?? m.shift_from_contsize,
      shiftFromItemcode: row.shift_from_itemcode,
      shiftFromSaleYear: m.sale_year,
      linerSpec: row.liner_qty || row.source_cont_or_cell,
      bareRootSpec: plantingType === "BR" ? row.source_cont_or_cell || m.source_size || m.source : null,
      cuttingSpec: row.cuttings_qty || m.cuttings,
      tagSpec: m.tag_spec,
      stakeSpec: m.stake_spec
    };
  }
  function describeLot(row) {
    return [
      row.itemcode,
      row.locationcode,
      row.saleYear ?? "Sale year unverified",
      row.ptronhand == null ? "Quantity unverified" : number.format(row.ptronhand) + " on hand"
    ].join(" \xB7 ");
  }
  function hydroByItem(rows) {
    const mapped = /* @__PURE__ */ new Map();
    for (const { demand: row } of rows) {
      if (!row.waterUse || !row.exposure || !row.itemcode) continue;
      const signals = { waterUse: row.waterUse, exposure: row.exposure, waterType: row.waterType };
      const previous = mapped.get(row.itemcode);
      if (previous === void 0) mapped.set(row.itemcode, signals);
      else if (JSON.stringify(previous) !== JSON.stringify(signals)) mapped.set(row.itemcode, null);
    }
    return mapped;
  }
  function decorateLots(lots, target, profiles, allLines) {
    const hydro = hydroByItem(allLines);
    return lots.map((lot) => {
      const block = normalizeBlock(lot.block);
      const site = profiles.get(block);
      const requirements = block === target ? hydro.get(lot.itemcode) : site;
      return {
        ...lot,
        block,
        waterUse: lot.waterUse ?? requirements?.waterUse,
        waterType: lot.waterType ?? requirements?.waterType,
        exposure: lot.exposure ?? requirements?.exposure,
        reserved: Boolean(lot.reserved || block !== target && site?.reserved)
      };
    });
  }
  async function loadPlantingLots(api, farm, block, demand, signal) {
    const [, alpha, blockNo] = /^([A-Z]+)(\d+[A-Z]?)$/.exec(block) ?? [];
    if (!alpha) return [];
    const options = { signal };
    const local = await api.readPlantingInventory(farm, { alpha, number: blockNo }, options);
    const items = [...new Set([...local.map((row) => row.itemcode), ...demand.map((row) => row.shiftFromItemcode)].filter(Boolean))];
    const byId = new Map(local.map((row) => [row.uniqueId, row]));
    for (let start = 0; start < items.length; start += 20) {
      const matching = await api.readPlantingInventory(farm, { items: items.slice(start, start + 20) }, options);
      for (const row of matching) byId.set(row.uniqueId, row);
    }
    return [...byId.values()];
  }
  function stageCard(board, title) {
    const card2 = appendProdScheduleElement(board, "section");
    card2.className = "prod-planting-stage";
    appendProdScheduleElement(card2, "h4", title);
    return card2;
  }
  function list(parent, items, empty) {
    if (!items.length) return appendProdScheduleElement(parent, "p", empty);
    const root = appendProdScheduleElement(parent, "ul");
    for (const item of items) appendProdScheduleElement(root, "li", item);
    return root;
  }
  function clearAndConsolidate(card2, state, plan) {
    const local = state.lots.filter((row) => normalizeBlock(row.block) === state.block);
    list(card2, local.map(describeLot), state.profile?.ptronhand === 0 ? "No crop on hand." : "Live crop rows unavailable.");
    const moves = plan?.stages[1].moves ?? [];
    list(card2, moves.map((move) => move.itemcode + " \xB7 SY " + move.saleYear + " \xB7 " + move.units + " from " + move.fromLocation + " \u2192 " + move.toLocation), plan?.stages[1].ok ? "No consolidation required." : "Whole-group destination or capacity evidence is incomplete.");
    const blocked = plan?.stages[1].blocked?.length;
    if (blocked) appendProdScheduleElement(card2, "p", blocked + " source groups still need a verified destination.");
    const history2 = (state.profile?.observedMoves ?? []).slice(-5);
    if (history2.length) {
      const details = appendProdScheduleElement(card2, "details");
      appendProdScheduleElement(details, "summary", "Recent inferred DriveAround moves");
      list(details, history2.map((move) => move.itemcode + " \xB7 SY " + move.saleYear + " \xB7 " + move.fromLocation + " \u2192 " + move.toLocation), "");
    }
  }
  function detailBlock(card2, plan) {
    const detail = plan?.stages[2];
    appendProdScheduleElement(card2, "p", detail?.totalBeds == null ? "Required beds need verified CPB for every line." : number.format(detail.totalBeds) + " beds \xB7 Ground, poly and irrigation");
    list(card2, (detail?.detail ?? []).filter((row) => row.bedsPerSection > 0).map((row) => row.id + " \xB7 5B/SEC " + number.format(row.bedsPerSection)), "5B/SEC is unavailable for this block.");
  }
  function recipeLine(batch) {
    const sizes = batch.containers.map((row) => [row.cans, row.contsize, row.color].filter(Boolean).join(" "));
    return [
      batch.mediaType + " \xB7 " + number.format(batch.mediaYards) + " yd\xB3",
      batch.fertilizerType,
      number.format(batch.fertilizerRate) + " lb/yd\xB3",
      number.format(batch.fertilizerTotal) + " lb total",
      sizes.join(", ")
    ].join(" \xB7 ");
  }
  function canFill(card2, plan) {
    const fill = plan?.stages[3];
    list(card2, (fill?.batches ?? []).map(recipeLine), "No complete media and fertilizer recipe.");
    if (fill?.unresolved.length) appendProdScheduleElement(card2, "p", fill.unresolved.length + " lines need verified recipe or quantity evidence.");
  }
  function showMaterial(row, type, source) {
    if (type === "S" || type === "SS") return list(row, (source?.shifters ?? []).map((lot) => lot.locationcode + " \xB7 " + lot.lotcode + " \xB7 " + number.format(lot.units)), "No verified .Y shifter.");
    if (type === "BR") return appendProdScheduleElement(row, "p", source?.bareRoot || "Verify bare-root stock");
    if (type === "LD") appendProdScheduleElement(row, "p", [
      source?.liner && "Liners " + source.liner,
      source?.cutting && "Cuttings " + source.cutting,
      source?.tag && "Tag " + source.tag,
      source?.stake && "Stake " + source.stake
    ].filter(Boolean).join(" \xB7 ") || "Liner and tag specs unavailable.");
  }
  function sourceAndPlant(card2, state, plan) {
    const sources = new Map((plan?.stages[4].rows ?? []).map((row) => [row.id, row]));
    for (const line of state.lines) {
      const source = sources.get(line.demand.id);
      const row = appendProdScheduleElement(card2, "div");
      appendProdScheduleElement(row, "p", [line.name, line.type, source?.ready ? "Source available" : "Verify planting source"].filter(Boolean).join(" \xB7 "));
      showMaterial(row, line.type, source);
      scheduleButton(row, "CF# / quantity").onclick = () => state.openRow(row, line);
    }
  }
  function mountStageActions(card2, state, index, blocked = false) {
    const button3 = scheduleButton(card2, labels[index]);
    const next = steps.indexOf(state.profile?.stage) + 1;
    button3.disabled = !state.editable || !state.profile || blocked || next !== index || state.purityBlocked;
    if (index < next) button3.textContent = labels[index].replace(/^Mark /, "") + " \u2713";
    button3.onclick = () => {
      void state.advance(index, button3);
    };
  }
  function paintBlockPipeline(board, state) {
    board.replaceChildren();
    appendProdScheduleElement(board, "h3", "Block " + state.block);
    const purity = new Set(state.blockLines.map((line) => line.type).filter(Boolean));
    const mixed = purity.size > 1;
    const unknown = state.blockLines.some((line) => !line.type || line.type === "?");
    state = { ...state, purityBlocked: mixed || unknown || purity.has("CO") };
    if (mixed || unknown) appendProdScheduleElement(board, "p", mixed ? "Purity warning \xB7 Mixed planting types: " + [...purity].join(", ") : "Purity warning \xB7 This block contains rows that need a planting type.").setAttribute("role", "alert");
    const target = state.profile;
    const lots = decorateLots(state.lots, state.block, state.profiles, state.allLines);
    const plan = target && buildPlantingExecutionPlan(state.lines.map((line) => line.demand), target, [...state.profiles.values()], lots);
    const clear = stageCard(board, "1. Clear Block & Consolidate Live Inventory");
    clearAndConsolidate(clear, state, plan);
    mountStageActions(clear, state, 0, !plan?.stages[0].ok);
    mountStageActions(clear, state, 1, !plan?.stages[1].ok);
    const detail = stageCard(board, "2. Detail Block");
    detailBlock(detail, plan);
    mountStageActions(detail, state, 2, plan?.stages[2].totalBeds == null);
    const fill = stageCard(board, "3. Can Fill \xB7 Media + Fertilizer");
    canFill(fill, plan);
    mountStageActions(fill, state, 3, !plan?.stages[3].batches.length || !!plan.stages[3].unresolved.length);
    const material = { LD: "Liners", BR: "Bare Root", SS: "Shovel Shifters", S: "Shifters", CO: "Carryover" };
    appendProdScheduleElement(stageCard(board, "4. Stage " + (material[state.lines[0]?.type] || "Source")), "p", "Check the exact source lots or liner, cutting, stake and tag requirements below.");
    const plant = stageCard(board, "5. Plant");
    sourceAndPlant(plant, state, plan);
    mountStageActions(plant, state, 4, mixed || unknown || !plan?.stages[4].rows.length || plan.stages[4].rows.some((row) => !row.ready));
  }
  function matchingCandidates(lines, profiles, lots) {
    const [first] = lines;
    if (!first || !lines.every((line) => line.persisted && line.type === first.type)) return [];
    const { waterUse, waterType, exposure } = first.demand;
    if (!lines.every(({ demand }) => demand.waterUse === waterUse && demand.waterType === waterType && demand.exposure === exposure && Number(demand.cpb) > 0)) return [];
    const beds = lines.reduce((total, { demand }) => total + Number(demand.quantity) / Number(demand.cpb), 0);
    return recommendPlantingBlocks({ ...first.demand, quantity: beds, cpb: 1 }, profiles, lots);
  }
  function paintCandidates(root, options) {
    const { profiles, selected, action, editable, preferred, lots } = options;
    root.replaceChildren();
    const chosen = [...selected.values()];
    const evidence = decorateLots(lots, preferred, profiles, chosen);
    const candidates = matchingCandidates(chosen, [...profiles.values()], evidence);
    const shortlist = preferred ? candidates.filter((candidate) => candidate.block.block === preferred) : candidates.slice(0, 8);
    for (const { block, bedsAvailable, beds } of shortlist) {
      const button3 = scheduleButton(root, "Assign to " + block.block);
      const open = block.openBeds != null && Number(block.openBeds) >= beds;
      button3.disabled = !editable || !open;
      button3.title = open ? number.format(bedsAvailable) + " beds available" : "Complete consolidation before assigning this block.";
      button3.onclick = () => {
        void action(block.block, chosen, button3);
      };
    }
    if (!shortlist.length) appendProdScheduleElement(root, "p", chosen.length ? "No pure, compatible block with verified capacity." : "Select schedule rows to rank blocks.");
  }
  function assignmentGroup(line) {
    return [line.type, line.demand.waterUse ?? "Water unverified", line.demand.exposure ?? "Exposure unverified"].join(" \xB7 ");
  }
  function mountAssignmentLine(parent, line, options, selected, changed, editorHost) {
    const label = appendProdScheduleElement(parent, "label", line.name + " \xB7 " + line.row.itemcode);
    const input2 = appendProdScheduleElement(label, "input");
    input2.type = "checkbox";
    input2.disabled = !line.persisted || !options.editable;
    input2.onchange = () => {
      if (input2.checked && selected.size < 100) selected.set(line.demand.id, line);
      else {
        input2.checked = false;
        selected.delete(line.demand.id);
      }
      changed();
    };
    scheduleButton(label, "Edit line").onclick = () => options.openRow(editorHost, line);
  }
  function mountAssignmentGroup(panel, group, rows, options, selected, changed) {
    const details = appendProdScheduleElement(stageCard(panel, group), "details");
    appendProdScheduleElement(details, "summary", rows.length + " schedule rows");
    const list2 = appendProdScheduleElement(details, "div");
    const draw = (host, line) => mountAssignmentLine(host, line, options, selected, changed, details);
    details.ontoggle = () => {
      if (details.open && !list2.hasChildNodes()) hydrateFullList(list2, rows, draw);
    };
  }
  function mountBlockAssignment(panel, options) {
    const selected = /* @__PURE__ */ new Map();
    const candidates = appendProdScheduleElement(panel, "div");
    const changed = () => paintCandidates(candidates, { ...options, selected });
    for (const [group, rows] of Map.groupBy(options.lines, assignmentGroup)) {
      mountAssignmentGroup(panel, group, rows, options, selected, changed);
    }
    changed();
  }
  function openPipelineScheduleLine(parent, line, rows, open) {
    parent.querySelector("[data-planting-editor]")?.remove();
    const row = rows.find((candidate) => candidate.id === line.demand.id);
    if (!row) return;
    const holder = appendProdScheduleElement(parent, "div");
    holder.dataset.plantingEditor = "";
    const body = createScheduleTable(holder, scheduleRowHeaders);
    appendScheduleLine(body, row, open);
    open(body.firstElementChild, row);
  }

  // src/views/prod-schedule-planting-ops-view.js
  var labels2 = { S: "S \u2014 Shift", LD: "LD \u2014 Liner Direct", SS: "Shovel Shift", BR: "Bare Root (BR)", CO: "Carryover (>)", "?": "Needs Type" };
  var nextStages = ["CLEAR_BLOCK", "CONSOLIDATE", "DETAIL_BLOCK", "CAN_FILL", "PLANTED"];
  var months = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
  function plantingDate(row) {
    const meta = row.source_metadata ?? {};
    const date = row.target_plant_date || meta.csv_planting_date;
    const window = meta.csv_planting_window;
    const label = date || window && [window.year, window.month, window.week && "Week " + window.week].filter(Boolean).join(" ");
    const month = Number(window?.month) || months.indexOf(String(window?.month).slice(0, 3).toUpperCase()) + 1 || 99;
    const rank = label ? [window?.year, String(month).padStart(2, "0"), String(Number(window?.week) || 0).padStart(2, "0")].join("-") : "~";
    return { key: label || "Unscheduled Date", sort: date || rank };
  }
  function buildDays(rows, farm) {
    const days = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const { key: key2, sort } = plantingDate(row);
      const type = resolvePlantingType(row).type ?? "?";
      const demand = plantingDemand(row, type === "?" ? null : type, farm);
      const day = days.get(key2) ?? { key: key2, sort, S: [], LD: [], SS: [], BR: [], CO: [], "?": [] };
      const name = row.common_name || row.source_metadata?.common_name || row.itemcode;
      day[type].push({ row, demand, type, name, persisted: Boolean(row.source_metadata?.planting_type) });
      days.set(key2, day);
    }
    return new Map([...days].sort(([, a], [, b]) => a.sort.localeCompare(b.sort)));
  }
  function card(parent, label, note, action) {
    const button3 = scheduleButton(parent, label);
    button3.className = "prod-planting-card";
    deferCardLayout(button3);
    if (note) appendProdScheduleElement(button3, "span", note);
    button3.onclick = action;
    return button3;
  }
  function displayBlock(code) {
    return code.replace(/^([A-Z]+)(\d)/, "$1.$2");
  }
  function showBlockMatches(state, root, query) {
    root.replaceChildren();
    const lines = dayLines(state);
    const needle = query.trim().toUpperCase();
    const blockQuery = normalizeBlock(needle);
    const filtered = lines.filter((line) => !needle || line.demand.block === blockQuery || [line.name, line.row.itemcode, line.demand.block].some((value) => String(value ?? "").toUpperCase().includes(needle)));
    const groups = Map.groupBy(filtered, (line) => line.demand.block);
    const unassigned = groups.get(null) ?? [];
    if (unassigned.length) card(
      root,
      "Needs Block Assignment (" + unassigned.length + ")",
      labels2[state.route.type],
      () => go(state, { assignment: true, search: needle })
    );
    const entries = [...groups].filter(([block]) => block).sort(([a], [b]) => a.localeCompare(b, void 0, { numeric: true }));
    if (blockQuery && !groups.has(blockQuery) && state.profiles.has(blockQuery)) {
      card(
        root,
        "Preview Block " + displayBlock(blockQuery),
        "Live inventory and consolidation",
        () => go(state, { block: blockQuery, preview: true })
      );
      card(
        root,
        "Assign rows to " + displayBlock(blockQuery),
        "No scheduled rows in this selection",
        () => go(state, { assignment: true, preferred: blockQuery })
      );
    }
    if (!filtered.length && !state.profiles.has(blockQuery)) appendProdScheduleElement(root, "p", "No matching schedule rows.");
    hydrateFullList(root, entries, (parent, [block, rows]) => card(
      parent,
      displayBlock(block),
      rows.length + " lines",
      () => go(state, { block })
    ), { append: true });
  }
  function showBlocks(state) {
    appendProdScheduleElement(state.body, "h3", state.route.day + " \xB7 " + labels2[state.route.type]);
    const search = appendProdScheduleElement(state.body, "input");
    search.type = "search";
    search.placeholder = "Search block, crop, or item code";
    search.setAttribute("aria-label", search.placeholder);
    const grid = appendProdScheduleElement(state.body, "div");
    grid.className = "prod-planting-grid";
    state.list = grid;
    const paint2 = () => showBlockMatches(state, grid, search.value);
    search.oninput = paint2;
    search.value = state.route.search ?? "";
    paint2();
    void loadProfiles(state).then(() => {
      if (grid.isConnected && state.active) paint2();
    });
  }
  function dayLines(state) {
    return state.days.get(state.route.day)?.[state.route.type] ?? [];
  }
  function go(state, patch) {
    state.history.push(state.route);
    state.route = { ...state.route, ...patch };
    paint(state);
  }
  async function profilePages(state) {
    const profiles = /* @__PURE__ */ new Map();
    let p_after;
    for (let page = 0; page < 25; page++) {
      const args = p_after ? { p_farm: state.context.farm, p_after } : { p_farm: state.context.farm };
      const rows = await state.api.readPlantingBlocks(args, { signal: state.signal });
      for (const row of rows) {
        const key2 = normalizeBlock(row.block);
        if (!key2 || row.farmCode !== state.context.farmLabel || profiles.has(key2)) throw new Error("Invalid block profile page.");
        profiles.set(key2, { ...row, block: key2 });
      }
      if (rows.length < 25) return profiles;
      p_after = rows.at(-1).block;
    }
    throw new Error("Block profile page limit reached.");
  }
  function loadProfiles(state) {
    if (!state.profileFlight) state.profileFlight = profilePages(state).then((profiles) => {
      if (state.context.current()) state.profiles = profiles;
    }).catch((error) => {
      if (state.context.current()) state.status.textContent = error.message;
      state.profileFlight = null;
    });
    return state.profileFlight;
  }
  function canWrite(state) {
    return state.context.level === "FULL_EDIT" && state.context.canWrite;
  }
  async function command2(state, args, button3, invoke, accept) {
    if (state.pending || !state.context.current()) return;
    const key2 = JSON.stringify(args);
    const id = state.commands.get(key2) ?? crypto.randomUUID();
    state.commands.set(key2, id);
    state.pending = true;
    button3.disabled = true;
    const label = button3.textContent;
    button3.textContent = "Saving\u2026";
    try {
      const receipt = await invoke({ ...args, p_farm: state.context.farm, p_client_op_id: id }, { signal: state.signal });
      if (state.context.current()) accept(receipt);
      state.commands.delete(key2);
    } catch (error) {
      if (state.context.current()) state.status.textContent = error.message;
      button3.textContent = label;
      button3.disabled = false;
    } finally {
      state.pending = false;
    }
  }
  function showAssignment(state) {
    appendProdScheduleElement(state.body, "h3", "Assign " + labels2[state.route.type] + " Block");
    const panel = appendProdScheduleElement(state.body, "div");
    const lines = dayLines(state).filter((line) => !line.demand.block);
    const { preferred } = state.route;
    void loadProfiles(state).then(async () => {
      const lots = preferred ? await loadPlantingLots(state.api, state.context.farm, preferred, [], state.signal) : [];
      if (!panel.isConnected || !state.context.current()) return;
      mountBlockAssignment(panel, {
        lines,
        preferred,
        lots,
        profiles: state.profiles,
        editable: canWrite(state),
        openRow: state.actions.openRow,
        action: (block, selected, button3) => command2(
          state,
          { p_block: block, p_lines: selected.map((line) => line.demand.id) },
          button3,
          state.api.assignPlantingBlock,
          (receipt) => {
            state.actions.assigned(receipt);
            state.profiles.set(block, { ...state.profiles.get(block), reserved: true });
            button3.textContent = "Assigned to " + block;
            state.status.textContent = receipt.lines.length + " schedule rows assigned to " + displayBlock(block) + ".";
          }
        )
      });
    }).catch((error) => {
      if (panel.isConnected) state.status.textContent = error.message;
    });
  }
  function advanceStage(state, block, panel, index, button3, repaint) {
    return command2(state, { p_block: block, p_stage: nextStages[index] }, button3, state.api.advancePlantingBlock, (receipt) => {
      state.profiles.set(block, { ...state.profiles.get(block), stage: receipt.stage });
      if (panel.isConnected) repaint();
    });
  }
  function showPipeline(state) {
    const panel = appendProdScheduleElement(state.body, "div", "Reading live block inventory\u2026");
    const { block } = state.route;
    const lines = dayLines(state).filter((line) => line.demand.block === block);
    const allLines = [...state.days.values()].flatMap((day) => Object.keys(labels2).flatMap((type) => day[type]));
    const blockLines = allLines.filter((line) => line.demand.block === block);
    const paintBoard = (lots) => paintBlockPipeline(panel, {
      block,
      lines,
      blockLines,
      allLines,
      lots,
      profile: state.profiles.get(block),
      profiles: state.profiles,
      editable: canWrite(state) && !state.route.preview && lines.length > 0,
      openRow: state.actions.openRow,
      advance: (index, button3) => advanceStage(state, block, panel, index, button3, () => paintBoard(lots))
    });
    void loadProfiles(state).then(() => loadPlantingLots(
      state.api,
      state.context.farm,
      block,
      lines.map((line) => line.demand),
      state.signal
    )).then((lots) => {
      if (panel.isConnected && state.context.current()) paintBoard(lots);
    }).catch((error) => {
      if (!panel.isConnected) return;
      state.status.textContent = error.message;
      paintBoard([]);
    });
  }
  function paint(state) {
    state.back.hidden = !state.history.length;
    state.back.toggleAttribute("data-module-back", state.active && !state.back.hidden);
    if (state.list) cancelListHydration(state.list);
    state.list = null;
    state.body.replaceChildren();
    const day = state.days.get(state.route.day);
    if (!day) return showDates(state, labels2, card, go);
    if (!state.route.type) return showTypes(state, day, labels2, card, go);
    if (state.route.assignment) return showAssignment(state);
    if (state.route.block) return showPipeline(state);
    showBlocks(state);
    if (state.actions.recording) mountDayPlantings(state);
  }
  function mountDayPlantings(state) {
    const list2 = appendProdScheduleElement(state.body, "div");
    list2.className = "prod-upcoming-list";
    const rows = dayLines(state);
    hydrateFullList(list2, rows, (host, line) => {
      const card2 = appendProdScheduleElement(host, "article");
      appendProdScheduleElement(card2, "strong", line.name + " \xB7 " + line.row.itemcode);
      plantingSummary(card2, line.row, state.actions.recording);
    }, { current: () => list2.isConnected && state.context.current() });
  }
  function createState(root, context, api, actions) {
    const back = scheduleButton(root, "\u2190 Back");
    const status = appendProdScheduleElement(root, "p");
    status.setAttribute("role", "status");
    const body = appendProdScheduleElement(root, "div");
    const controller = new AbortController();
    const state = {
      back,
      status,
      body,
      context,
      api,
      actions,
      controller,
      signal: controller.signal,
      route: {},
      history: [],
      days: /* @__PURE__ */ new Map(),
      profiles: /* @__PURE__ */ new Map(),
      commands: /* @__PURE__ */ new Map()
    };
    back.onclick = () => {
      state.route = state.history.pop() ?? {};
      paint(state);
    };
    return state;
  }
  function mountPlantingOpsView(root, context, api, actions) {
    const state = createState(root, context, api, actions);
    return {
      rows: (rows, repaint = true, filter = "ALL") => {
        const selected = filter === "UNRESOLVED" ? "?" : filter === "ALL" ? null : filter;
        if (selected !== state.selectedType) {
          state.history = [];
          state.route = {};
          state.selectedType = selected;
        }
        state.days = buildDays(rows, context.farmLabel);
        state.dirty ||= repaint && !state.active;
        if (state.active && repaint) paint(state);
      },
      active: (active) => {
        state.active = active;
        if (!active && state.list) {
          cancelListHydration(state.list);
          state.dirty = true;
        }
        if (active && (state.dirty || !state.body.hasChildNodes())) paint(state);
        state.back.toggleAttribute("data-module-back", active && state.history.length > 0);
        if (active) state.dirty = false;
      },
      dispose: () => state.controller.abort()
    };
  }

  // src/views/prod-schedule-upcoming-plantings.js
  var exceptions = { placeholder: "Placeholders", undated: "Needs Target Date", unpriced: "Unpriced Source" };
  var filters = ["Due Next 7d", "Due Next 14d", "Next 30d", "Open Partial", "Overdue", "Completed", "All"];
  function upcomingPlantings(rows, filter, today = localPlantingDay()) {
    const days = { "Due Next 7d": 7, "Due Next 14d": 14, "Next 30d": 30 }[filter];
    const start = Date.parse(today + "T00:00:00Z");
    return rows.filter((row) => {
      if (row.retired_at || !(row.sched_planned_qty > 0)) return false;
      if (filter === "placeholder") return !!row.source_metadata?.is_unscheduled_placeholder;
      if (filter === "unpriced") return !(Number(row.unit_list_price) > 0);
      if (filter === "undated") return !row.target_plant_date;
      if (row.source_metadata?.is_unscheduled_placeholder) return false;
      if (filter === "All") return true;
      if (filter === "Completed") return !!row.planting_complete;
      if (row.planting_complete) return false;
      if (filter === "Open Partial") return row.planted_qty > 0;
      const delta = (Date.parse(row.target_plant_date + "T00:00:00Z") - start) / 864e5;
      return filter === "Overdue" ? delta < 0 : delta >= 0 && delta < days;
    }).sort((a, b) => (a.target_plant_date || "9999-12-31").localeCompare(b.target_plant_date || "9999-12-31") || a.sched_line_id.localeCompare(b.sched_line_id));
  }
  async function saveSourceEditor(s, event) {
    event.preventDefault();
    if (s.save.disabled || !s.form.reportValidity()) return;
    s.save.disabled = s.cancel.disabled = true;
    try {
      const fields3 = s.date ? { p_target: s.input.value } : { p_price: Number(s.input.value) };
      await s.context.setSource(s.row, fields3);
      if (s.context.current()) {
        s.status.textContent = "Saved";
        s.form.replaceChildren(s.status);
      }
    } catch (error) {
      s.status.textContent = error.message;
      s.save.disabled = s.cancel.disabled = false;
    }
  }
  function attachSourceEditor(parent, row, context, kind) {
    const date = kind === "date";
    const label = date ? "Set Target Date" : "Set Verified Unit Price";
    const button3 = scheduleButton(parent, label);
    button3.onclick = (event) => {
      event.stopPropagation();
      button3.hidden = true;
      const form = appendProdScheduleElement(parent, "form");
      form.addEventListener("click", (click) => click.stopPropagation());
      const input2 = appendProdScheduleElement(form, "input");
      input2.type = date ? "date" : "number";
      input2.setAttribute("aria-label", label);
      if (!date) {
        input2.min = "0.01";
        input2.step = "any";
      }
      input2.required = true;
      const save = scheduleButton(form, "Save");
      save.type = "submit";
      const cancel = scheduleButton(form, "Cancel");
      cancel.onclick = () => {
        form.remove();
        button3.hidden = false;
      };
      const status = appendProdScheduleElement(form, "span");
      status.setAttribute("role", "status");
      form.onsubmit = (event2) => saveSourceEditor({ form, input: input2, save, cancel, status, date, row, context }, event2);
      input2.focus();
    };
  }
  function plantingSummary(parent, row, context) {
    appendProdScheduleElement(parent, "span", "Target Plant Date \xB7 " + (row.target_plant_date || "Unscheduled") + (row.source_metadata?.date_precision === "month_week_window" ? " (window)" : ""));
    plantingLabel(parent, row);
    if (row.source_metadata?.is_unscheduled_placeholder) appendProdScheduleElement(parent, "span", "Unscheduled placeholder");
    if (!(Number(row.unit_list_price) > 0)) appendProdScheduleElement(parent, "span", "Unpriced Source");
    if (context.level === "FULL_EDIT" && !row.target_plant_date) attachSourceEditor(parent, row, context, "date");
    if (context.level === "FULL_EDIT" && !(Number(row.unit_list_price) > 0)) attachSourceEditor(parent, row, context, "price");
    const action = scheduleButton(parent, context.level === "FULL_EDIT" && !row.planting_complete ? "+ Plant" : "Planting history");
    let recorder;
    action.onclick = (event) => {
      event.stopPropagation();
      if (recorder?.isConnected) {
        recorder.remove();
        recorder = null;
        return;
      }
      recorder = mountPlantingRecorder(parent, row, context);
    };
  }
  function mountUpcomingPlantings(host, context, rows) {
    let active = filters[0];
    const nav = appendProdScheduleElement(host, "nav");
    nav.setAttribute("aria-label", "Upcoming planting filters");
    const modes = [...filters, ...Object.keys(exceptions)];
    const controls = modes.map((label) => scheduleButton(nav, label));
    const status = appendProdScheduleElement(host, "p");
    const list2 = appendProdScheduleElement(host, "div");
    list2.className = "prod-upcoming-list";
    function paint2() {
      if (host.hidden || !context.current()) {
        cancelListHydration(list2);
        return;
      }
      const results = upcomingPlantings(rows(), active);
      updateFilterLabels(controls, modes, active, rows(), context);
      status.textContent = results.length + " schedule lines at " + context.farmLabel;
      hydrateFullList(list2, results, (parent, row) => {
        const card2 = appendProdScheduleElement(parent, "article");
        deferCardLayout(card2);
        appendProdScheduleElement(card2, "strong", (row.common_name || row.source_metadata?.common_name || row.itemcode) + " \xB7 " + row.itemcode);
        plantingSummary(card2, row, context);
      }, { current: () => context.current() && !host.hidden });
    }
    controls.forEach((b, i) => {
      b.onclick = () => {
        active = modes[i] === active && exceptions[active] ? "All" : modes[i];
        paint2();
      };
    });
    return paint2;
  }
  function updateFilterLabels(controls, modes, active, rows, context) {
    const counts = context.exceptionCounts || {};
    const local = { placeholder: 0, undated: 0, unpriced: 0 };
    for (const row of rows) {
      if (row.source_metadata?.is_unscheduled_placeholder) local.placeholder++;
      if (!row.target_plant_date) local.undated++;
      if (!(Number(row.unit_list_price) > 0)) local.unpriced++;
    }
    counts[context.farm] = local;
    controls.forEach((button3, i) => {
      const mode = modes[i];
      button3.setAttribute("aria-pressed", String(mode === active));
      if (!exceptions[mode]) return;
      const count = Object.values(counts).reduce((total, farm) => total + (farm[mode] || 0), 0);
      button3.textContent = exceptions[mode] + " (" + count + ")";
      button3.title = local[mode] + " at " + context.farmLabel + " of " + count + " across permitted farms";
    });
  }
  function createPlantingWorkspace(state) {
    return {
      ...state.context,
      send: state.api.executePlanting,
      setSource: async (row, fields3) => {
        const receipt = await state.api.executePlanting({ p_command: "plant_source", p_farm: row.warehouseid, p_row: row.schedule_row_id, p_line: row.sched_line_id, ...fields3 });
        if (!state.context.current()) return;
        Object.assign(row, plantingSourceFields(row, receipt));
        state.upcoming?.();
      },
      progress: (row, qty) => paintPlantingProgress(state.host, row, qty),
      confirm: (row, result) => Object.assign(row, plantingRollup(result))
    };
  }
  function mountScheduleModes(state, syncDrillActivity2, storeScheduleRows2, queueScheduleResults2) {
    const { drill, panel, upcoming } = mountScheduleModeTabs(state.host, (active) => {
      state.planting.active(active === true && state.navigationActive);
      state.upcoming?.();
      if (state.controls) syncDrillActivity2(state);
    });
    state.root = drill;
    state.plantingPanel = panel;
    state.recording = createPlantingWorkspace(state);
    state.upcoming = mountUpcomingPlantings(upcoming, state.recording, () => state.rows ?? []);
    state.planting = mountPlantingOpsView(panel, state.context, state.api, {
      recording: state.recording,
      openRow: (parent, line) => openPipelineScheduleLine(parent, line, state.fullIndex.rows, state.openLine),
      assigned: (receipt) => {
        const lines = new Set(receipt.lines);
        storeScheduleRows2(state, state.rows.map((row) => lines.has(row.sched_line_id) ? { ...row, locationcode: receipt.block } : row), false);
        queueScheduleResults2(state);
      }
    });
  }

  // src/ui/table-mgmt-nursery-physics.js
  var shiftedContainerDonors = Object.freeze([
    "#1/S",
    "#1DP/S",
    "#2/S",
    "#2DP/S",
    "#3/S",
    "#3DP/S",
    "#5/S",
    "#5DP/S",
    "#7/S",
    "#7DP/S",
    "#10/S",
    "#15/S",
    "8/S",
    "QT/S"
  ]);
  var stagingNurseryLookups = Object.freeze([
    { key: "ph_nursery_items_cpb", title: "CPB Spacing Tiers", division: true, fields: [
      ["itemcode", "Item Code"],
      ["contsize", "Container"],
      ["cpb_standard", "Standard"],
      ["cpb_tight_c", "Tight (C)"],
      ["cpb_wide_w", "Wide (W)"],
      ["cpb_very_wide_vw", "Very Wide (VW)"],
      ["cpb_very_close_vc", "Very Close (VC)"],
      ["cpb_after_spread", "After Spread"]
    ] },
    { key: "gnc_00_core_shift_cull_factors", title: ".Y Shift Cull Factors", division: true, fields: [
      ["donor_contsize", "Donor"],
      ["target_contsize", "Target"],
      ["plant_method", "Plant Method"],
      ["cull_factor_pct", "Cull Factor %"]
    ] },
    { key: "gnc_00_core_plt_grp_dates", title: "PltDate-PltGrp", division: true, fields: [
      ["production_year", "Production Year"],
      ["planting_group_code", "Planting Group"],
      ["target_plant_date", "Plant Date"],
      ["csv_sub_code", "CSV Sub Code"]
    ] },
    { key: "gnc_00_core_container_calcs", title: "Container Calcs", fields: [
      ["contsize", "Container"],
      ["variant_no", "Variant"],
      ["description", "Description"],
      ["direct_ccy", "Direct CCY"],
      ...shiftedContainerDonors.map((donor) => ["shift_ccy_by_donor." + donor, donor])
    ] },
    { key: "gnc_00_core_item_demand_weights", title: "DDC Demand Weights", division: true, fields: [
      ["itemcode", "Item Code"],
      ["monthly_5yr_avg", "Monthly 5-Year Average"],
      ["window_shares", "Demand Window Shares"]
    ] }
  ]);

  // src/ui/staging-master-editor.js
  var stagingMasterIdentity = {
    ph_customer_consignee_sales_reps: ["warehouseid", "source_key"],
    ph_company_directory_beds: ["warehouse_id", "location_code"],
    ph_nursery_items_cpb: ["warehouseid", "itemcode"],
    gnc_00_core_shift_cull_factors: ["warehouseid", "donor_contsize", "target_contsize", "plant_method"],
    gnc_00_core_plt_grp_dates: ["warehouseid", "production_year", "planting_group_code"],
    gnc_00_core_container_calcs: ["contsize", "variant_no"],
    gnc_00_core_item_demand_weights: ["warehouseid", "itemcode", "source_revision"]
  };

  // src/ui/staging-master-save.js
  function stageAliasRows(state, row, alias, lineIds) {
    const ids = lineIds ? new Set(lineIds) : null;
    return { ...state, rows: state.rows.map((line) => {
      const eligible = line.warehouseid === row.warehouseid && line.row_split_role === "CUSTOMER_SPLIT" && !line.retired_at && !line.planting_completed_at && !line.alias_mapped && (ids ? ids.has(line.sched_line_id) : line.customer_schedule_alias === alias);
      return eligible ? {
        ...line,
        coverage_source_key: row.source_key,
        alias_mapped: true,
        customername: row.customername,
        consigneename: row.consigneename
      } : line;
    }) };
  }
  function applyStagingMasterCascade(state, relation, row, alias, lineIds) {
    const prior = alias ? stageAliasRows(state, row, alias, lineIds) : state;
    return recomputeClientStateAfterMasterEdit(relation, [row], prior);
  }

  // src/views/prod-schedule-farm-grid.js
  var initialSelection = { level: "GROUP_LIST", perspective: "to", mode: "common", search: "", seasonLot: "", group: "", size: "" };
  function openLine(state, line, row) {
    const groupFor = () => state.fullIndex.plantingGroups.get(row.raw.planting_group_uid) ?? [];
    openProdScheduleRowEditor(line, {
      ...state.context,
      groupFor,
      recording: state.recording,
      savePlantingType: (type, id) => persistType(state, row.raw, type, id),
      confirmed: (receipt, rows) => applyConfirmedCfChange(state, receipt, rows)
    }, row.raw, groupFor());
  }
  function storeScheduleRows(state, rows, repaint = true) {
    state.rows = rows;
    state.upcoming?.();
    state.fullIndex = createProdScheduleDrillIndex(rows);
    state.counts = plantingTypeCounts(state.fullIndex.rows);
    if (!state.counts.get(state.type).lines && state.type === "UNRESOLVED") state.type = "ALL";
    refreshTypeIndex(state);
    state.host.dataset.scheduleRowCount = String(rows.length);
    state.planting.rows(rows, repaint, state.type);
  }
  function scheduleNavigation(state) {
    return {
      farm: state.context.farmLabel,
      shifts: ["S", "SS"].includes(state.type),
      active: state.navigationActive && !state.root.hidden,
      home: () => {
        state.controls.search.value = "";
        state.controls.season.value = "";
        selectScheduleLevel(state, { search: "", seasonLot: "" });
      },
      groups: () => selectScheduleLevel(state),
      sizes: () => selectScheduleLevel(state, { group: state.selection.group, groupLabel: state.selection.groupLabel })
    };
  }
  function paintNavigation(state) {
    paintScheduleDrillControls(state.controls, state.selection, scheduleNavigation(state));
  }
  function selectScheduleLevel(state, change = {}) {
    if (!state.context.current()) return;
    const level = Object.hasOwn(change, "size") ? "ROW_LIST" : change.group ? "CONTSIZE_PICKER" : "GROUP_LIST";
    state.selection = { ...state.selection, group: "", groupLabel: "", size: "", sizeLabel: "", ...change, level };
    paintNavigation(state);
    queueScheduleResults(state);
  }
  function goScheduleBack(state) {
    const { level, group, groupLabel: groupLabel2 } = state.selection;
    if (level === "ROW_LIST") selectScheduleLevel(state, { group, groupLabel: groupLabel2 });
    else if (level === "CONTSIZE_PICKER") selectScheduleLevel(state);
  }
  function queueScheduleResults(state) {
    if (state.paintQueued) return;
    state.paintQueued = true;
    queueMicrotask(() => {
      state.paintQueued = false;
      if (state.context.current()) paintScheduleResults(state);
    });
  }
  function mountDrillControls(state) {
    const filter = (key2) => (value) => {
      state.selection = { ...state.selection, [key2]: value };
      queueScheduleResults(state);
    };
    state.controls = mountScheduleDrillControls(state.root, {
      perspective: (perspective) => selectScheduleLevel(state, { perspective }),
      mode: (mode) => selectScheduleLevel(state, { mode }),
      search: filter("search"),
      seasonLot: filter("seasonLot"),
      back: () => goScheduleBack(state)
    });
    paintNavigation(state);
  }
  function paintResultSummary(state, matching, noun) {
    const emptyMessage = state.index ? "No matching schedule lines." : "";
    state.summary.textContent = matching ? scheduleNumber(matching) + " " + noun : emptyMessage;
  }
  function paintScheduleGroups(state, result) {
    const { level, perspective } = state.selection;
    const groups = level === "GROUP_LIST";
    const entries = groups ? result.groups : result.totals.lines ? result.sizes : [];
    const select = groups ? (entry) => selectScheduleLevel(state, { group: entry.key, groupLabel: entry.label }) : (entry) => selectScheduleLevel(state, {
      group: state.selection.group,
      groupLabel: state.selection.groupLabel,
      size: entry.key,
      sizeLabel: entry.label
    });
    hydrateFullList(state.cards, entries, (host, entry) => appendScheduleCard(host, entry, { level, perspective, select }));
    paintResultSummary(state, entries.length, groups ? "groups" : "size choices");
  }
  function stopDrillHydration(state) {
    cancelListHydration(state.body);
    cancelListHydration(state.cards);
  }
  function paintScheduleResults(state) {
    if (!state.index || state.root.hidden || !state.navigationActive) return;
    const { level } = state.selection;
    const origin = state.root.dataset.scheduleDrillLevel !== level ? state.root.ownerDocument.activeElement : null;
    const showingRows = level === "ROW_LIST";
    const result = queryProdScheduleDrill(state.index, state.selection);
    state.root.dataset.scheduleDrillLevel = level;
    state.cards.hidden = showingRows;
    state.rowList.hidden = !showingRows;
    stopDrillHydration(state);
    if (showingRows) {
      hydrateFullList(state.body, result.rows, (host, row) => appendScheduleLine(host, row, state.openLine));
      paintResultSummary(state, result.rows.length, "matching schedule lines");
    } else paintScheduleGroups(state, result);
    followScheduleDrillFocus(state.root, origin);
  }
  function updateVisibleLines(state) {
    const { rows } = queryProdScheduleDrill(state.index, state.selection);
    const shown = new Map(rows.map((row) => [row.id, row]));
    for (const line of state.body.querySelectorAll("[data-sched-line-id]")) {
      const row = shown.get(line.dataset.schedLineId);
      if (!row) {
        if (line.nextElementSibling?.hasAttribute("data-schedule-editor-row")) line.nextElementSibling.remove();
        line.remove();
        continue;
      }
      line.onclick = () => state.openLine(line, row);
      paintScheduleLineMetrics(line, row);
      shown.delete(row.id);
    }
    hydrateFullList(state.body, [...shown.values()], (host, row) => appendScheduleLine(host, row, state.openLine), { append: true });
    paintResultSummary(state, rows.length, "matching schedule lines");
  }
  function applyConfirmedCfChange(state, receipt, rows) {
    const groupId = receipt.planting_group_uid;
    const confirmed2 = state.api.updateFullFarmSchedule(state.context.farm, groupId, rows, state.rows);
    storeScheduleRows(state, confirmed2);
    if (state.selection.level === "ROW_LIST") updateVisibleLines(state);
    else queueScheduleResults(state);
  }
  function applyLookupCascade(state, receipt) {
    if (!state.context.current() || !state.index) return;
    const { relation, row, alias, sched_line_ids } = receipt;
    const next = applyStagingMasterCascade(state, relation, row, alias, sched_line_ids);
    if (next.rows === state.rows) return;
    storeScheduleRows(state, next.rows);
    paintSeasonLots(state);
    queueScheduleResults(state);
  }
  async function loadFarmSchedule(state) {
    if (!state.context.current() || state.request) return;
    const controller = new AbortController();
    state.request = controller;
    state.retry.hidden = true;
    state.status.textContent = "Loading farm schedule\u2026";
    try {
      const page = await state.api.readFullFarmSchedule(state.context.farm, { signal: controller.signal });
      if (!state.context.current() || controller.signal.aborted) return;
      storeScheduleRows(state, page.rows);
      state.status.textContent = scheduleNumber(page.rows.length) + " schedule lines" + (page.source === "cache" ? " \xB7 Saved schedule" : "");
      paintSeasonLots(state);
      queueScheduleResults(state);
    } catch (error) {
      if (!state.context.current() || controller.signal.aborted) return;
      state.status.textContent = error.message;
      state.retry.hidden = false;
    } finally {
      state.request = null;
    }
  }
  function mountScheduleResults(state) {
    const root = state.root;
    state.status = appendProdScheduleElement(root, "p");
    state.status.setAttribute("role", "status");
    state.retry = scheduleButton(root, "Retry schedule");
    state.retry.onclick = () => {
      void loadFarmSchedule(state);
    };
    state.summary = appendProdScheduleElement(root, "p");
    state.summary.className = "prod-schedule-result-summary";
    state.summary.setAttribute("aria-live", "polite");
    state.cards = appendProdScheduleElement(root, "div");
    state.cards.className = "prod-schedule-drill-grid";
    state.rowList = appendProdScheduleElement(root, "div");
    state.rowList.className = "prod-schedule-row-list";
    state.rowList.hidden = true;
    state.body = createScheduleTable(state.rowList, scheduleRowHeaders);
  }
  function syncDrillActivity(state) {
    paintNavigation(state);
    if (state.navigationActive && !state.root.hidden) queueScheduleResults(state);
    else stopDrillHydration(state);
  }
  async function persistType(state, row, type, id) {
    const receipt = await state.api.savePlantingType({
      p_farm: state.context.farm,
      p_line: row.sched_line_id,
      p_type: type,
      p_expected_type: row.source_metadata?.planting_type ?? null,
      p_client_op_id: id
    });
    if (!state.context.current()) return receipt;
    const rows = state.rows.map((line) => line.sched_line_id === receipt.line ? {
      ...line,
      updated_at: receipt.updatedAt,
      source_metadata: {
        ...line.source_metadata,
        planting_type: receipt.type,
        planting_type_updated_by: receipt.updatedBy,
        planting_type_updated_at: receipt.updatedAt
      }
    } : line);
    storeScheduleRows(state, rows);
    paintSeasonLots(state);
    paintNavigation(state);
    queueScheduleResults(state);
    return receipt;
  }
  function mountProdScheduleFarmGrid(root, context) {
    if (context.level === "HIDDEN") return null;
    const state = {
      host: root,
      context,
      type: "ALL",
      selection: { ...initialSelection },
      navigationActive: true,
      api: createProdScheduleApi(context.port)
    };
    state.openLine = (line, row) => openLine(state, line, row);
    state.paintTypes = mountPlantingTypeTabs(root, (type) => chooseType(state, type, selectScheduleLevel));
    mountScheduleModes(state, syncDrillActivity, storeScheduleRows, queueScheduleResults);
    mountDrillControls(state);
    mountScheduleResults(state);
    void loadFarmSchedule(state);
    return {
      cascade: (receipt) => applyLookupCascade(state, receipt),
      setNavigationActive: (active) => {
        state.navigationActive = active;
        state.planting.active(active && !state.plantingPanel.hidden);
        syncDrillActivity(state);
      },
      dispose: () => {
        state.request?.abort();
        stopDrillHydration(state);
        state.planting.dispose();
      }
    };
  }

  // src/views/prod-schedule-table-row-form.js
  var coverage = "ph_customer_consignee_sales_reps";
  var fields2 = {
    [coverage]: "desigcust schedule_aliases salesrepid salesrepname rep_override_locked",
    ph_company_directory_beds: "blockalpha blocknumber house_zone house_count house_orientation permanent_shade exposure_code drainage_flood_risk half_beds full_beds",
    ph_nursery_items_cpb: "contsize cpb_standard cpb_tight_c cpb_wide_w cpb_very_wide_vw cpb_very_close_vc cpb_after_spread",
    gnc_00_core_plt_grp_dates: "target_plant_date compact_code",
    gnc_00_core_container_calcs: "description program direct_ccy shift_ccy_by_donor",
    gnc_00_core_shift_cull_factors: "cull_factor_pct",
    gnc_00_core_item_demand_weights: "monthly_5yr_avg window_shares"
  };
  var numerical = /^(warehouseid|production_year|variant_no|house_count|half_beds|full_beds|direct_ccy|cull_factor_pct|cpb_.*)$/;
  var arrayLengths = { monthly_5yr_avg: 12, window_shares: 4 };
  function fieldLabel(field2) {
    return field2.replaceAll("_", " ");
  }
  function fieldType(field2) {
    if (field2 === "target_plant_date") return "date";
    if (field2 === "rep_override_locked") return "checkbox";
    return numerical.test(field2) ? "number" : "text";
  }
  function parseNumericArray(field2, raw) {
    const values = raw.split(",").map((part) => part.trim());
    if (values.length !== arrayLengths[field2] || values.some((part) => !part || !Number.isFinite(Number(part)))) {
      throw new Error("Enter " + arrayLengths[field2] + " comma-separated numbers for " + fieldLabel(field2) + ".");
    }
    return values.map(Number);
  }
  function parseDonors(raw) {
    const donors = JSON.parse(raw);
    if (!donors || typeof donors !== "object" || Array.isArray(donors) || Object.values(donors).some((value) => value !== null && !(Number.isFinite(value) && value > 0))) {
      throw new Error("Enter a JSON object of donor codes and positive CCY values.");
    }
    return donors;
  }
  function parseField(field2, input2) {
    const raw = input2.value.trim();
    if (field2 === "schedule_aliases") {
      const aliases = raw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      if (aliases.length > 64 || aliases.some((alias) => alias.length > 120)) throw new Error("Use at most 64 aliases of up to 120 characters.");
      return aliases;
    }
    if (!raw && input2.type !== "checkbox") return null;
    if (Object.hasOwn(arrayLengths, field2)) return parseNumericArray(field2, raw);
    if (field2 === "shift_ccy_by_donor") return parseDonors(raw);
    if (input2.type === "checkbox") return input2.checked;
    return input2.type === "number" ? input2.valueAsNumber : raw;
  }
  function makeField(form, field2, row, required) {
    const value = row[field2];
    if (field2 === "schedule_aliases" || field2 === "shift_ccy_by_donor") {
      const input3 = appendProdScheduleElement(appendProdScheduleElement(form, "label", fieldLabel(field2)), "textarea");
      input3.value = field2 === "schedule_aliases" ? (value ?? []).join("\n") : JSON.stringify(value ?? {});
      return input3;
    }
    const input2 = scheduleInput(form, fieldLabel(field2), fieldType(field2), value, required);
    if (input2.type === "checkbox") {
      input2.checked = value === true;
      input2.indeterminate = value == null;
    }
    if (row.rep_override_locked && ["salesrepid", "salesrepname"].includes(field2)) input2.disabled = true;
    return input2;
  }
  function fixedKey(context, field2) {
    if (field2 === "warehouseid") return context.farm;
    if (field2 === "warehouse_id") return context.farmLabel;
    return void 0;
  }
  function makeKey(form, context, relation, row) {
    return stagingMasterIdentity[relation].map((field2) => {
      const fixed = row?.[field2] ?? fixedKey(context, field2);
      if (fixed != null) appendProdScheduleElement(form, "p", fieldLabel(field2) + " \xB7 " + fixed);
      const input2 = fixed == null && makeField(form, field2, {}, true);
      return [field2, () => fixed ?? parseField(field2, input2)];
    });
  }
  function collectPatch(controls) {
    const patch = {};
    for (const [field2, input2, original] of controls) {
      if (!input2.disabled && (input2.value !== original.value || input2.checked !== original.checked)) {
        patch[field2] = parseField(field2, input2);
      }
    }
    return patch;
  }
  function scheduleTableWriteSupport(context, relation) {
    const edit = context.canWrite && context.levels[relation] === "FULL_EDIT" && Object.hasOwn(fields2, relation);
    return { edit, create: edit && relation !== coverage, alias: edit && relation === coverage };
  }
  function readMasterPatch(state) {
    const patch = collectPatch(state.controls);
    const identity = Object.fromEntries(state.key.map(([field2, read]) => [field2, read()]));
    if (Object.values(identity).some((value) => value == null)) throw new Error("Complete the row identity.");
    if (!Object.keys(patch).length) throw new Error("Enter at least one field to save.");
    return { p_relation: state.relation, p_key: identity, p_patch: patch, p_expected_updated_at: state.revision };
  }
  function submitMasterForm(state, event) {
    event.preventDefault();
    try {
      const args = readMasterPatch(state);
      void state.save(args, (id) => state.context.api.saveMasterLookupRow({ ...args, p_client_op_id: id }));
    } catch (error) {
      state.editor.status.textContent = error.message;
    }
  }
  function saveFields(editor, context, relation, row) {
    const key2 = makeKey(editor.form, context, relation, row);
    const controls = fields2[relation].split(" ").map((field2) => {
      const input2 = makeField(editor.form, field2, row ?? {}, false);
      return [field2, input2, { value: input2.value, checked: input2.checked }];
    });
    const state = { editor, context, relation, key: key2, controls, revision: row?.updated_at ?? null };
    state.save = createScheduleSave(editor, context.current, (receipt) => {
      state.revision = receipt.row.updated_at;
      context.confirmed(receipt);
    });
    editor.form.onsubmit = submitMasterForm.bind(null, state);
  }
  function bindAlias(editor, context, row) {
    const alias = scheduleInput(editor.form, "Provisional customer alias", "text", "", true);
    alias.maxLength = 120;
    let revision = row.updated_at;
    const save = createScheduleSave(editor, context.current, (receipt) => {
      revision = receipt.row.updated_at;
      context.confirmed(receipt);
    });
    editor.form.onsubmit = (event) => {
      event.preventDefault();
      const shorthand = alias.value.trim();
      if (!shorthand) {
        editor.status.textContent = "Enter the provisional schedule alias.";
        return;
      }
      const args = {
        p_warehouseid: context.farm,
        p_source_key: row.source_key,
        p_alias: shorthand,
        p_expected_updated_at: revision
      };
      void save(args, (id) => context.api.bindProvisionalCustomerAlias({ ...args, p_client_op_id: id }));
    };
  }
  function openProdScheduleTableForm(root, context, resource, row, alias = false) {
    const support = scheduleTableWriteSupport(context, resource.id);
    if (!context.current() || (row ? !row.updated_at || !support.edit : !support.create)) return;
    if (alias && !support.alias) return;
    const title = (alias ? "Bind alias \xB7 " : row ? "Edit \xB7 " : "Add \xB7 ") + resource.label;
    const editor = openScheduleDialog(root, title);
    if (alias) bindAlias(editor, context, row);
    else saveFields(editor, context, resource.id, row);
    editor.dialog.showModal();
  }

  // src/views/prod-schedule-associated-tables.js
  var ncTables = /* @__PURE__ */ new Set(["gnc_40_nc_prop_space", "gnc_40_nc_basket_liner_bom"]);
  var headings = {
    ph_customer_consignee_sales_reps: "customername consigneename desigcust salesrepname schedule_aliases",
    ph_company_directory_beds: "location_code house_zone house_count full_beds half_beds",
    ph_weather_daily: "observed_on station_key high_f low_f gdd_base50",
    ph_hold_learning_profiles: "itemcode contsize plant_method days_to_retail_ready gdd_to_retail_ready",
    ph_ncr_completions: "sched_line_id source_unique_id spread_method pre_ncr_count_qty",
    ph_nursery_items_cpb: "itemcode contsize cpb_standard cpb_tight_c cpb_after_spread",
    ph_nursery_water_rating: "itemcode water_attention h2o_fresh sun_shade_code perm_shade_req",
    gnc_00_core_code_keys: "family code_key erp_code description",
    gnc_00_core_plt_grp_dates: "production_year planting_group_code target_plant_date compact_code csv_sub_code",
    gnc_00_core_container_calcs: "contsize variant_no program description direct_ccy",
    gnc_00_core_shift_cull_factors: "donor_contsize target_contsize plant_method cull_factor_pct",
    gnc_00_core_item_demand_weights: "itemcode source_revision monthly_5yr_avg window_shares",
    gnc_00_core_pest_location_risk_profiles: "itemcode locationcode hold_category blocked_row_count observed_at",
    gnc_40_nc_prop_space: "locationcode house_zone capacity_units",
    gnc_40_nc_basket_liner_bom: "sched_year parent_line_id component_line_id basket_itemcode liner_itemcode liners_per_basket",
    gnc_00_core_schedule_reconcile_issues: "status itemcode sched_line_id issue_code severity delta_qty"
  };
  function displayValue(value) {
    if (value == null || value === "") return "\u2014";
    if (Array.isArray(value)) return value.join(", ");
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  function showTableRow(root, resource, row) {
    const dialog = appendProdScheduleElement(root, "dialog");
    dialog.className = "staging-plant-health prod-schedule-permission-drawer";
    dialog.setAttribute("aria-label", resource.label + " row details");
    appendProdScheduleElement(dialog, "h3", resource.label);
    const list2 = appendProdScheduleElement(dialog, "dl");
    for (const [field2, value] of Object.entries(row)) {
      appendProdScheduleElement(list2, "dt", field2.replaceAll("_", " "));
      appendProdScheduleElement(list2, "dd", displayValue(value));
    }
    scheduleButton(dialog, "Close").onclick = () => dialog.close();
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
  }
  function editTableRow(state, row, bind) {
    const resource = state.resource;
    const selection = state.selection;
    const context = {
      ...state.context,
      current: () => state.context.current() && state.selection === selection,
      confirmed: (receipt) => applyTableReceipt(state, receipt)
    };
    openProdScheduleTableForm(state.root, context, resource, row, bind);
  }
  function applyTableReceipt(state, receipt) {
    const keys = stagingMasterIdentity[receipt.relation];
    const index = state.rows.findIndex((row) => keys.every((key2) => row[key2] === receipt.row[key2]));
    if (index < 0) state.rows.unshift(receipt.row);
    else state.rows[index] = { ...state.rows[index], ...receipt.row };
    state.context.cascade(receipt);
    paintTableRows(state);
  }
  function appendTableRow(host, state, row, support) {
    const resource = state.resource;
    const tr = appendProdScheduleElement(host, "tr");
    for (const key2 of state.columns) appendProdScheduleElement(tr, "td", displayValue(row[key2]));
    const controls = appendProdScheduleElement(tr, "td");
    scheduleButton(controls, "View").onclick = () => showTableRow(state.root, resource, row);
    if (support.edit && row.updated_at) scheduleButton(controls, "Edit").onclick = () => editTableRow(state, row);
    if (support.alias && row.updated_at) scheduleButton(controls, "Bind alias").onclick = () => editTableRow(state, row, true);
  }
  function matchesTableRow(row, terms) {
    const text3 = Object.values(row).map(displayValue).join(" ").toLowerCase();
    return terms.every((term) => text3.includes(term));
  }
  function paintTableRows(state) {
    const terms = state.search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const rows = state.rows.filter((row) => matchesTableRow(row, terms));
    const support = scheduleTableWriteSupport(state.context, state.resource.id);
    hydrateFullList(state.body, rows, (host, row) => appendTableRow(host, state, row, support));
    state.count.textContent = rows.length + " matching loaded rows";
  }
  async function loadTablePages(state) {
    const { selection, resource } = state;
    if (!state.active || state.flight === selection || state.next == null) return;
    state.flight = selection;
    state.retry.hidden = true;
    state.status.textContent = "Loading table\u2026";
    try {
      while (state.active && state.next != null && state.context.current() && state.selection === selection) {
        const offset = state.next;
        const page = await state.context.api.readTable(resource.id, { offset });
        if (!state.context.current() || state.selection !== selection) return;
        state.rows.push(...page.rows);
        state.next = page.nextOffset > offset && page.nextOffset <= 1e4 ? page.nextOffset : null;
        state.status.textContent = page.source === "cache" ? "Showing saved table rows." : "";
        if (state.active) paintTableRows(state);
      }
    } catch (error) {
      if (!state.context.current() || state.selection !== selection) return;
      state.status.textContent = error.message;
      state.retry.hidden = false;
    } finally {
      if (state.flight === selection) state.flight = null;
    }
  }
  function selectTable(state, resource) {
    state.resource = resource;
    state.selection++;
    state.rows = [];
    state.next = 0;
    if (state.body) cancelListHydration(state.body);
    state.search.value = "";
    state.columns = headings[resource.id].split(" ");
    const support = scheduleTableWriteSupport(state.context, resource.id);
    state.addRow.hidden = !support.create;
    state.access.textContent = support.edit ? "Editing enabled" : state.context.levels[resource.id] === "VIEW_ONLY" ? "View only" : "Read only in app-api v86";
    state.table.replaceChildren();
    const titles = state.columns.map((field2) => field2.replaceAll("_", " "));
    state.body = createScheduleTable(state.table, [...titles, "Actions"]);
    paintTableRows(state);
    void loadTablePages(state);
  }
  function makeTableTools(state, resources) {
    const rail = appendProdScheduleElement(state.root, "div");
    rail.className = "prod-schedule-toolbar";
    const selector = appendProdScheduleElement(appendProdScheduleElement(rail, "label", "Associated table"), "select");
    for (const resource of resources) appendProdScheduleElement(selector, "option", resource.label).value = resource.id;
    selector.onchange = () => selectTable(state, resources.find((resource) => resource.id === selector.value));
    state.search = appendProdScheduleElement(appendProdScheduleElement(rail, "label", "Search loaded rows"), "input");
    state.search.type = "search";
    state.search.oninput = () => paintTableRows(state);
    state.addRow = scheduleButton(rail, "Add row");
    state.addRow.onclick = () => editTableRow(state, null);
  }
  function setTableActive(state, active) {
    state.active = active;
    if (active) {
      paintTableRows(state);
      void loadTablePages(state);
    } else cancelListHydration(state.body);
  }
  function mountProdScheduleAssociatedTables(root, context) {
    const resources = context.resources.filter(({ id }) => Object.hasOwn(headings, id) && context.levels[id] !== "HIDDEN" && (context.farm === 40 || !ncTables.has(id)));
    if (!resources.length) {
      appendProdScheduleElement(root, "p", "No associated tables are available for this farm.");
      return null;
    }
    const state = { root, context, active: true, selection: 0 };
    makeTableTools(state, resources);
    state.access = appendProdScheduleElement(root, "p");
    state.status = appendProdScheduleElement(root, "p");
    state.status.setAttribute("role", "status");
    state.count = appendProdScheduleElement(root, "p");
    state.table = appendProdScheduleElement(root, "div");
    state.retry = scheduleButton(root, "Retry table");
    state.retry.onclick = () => {
      void loadTablePages(state);
    };
    selectTable(state, resources[0]);
    return { setActive: (active) => setTableActive(state, active) };
  }

  // src/ui/managers-prod-schedule-shell.js
  var mountedScheduleShells = /* @__PURE__ */ new WeakMap();
  var farmEventControllers = /* @__PURE__ */ new WeakMap();
  function usesNativeFarmSelection() {
    return typeof getBloomscapesFarm === "function" && typeof selectBloomscapesFarm === "function";
  }
  function scheduleFarms(shell, matrix) {
    const farms = visibleProdScheduleFarms(matrix);
    if (!shell.native || typeof getBloomscapesAllowedFarms !== "function") return farms;
    const allowed = getBloomscapesAllowedFarms();
    const visible = typeof bloomscapesVisibleFarmChoices === "function" ? bloomscapesVisibleFarmChoices(allowed) : allowed;
    return farms.filter((farm) => visible.includes(farm.label));
  }
  function connectFarmEvents(shell, host) {
    if (!shell.native) return;
    const view = host.ownerDocument.defaultView;
    farmEventControllers.get(view)?.abort();
    const controller = new view.AbortController();
    farmEventControllers.set(view, controller);
    const reconcile = () => {
      if (!shell.root.isConnected) return controller.abort();
      if (shell.port.farm !== getBloomscapesFarm()) view.GncStagingOperations?.mountManagerSchedule(host);
    };
    view.addEventListener("bloomscapes-farm-changing", reconcile, { signal: controller.signal });
    view.addEventListener("bloomscapes-farm-ready", reconcile, { signal: controller.signal });
  }
  function mountSchedulePane(shell) {
    const { workspace, pane } = shell;
    if (!workspace || workspace.mounted.has(pane)) return;
    const mount = shell.panes[pane].mount;
    workspace.mounted.add(pane);
    if (pane === "schedule") {
      workspace.grid = mountProdScheduleFarmGrid(mount, workspace.context);
    } else {
      workspace.tables = mountProdScheduleAssociatedTables(mount, workspace.context);
    }
  }
  function createFarmWorkspace(shell, farm) {
    const workspace = { mounted: /* @__PURE__ */ new Set() };
    const current = () => shell.current() && shell.workspace === workspace && (!shell.native || getBloomscapesFarm() === farm.label);
    const transport = createProdScheduleWorkspaceApi(shell.port, farm.id, current);
    workspace.context = {
      ...transport,
      current,
      farm: farm.id,
      farmLabel: farm.label,
      exceptionCounts: shell.matrix.exceptionCounts,
      level: farm.levels.schedule,
      levels: farm.levels,
      resources: shell.matrix.resources.slice(1),
      cascade: (receipt) => workspace.grid?.cascade(receipt)
    };
    return workspace;
  }
  function setSchedulePane(shell, pane) {
    shell.pane = pane;
    for (const [key2, control] of Object.entries(shell.panes)) {
      control.button.setAttribute("aria-pressed", String(pane === key2));
      control.panel.hidden = pane !== key2;
    }
    mountSchedulePane(shell);
    shell.workspace?.grid?.setNavigationActive(pane === "schedule");
    shell.workspace?.tables?.setActive(pane === "tables");
  }
  function renderScheduleFarm(shell, farm) {
    const before = shell.workspace?.context.levels;
    if (farm?.id === shell.farm && (!farm || Object.keys(farm.levels).every((key2) => farm.levels[key2] === before?.[key2]))) return;
    disposeScheduleWorkspace(shell);
    shell.farm = farm?.id;
    const { schedule, tables } = shell.panes;
    for (const { mount } of [schedule, tables]) {
      mount.replaceChildren();
      for (const key2 of ["farm", "access", "permissions", "scheduleRowCount"]) delete mount.dataset[key2];
    }
    if (!farm) return;
    shell.workspace = createFarmWorkspace(shell, farm);
    schedule.mount.dataset.farm = String(farm.id);
    schedule.mount.dataset.access = farm.levels.schedule;
    tables.mount.dataset.farm = String(farm.id);
    tables.mount.dataset.permissions = JSON.stringify(Object.fromEntries(
      shell.matrix.resources.slice(1).map((resource) => [resource.id, farm.levels[resource.id]])
    ));
    mountSchedulePane(shell);
    shell.root.dispatchEvent(new shell.root.ownerDocument.defaultView.CustomEvent("gnc:prod-schedule-farm", {
      detail: { farm: farm.id, levels: { ...farm.levels } },
      bubbles: true
    }));
  }
  function disposeScheduleWorkspace(shell) {
    const workspace = shell?.workspace;
    if (!workspace) return;
    shell.workspace = null;
    workspace.grid?.dispose();
    workspace.tables?.setActive(false);
  }
  function createSchedulePane(nav, parent, key2, tabLabel, mountLabel) {
    const button3 = appendProdScheduleElement(nav, "button", tabLabel);
    button3.type = "button";
    const panel = appendProdScheduleElement(parent, "section");
    panel.setAttribute("aria-label", mountLabel);
    const mount = appendProdScheduleElement(panel, "div");
    mount.dataset.prodScheduleMount = key2;
    return { button: button3, panel, mount };
  }
  function selectScheduleFarm(shell, farm) {
    if (!shell.current() || !shell.matrix || shell.farm === farm.id) return;
    if (shell.native) {
      void selectBloomscapesFarm(farm.label).catch((error) => {
        if (shell.current()) shell.status.textContent = error.message;
      });
      return;
    }
    renderScheduleFarm(shell, farm);
    paintFarmTabs(shell, scheduleFarms(shell, shell.matrix), farm.label);
  }
  function paintFarmTabs(shell, farms, selected) {
    shell.farmTabs.replaceChildren();
    for (const farm of farms) {
      const button3 = appendProdScheduleElement(shell.farmTabs, "button", farm.label);
      button3.type = "button";
      button3.setAttribute("aria-pressed", String(farm.label === selected));
      button3.addEventListener("click", () => selectScheduleFarm(shell, farm));
    }
  }
  function mountScheduleCardLayout(root) {
    appendProdScheduleElement(root, "style", `
        .prod-schedule-shell :is(.prod-schedule-drill-grid, .prod-planting-grid) {
            grid-template-columns: minmax(0, 1fr);
        }
        .prod-schedule-shell :is(.prod-schedule-drill-card, .prod-planting-card) {
            display: grid;
            grid-template-columns: minmax(0, 1fr) minmax(0, min(44%, 19rem));
            align-content: center;
            align-items: center;
            gap: .5rem;
            block-size: 80px;
            min-width: 0;
            padding: .35rem .55rem;
            border-color: #448b65;
            background: linear-gradient(150deg, #103220, #081c12);
            text-align: start;
            overflow: hidden;
        }
        .prod-schedule-card-identity, .prod-schedule-card-metrics > span { min-width: 0; }
        .prod-schedule-card-title { display: block; }
        .prod-schedule-card-metrics > span { overflow-wrap: normal; }
        @media (max-width: 520px) {
            .prod-schedule-card-metrics > span { padding-inline: .12rem; }
        }
    `);
  }
  function renderScheduleShell(shell) {
    const { root } = shell;
    mountScheduleCardLayout(root);
    shell.farmTabs = appendProdScheduleElement(root, "nav");
    shell.farmTabs.setAttribute("aria-label", "Production Schedule farms");
    const navigation = appendProdScheduleElement(root, "nav");
    navigation.setAttribute("aria-label", "Production Schedule views");
    shell.panes = {
      schedule: createSchedulePane(navigation, root, "schedule", "Schedule", "Schedule View"),
      tables: createSchedulePane(navigation, root, "tables", "16 Associated Tables", "16 Associated Tables")
    };
    shell.panes.schedule.button.addEventListener("click", () => setSchedulePane(shell, "schedule"));
    shell.panes.tables.button.addEventListener("click", () => setSchedulePane(shell, "tables"));
    setSchedulePane(shell, "schedule");
  }
  function applySchedulePermissions(shell, matrix) {
    if (shell.matrix === matrix) return;
    shell.matrix = matrix;
    const farms = scheduleFarms(shell, matrix);
    const matching = farms.find((farm) => shell.native ? farm.label === shell.port.farm : farm.id === shell.farm);
    const selected = matching ?? (shell.native ? null : farms.find((farm) => farm.label === shell.port.farm) ?? farms[0]);
    paintFarmTabs(shell, farms, selected?.label);
    shell.status.textContent = selected ? "" : "Production Schedule is unavailable for " + shell.port.farm + ".";
    renderScheduleFarm(shell, selected);
  }
  async function loadScheduleShell(shell) {
    try {
      const matrix = await readMyProdSchedulePermissions(shell.port);
      if (shell.current()) applySchedulePermissions(shell, matrix);
    } catch (error) {
      if (!shell.current()) return;
      applySchedulePermissions(shell, cachedProdSchedulePermissions(shell.port));
      shell.status.textContent = error.message;
      const retry = appendProdScheduleElement(shell.root, "button", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => {
        retry.remove();
        shell.status.textContent = "Loading farm access\u2026";
        void loadScheduleShell(shell);
      }, { once: true });
    }
  }
  function mountManagersProdScheduleShell(host, port) {
    if (!host) return;
    const previous = mountedScheduleShells.get(host);
    const active = port.active();
    const matrix = active ? cachedProdSchedulePermissions(port) : null;
    if (active && previous?.port.owner === port.owner && previous?.port.username === port.username) {
      if (previous.matrix || matrix) applySchedulePermissions(previous, matrix);
      return;
    }
    disposeScheduleWorkspace(previous);
    host.replaceChildren();
    if (!active) return;
    const root = appendProdScheduleElement(host, "section");
    root.className = "staging-plant-health prod-schedule-shell";
    const status = appendProdScheduleElement(root, "p", "Loading farm access for " + port.farm + "\u2026");
    status.setAttribute("role", "status");
    const current = () => root.isConnected && port.active() && mountedScheduleShells.get(host)?.root === root;
    const shell = { root, port, status, current, native: usesNativeFarmSelection() };
    mountedScheduleShells.set(host, shell);
    renderScheduleShell(shell);
    if (matrix) applySchedulePermissions(shell, matrix);
    connectFarmEvents(shell, host);
    void loadScheduleShell(shell);
  }

  // src/ui/user-role-farm-schedule-drawer.js
  var mountedPermissionDrawers = /* @__PURE__ */ new WeakMap();
  function addPermissionSelect(parent, resource, value, disabled) {
    const label = appendProdScheduleElement(parent, "label", resource.label);
    const select = appendProdScheduleElement(label, "select");
    select.dataset.resource = resource.id;
    for (const level of PROD_SCHEDULE_LEVELS) {
      const option = appendProdScheduleElement(select, "option", level);
      option.value = level;
    }
    select.value = value;
    select.disabled = disabled;
  }
  function renderDrawerMatrix(drawer) {
    const { matrix, farm, fields: fields3 } = drawer;
    const selection = matrix.farms.find((entry) => entry.id === Number(farm.value));
    fields3.replaceChildren();
    for (const resource of matrix.resources) {
      addPermissionSelect(fields3, resource, selection.levels[resource.id], !matrix.editable || drawer.saving);
    }
    farm.disabled = drawer.saving;
  }
  function renderDrawerFarms(drawer, matrix) {
    drawer.matrix = matrix;
    drawer.farm.replaceChildren();
    for (const entry of matrix.farms) {
      const option = appendProdScheduleElement(drawer.farm, "option", entry.label);
      option.value = String(entry.id);
    }
    drawer.farm.hidden = false;
    renderDrawerMatrix(drawer);
    drawer.status.textContent = matrix.editable ? "" : "This account\u2019s Production Schedule permissions are fixed.";
  }
  async function loadDrawerMatrix(drawer) {
    const revision = ++drawer.revision;
    drawer.status.textContent = "Loading permissions\u2026";
    try {
      const matrix = await drawer.api.read(drawer.username);
      if (drawer.current() && revision === drawer.revision) renderDrawerFarms(drawer, matrix);
    } catch (error) {
      if (drawer.current() && revision === drawer.revision) drawer.status.textContent = error.message;
    }
  }
  async function saveDrawerPermission(drawer, input2) {
    const resource = input2.dataset.resource;
    if (!resource || !drawer.matrix?.editable || drawer.saving || !drawer.current()) return;
    const farm = Number(drawer.farm.value);
    const level = input2.value;
    drawer.saving = true;
    renderDrawerMatrix(drawer);
    drawer.status.textContent = "Saving permission\u2026";
    try {
      const matrix = await drawer.api.save(drawer.username, farm, resource, level);
      const saved = matrix.farms.find((entry) => entry.id === farm);
      if (saved?.levels[resource] !== level) throw new Error("The permission change could not be confirmed.");
      if (!drawer.current()) return;
      drawer.matrix = matrix;
      drawer.status.textContent = "Permission saved.";
    } catch (error) {
      if (drawer.current()) drawer.status.textContent = error.message;
    } finally {
      drawer.saving = false;
      if (drawer.current()) renderDrawerMatrix(drawer);
    }
  }
  function createPermissionDrawer(host, port, username) {
    const trigger = appendProdScheduleElement(host, "button", "Production Schedule permissions");
    trigger.type = "button";
    const dialog = appendProdScheduleElement(host, "dialog");
    dialog.className = "staging-plant-health prod-schedule-permission-drawer";
    dialog.setAttribute("aria-label", "Production Schedule permissions for " + username);
    appendProdScheduleElement(dialog, "h3", "Production Schedule permissions");
    const close = appendProdScheduleElement(dialog, "button", "Close");
    close.type = "button";
    close.addEventListener("click", () => dialog.close());
    const status = appendProdScheduleElement(dialog, "p");
    status.setAttribute("role", "status");
    const label = appendProdScheduleElement(dialog, "label", "Farm");
    const farm = appendProdScheduleElement(label, "select");
    farm.hidden = true;
    const fields3 = appendProdScheduleElement(dialog, "div");
    fields3.className = "prod-schedule-permission-fields";
    const current = () => dialog.isConnected && port.active() && dialog.open;
    const drawer = {
      api: createProdSchedulePermsApi(port),
      current,
      username,
      status,
      farm,
      fields: fields3,
      matrix: null,
      revision: 0,
      saving: false
    };
    trigger.addEventListener("click", () => {
      dialog.showModal();
      if (!drawer.saving) void loadDrawerMatrix(drawer);
    });
    farm.addEventListener("change", () => renderDrawerMatrix(drawer));
    fields3.addEventListener("change", (event) => {
      void saveDrawerPermission(drawer, event.target);
    });
    return dialog;
  }
  function mountUserRoleFarmScheduleDrawer(host, port, username) {
    if (!host || !port.active() || port.username !== "dylan_collyge" || !username) return;
    const previous = mountedPermissionDrawers.get(host);
    if (previous?.dialog.isConnected && previous.username === username && previous.owner === port.owner) return;
    previous?.wrapper.remove();
    const wrapper = appendProdScheduleElement(host, "div");
    const dialog = createPermissionDrawer(wrapper, port, username);
    mountedPermissionDrawers.set(host, { wrapper, dialog, username, owner: port.owner });
  }

  // src/ui/manager-prod-schedule-navigation.js
  function managerProdSchedulePort() {
    const owner = getSupabaseReadIdentityScope();
    const username = currentUser;
    const active = () => Boolean(owner && nativeAuthSessionActive && !borrowedHelpPreview() && owner === getSupabaseReadIdentityScope() && username === currentUser);
    return {
      owner,
      username,
      farm: getBloomscapesFarm(),
      active,
      send: (body) => postAppFunctionJson(APP_API_FUNCTION_URL, body, { timeoutMs: 1e4, label: "Production Schedule access" })
    };
  }
  function canViewManagerSchedule() {
    return managerProdScheduleAccess(managerProdSchedulePort(), () => {
      if (getCurrentVisibleViewId() === "managers") scheduleManagersRender(true);
    });
  }
  function mountManagerSchedule(root) {
    mountManagersProdScheduleShell(root, managerProdSchedulePort());
  }
  function mountManagerSchedulePermissions(root, username) {
    mountUserRoleFarmScheduleDrawer(root, managerProdSchedulePort(), username);
  }

  // src/core/staging-plant-health-client.js
  var levels = /* @__PURE__ */ new Set(["HIDDEN", "VIEW_ONLY", "FULL_EDIT"]);
  function expectFarm(receipt, farm) {
    if (receipt?.farm_code !== farm) throw new Error("The response did not confirm this farm.");
    return receipt;
  }
  function createStagingPlantHealthClient({ farm, active, send }) {
    async function command3(commandName, fields3) {
      if (!active()) throw new Error("The current farm has changed.");
      const result = await send({ action: "staging_plant_health", farm, command: commandName, fields: fields3 });
      if (!active()) throw new Error("The current farm has changed.");
      if (result?.ok !== true) throw new Error("Plant Health could not confirm the operation.");
      return result.data;
    }
    return {
      async permissions() {
        const data2 = expectFarm(await command3("permissions"), farm);
        if (!levels.has(data2.pest) || !levels.has(data2.scout)) throw new Error("Plant Health access could not be confirmed.");
        return data2;
      },
      async list(mode, cursor = {}, history2 = false) {
        const rows = await command3(mode === "scout" ? "scout_read" : "diagnostic_read", { ...cursor, history: history2 });
        if (!Array.isArray(rows)) throw new Error("Plant Health returned an invalid page.");
        return rows.map((row) => expectFarm(row, farm));
      },
      async saveScout(fields3) {
        const receipt = expectFarm(await command3("scout_create", fields3), farm);
        const identity = ["id", "locationcode", "itemcode", "contsize", "category", "scout_notes"];
        if (identity.some((key2) => receipt[key2] !== fields3[key2])) throw new Error("The Scout receipt did not confirm this report.");
        return receipt;
      },
      async referScout(id) {
        const receipt = expectFarm(await command3("diagnostic_create", { id }), farm);
        if (receipt.scout_id !== id) throw new Error("The diagnostic receipt did not confirm this report.");
        return receipt;
      },
      async review(row, status, diagnosis, notes) {
        const receipt = expectFarm(await command3("diagnostic_review", {
          id: row.id,
          expected_status: row.review_status,
          review_status: status,
          diagnosis,
          notes
        }), farm);
        if (receipt.id !== row.id || receipt.review_status !== status) {
          throw new Error("The diagnostic receipt did not confirm this review.");
        }
        return receipt;
      }
    };
  }
  async function readStagingReclassHistory({ farm, active, send }, cursor = {}) {
    if (!active()) return [];
    const result = await send({ action: "staging_reclass_office_history", farm, ...cursor });
    if (!active()) return [];
    if (result?.ok !== true || !Array.isArray(result.data) || result.data.some((row) => row.queue_farm !== farm)) throw new Error("Office history could not be verified.");
    return result.data;
  }

  // src/views/staging-plant-health.js
  var categories2 = ["Nutrients", "Grower", "Crew", "Pests", "Needs Graded", "Shearing", "Shotgun"];
  var commandLabels = {
    agreed: "Confirm diagnosis",
    disagreed_override: "Record revised diagnosis",
    sent_for_lab: "Refer to lab",
    lab_completed: "Record lab diagnosis"
  };
  var activePanels = /* @__PURE__ */ new WeakMap();
  function element(parent, tag2, text3 = "") {
    const node = parent.ownerDocument.createElement(tag2);
    node.textContent = text3;
    parent.append(node);
    return node;
  }
  function button2(parent, text3, handler) {
    const control = element(parent, "button", text3);
    control.type = "button";
    control.addEventListener("click", handler);
    return control;
  }
  function input(parent, name, caption, maxLength, required = false) {
    const label = element(parent, "label", caption);
    const field2 = element(label, maxLength > 500 ? "textarea" : "input");
    field2.name = name;
    field2.required = required;
    field2.maxLength = maxLength;
    return field2;
  }
  async function perform(ctx, control, work2) {
    control.disabled = true;
    ctx.status.textContent = "Working\u2026";
    try {
      const message = await work2();
      if (ctx.current()) ctx.status.textContent = message;
    } catch (error) {
      if (ctx.current()) ctx.status.textContent = error.message;
    } finally {
      control.disabled = false;
    }
  }
  function scoutForm(ctx, host) {
    const form = element(host, "form");
    input(form, "locationcode", "Location", 32, true);
    input(form, "itemcode", "Item code", 80, true);
    input(form, "contsize", "Container size", 32, true);
    const select = element(element(form, "label", "Category"), "select");
    select.name = "category";
    categories2.forEach((category) => element(select, "option", category));
    input(form, "scout_notes", "Scout notes", 8e3);
    const save = element(form, "button", "Save Scout report");
    let attempt;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const fields3 = Object.fromEntries(new FormData(form));
      const fingerprint = JSON.stringify(fields3);
      if (attempt?.fingerprint !== fingerprint) attempt = { fingerprint, id: crypto.randomUUID() };
      void perform(ctx, save, async () => {
        const row = await ctx.client.saveScout({ ...fields3, id: attempt.id });
        if (!ctx.current()) return "";
        attempt = null;
        if (JSON.stringify(Object.fromEntries(new FormData(form))) === fingerprint) form.reset();
        const target = renderScoutRow(ctx, row, ctx.rows);
        ctx.rows.prepend(target);
        return "Scout report saved.";
      });
    });
  }
  function renderScoutRow(ctx, row, list2) {
    const item = element(list2, "li");
    element(item, "strong", [row.locationcode, row.itemcode, row.contsize, row.category].join(" \xB7 "));
    if (row.scout_notes) element(item, "p", row.scout_notes);
    if (ctx.levels.pest === "FULL_EDIT" && row.category === "Pests") {
      const refer = button2(item, "Create diagnostic review", () => perform(ctx, refer, async () => {
        await ctx.client.referScout(row.id);
        refer.remove();
        return "Diagnostic review is ready.";
      }));
    }
    return item;
  }
  function reviewForm(ctx, row, item) {
    const statuses = row.review_status === "pending" ? ["agreed", "disagreed_override", "sent_for_lab"] : row.review_status === "sent_for_lab" ? ["lab_completed"] : [];
    if (!statuses.length) return;
    const form = element(item, "form");
    const select = element(element(form, "label", "Review action"), "select");
    for (const status of statuses) element(select, "option", commandLabels[status]).value = status;
    const diagnosis = input(form, "diagnosis", "Diagnosis", 500);
    const notes = input(form, "notes", "Review notes", 8e3);
    const save = element(form, "button", "Save review");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save.disabled) return;
      if (select.value !== "sent_for_lab" && !diagnosis.value.trim()) {
        ctx.status.textContent = "Enter the diagnosis before saving.";
        diagnosis.focus();
        return;
      }
      void perform(ctx, save, async () => {
        const confirmed2 = await ctx.client.review(row, select.value, diagnosis.value, notes.value);
        if (ctx.current()) item.replaceWith(diagnosticRow(ctx, { ...row, ...confirmed2 }));
        return "Diagnostic review saved.";
      });
    });
  }
  function diagnosticRow(ctx, row) {
    const item = ctx.root.ownerDocument.createElement("li");
    element(item, "strong", [row.locationcode, row.itemcode, row.contsize].join(" \xB7 "));
    element(item, "p", [row.review_status.replaceAll("_", " "), row.diagnosis, row.label_code].filter(Boolean).join(" \xB7 "));
    if (row.scout_notes) element(item, "p", row.scout_notes);
    if (ctx.levels.pest === "FULL_EDIT") reviewForm(ctx, row, item);
    return item;
  }
  function pagingCursor(mode, row) {
    return { before: mode === "scout" ? row.scouted_at : row.created_at, before_id: row.id };
  }
  function plantHealthTabs(ctx) {
    const buttons = element(ctx.root, "div");
    const modes = [["scout", "Scout Reports"], ["pest", "Pest Diagnostics"]];
    for (const [mode, label] of modes) {
      if (ctx.levels[mode] === "HIDDEN") continue;
      button2(buttons, label, () => selectMode2(ctx, mode));
    }
    ctx.body = element(ctx.root, "div");
    selectMode2(ctx, ctx.levels.scout !== "HIDDEN" ? "scout" : "pest");
  }
  function selectMode2(ctx, mode) {
    ctx.body.replaceChildren();
    const surface = element(ctx.body, "section");
    element(surface, "h3", mode === "scout" ? "Scout Reports" : "Pest Diagnostics");
    const current = () => ctx.current() && surface.isConnected;
    const panel = { ...ctx, current };
    if (mode === "scout" && panel.levels.scout === "FULL_EDIT") scoutForm(panel, surface);
    const history2 = mode === "scout" ? input(surface, "history", "Include expired reports", 0) : null;
    if (history2) history2.type = "checkbox";
    panel.rows = element(surface, "ul");
    const end = element(surface, "div");
    const retry = button2(surface, "Retry records", () => void loadRecords(state));
    const state = { panel, mode, history: history2, end, retry, generation: 0, remaining: true };
    const start = () => {
      state.generation++;
      state.remaining = true;
      state.cursor = void 0;
      panel.rows.replaceChildren();
      void loadRecords(state);
    };
    history2?.addEventListener("change", start);
    start();
  }
  async function loadRecords(state) {
    const { panel, mode, history: history2, retry, generation } = state;
    if (state.flight === generation || !state.remaining || !panel.current()) return;
    state.flight = generation;
    retry.hidden = true;
    const current = () => panel.current() && state.generation === generation;
    try {
      const page = await panel.client.list(mode, state.cursor, history2?.checked);
      if (!current()) return;
      const last = page.at(-1);
      state.remaining = page.length === 40 && last.id !== state.cursor?.before_id;
      state.cursor = last ? pagingCursor(mode, last) : void 0;
      hydrateFullList(
        panel.rows,
        page,
        (host, row) => appendPlantHealthRecord(panel, mode, host, row),
        { append: true, current }
      );
      panel.status.textContent = panel.rows.children.length ? "" : "No records in this farm.";
    } catch (error) {
      if (!current()) return;
      panel.status.textContent = error.message;
      retry.hidden = false;
    } finally {
      if (state.flight === generation) state.flight = void 0;
      if (current()) observeRecords(state);
    }
  }
  function observeRecords(state) {
    observeContinuousListEnd(state.end, state.remaining && state.retry.hidden ? () => loadRecords(state) : null);
  }
  function appendPlantHealthRecord(panel, mode, host, row) {
    const card2 = mode === "scout" ? renderScoutRow(panel, row, host) : diagnosticRow(panel, row);
    if (mode !== "scout") host.append(card2);
    if (card2) deferCardLayout(card2);
  }
  async function mountStagingPlantHealth(host, port) {
    if (activePanels.get(host)?.owner === port.owner) return;
    const root = host.ownerDocument.createElement("section");
    root.className = "staging-plant-health";
    activePanels.get(host)?.root.remove();
    activePanels.set(host, { root, owner: port.owner });
    const current = () => activePanels.get(host)?.root === root && host.isConnected && port.active();
    const client = createStagingPlantHealthClient(port);
    const levels2 = await client.permissions();
    if (!current() || levels2.pest === "HIDDEN" && levels2.scout === "HIDDEN") return;
    host.append(root);
    const status = element(root, "p");
    status.setAttribute("role", "status");
    plantHealthTabs({ root, status, current, client, levels: levels2 });
  }

  // src/views/grower/grower-eval-feed.js
  function notePhoto(value) {
    const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
    if (url?.protocol !== "https:") return null;
    const link = el("a", null, { href: url.href, target: "_blank", rel: "noopener noreferrer" });
    link.append(el("img", null, { src: url.href, alt: "Eval photo", loading: "lazy", referrerpolicy: "no-referrer" }));
    return link;
  }
  function noteCard(row, edit) {
    const card2 = el("article");
    deferCardLayout(card2);
    const block = row.blocknumber + row.blockalpha;
    card2.append(
      el("h3", row.variety || row.itemcode),
      el("p", [block, row.locationcode, row.lotcode, row.itemcode].filter(Boolean).join(" \xB7 ")),
      el("h4", "Note for Grower"),
      el("p", row.note_for_grower),
      el("h4", "Eval Spec"),
      el("p", row.eval_spec || "\u2014"),
      el("small", [row.created_by, new Date(row.created_at).toLocaleDateString()].join(" \xB7 "))
    );
    card2.append(...(row.eval_photo_urls || []).map(notePhoto).filter(Boolean));
    if (edit) card2.append(button("Edit Eval Note", () => edit(row, card2)));
    return card2;
  }
  function exactStockChoice(rows) {
    const select = el("select", null, { required: "" });
    select.append(el("option", "Select a location and lot", { value: "" }));
    for (const [index, row] of rows.entries()) {
      select.append(el("option", [row.locationcode, row.lotcode].filter(Boolean).join(" \xB7 "), { value: String(index) }));
    }
    return select;
  }
  function noteEditor(host, rows, service, active, saved) {
    const editing = rows[0]?.id;
    const form = el("form", null, { "data-grower-eval-editor": "" });
    const choice = editing ? null : exactStockChoice(rows);
    const note = el("textarea", rows[0]?.note_for_grower || "", { required: "", maxlength: "8000" });
    const spec = el("input", null, { value: rows[0]?.eval_spec || "" });
    const status = el("p", null, { role: "status" });
    const submit = el("button", "Save Eval Note", { type: "submit" });
    const discard = button("Cancel", () => form.remove());
    if (choice) form.append(field("Inventory location and lot", choice));
    form.append(field("Note for Grower", note), field("Eval Spec", spec), submit, discard, status);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!active() || submit.disabled || !note.value.trim() || choice?.value === "") return;
      submit.disabled = discard.disabled = true;
      try {
        const receipt = await service.saveNote(rows[Number(choice?.value || 0)], note.value.trim(), spec.value.trim() || null);
        if (active() && form.isConnected) saved(receipt, form);
      } catch {
        if (active()) status.textContent = "Eval Note could not be saved. Your draft is still open.";
      } finally {
        submit.disabled = discard.disabled = false;
      }
    };
    host.append(form);
    (choice || note).focus();
  }
  function evalFeed(service, active, writable) {
    const section = el("details", null, { "data-grower-eval-notes": "" });
    const list2 = el("div"), status = el("p", null, { role: "status" }), end = el("div");
    const retry = button("Retry Eval notes", load);
    retry.hidden = true;
    section.append(el("summary", "Eval Notes"), el("h2", "Eval Notes for Grower"), list2, status, end, retry);
    let offset = 0, pending = false, remaining = true;
    const current = () => active() && section.isConnected && section.open;
    const edit = writable ? (row, card2) => {
      if (card2.querySelector("form")) return;
      noteEditor(card2, [row], service, active, (receipt) => card2.replaceWith(noteCard(receipt, edit)));
    } : null;
    const draw = (host, row) => host.append(noteCard(row, edit));
    const observe = () => observeContinuousListEnd(end, current() && remaining && retry.hidden ? load : null);
    async function load() {
      if (!current() || pending || !remaining) return;
      pending = true;
      retry.hidden = true;
      try {
        const notes = await service.notes(offset);
        if (!active() || !section.isConnected) return;
        hydrateFullList(list2, notes, draw, { append: true, current: active });
        offset += notes.length;
        remaining = notes.length === growerNotePageSize;
        status.textContent = offset ? "" : "No Eval notes for this farm.";
      } catch {
        if (active()) status.textContent = "Eval notes could not be loaded.";
        retry.hidden = false;
      } finally {
        pending = false;
        observe();
      }
    }
    section.ontoggle = observe;
    return section;
  }
  function exactNoteRows(rows) {
    const records = rows.map((row) => ({
      itemcode: row.itemcode ?? row.ITEMCODE,
      blockalpha: row.blockalpha ?? row.BLOCKALPHA,
      blocknumber: row.blocknumber ?? row.BLOCKNUMBER,
      locationcode: row.locationcode ?? row.LOCATIONCODE,
      lotcode: row.lotcode ?? row.LOTCODE ?? null,
      variety: row.commonname ?? row.COMMONNAME ?? null
    }));
    return [...new Map(records.map((row) => [JSON.stringify([row.locationcode, row.lotcode]), row])).values()];
  }
  function appendEvalNoteAction(host, rows, service, active) {
    host.append(button("Add Eval Note", () => {
      if (!active() || host.querySelector("form")) return;
      const distinct = exactNoteRows(rows());
      if (!distinct.length) {
        host.append(el("p", "No current locations match this crop.", { role: "status" }));
        return;
      }
      noteEditor(
        host,
        distinct,
        service,
        () => host.isConnected && active(),
        (receipt, form) => form.replaceWith(el("p", "Eval Note saved for " + receipt.locationcode + ".", { role: "status" }))
      );
    }));
  }

  // src/views/grower/grower-block-groups.js
  var natural2 = new Intl.Collator(void 0, { numeric: true });
  function least(prior, next) {
    return [prior, next].filter(Boolean).sort()[0] || "";
  }
  function blockNumberLabel(group) {
    return group.alpha + "." + group.number;
  }
  function addCrop(group, row, itemcode) {
    const prior = group.items.get(itemcode);
    const locations = prior?.locations ?? /* @__PURE__ */ new Set();
    const location = row.locationcode || row.LOCATIONCODE;
    if (location) locations.add(location);
    group.items.set(itemcode, {
      itemcode,
      locations,
      variety: least(prior?.variety, row.variety || row.COMMONNAME || row.commonname),
      sale_year: least(prior?.sale_year, String(row.sale_year || row.SALEYEAR || row.saleyear || "")),
      container_size: least(prior?.container_size, row.container_size || row.CONTSIZE || row.contsize)
    });
  }
  function groupIndex(inventory) {
    const groups = /* @__PURE__ */ new Map();
    for (const row of inventory) {
      const block = blockOf(row), itemcode = row.itemcode || row.ITEMCODE;
      if (!block || !itemcode) continue;
      const key2 = JSON.stringify([block.alpha, block.number]);
      if (!groups.has(key2)) groups.set(key2, { ...block, items: /* @__PURE__ */ new Map() });
      addCrop(groups.get(key2), row, itemcode);
    }
    return [...groups.values()].sort((a, b) => natural2.compare(blockNumberLabel(a), blockNumberLabel(b)));
  }
  function inspectionIndex(rows) {
    const records = /* @__PURE__ */ new Map();
    for (const row of [...rows].sort((a, b) => Date.parse(b.inspected_at) - Date.parse(a.inspected_at) || a.id.localeCompare(b.id))) {
      const key2 = JSON.stringify([row.blockalpha, row.blocknumber, row.itemcode]);
      if (!records.has(key2)) records.set(key2, []);
      records.get(key2).push(row);
    }
    return records;
  }
  function cropSearch(query) {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return (crop, group) => {
      if (!terms.length) return true;
      const text3 = [crop.variety, crop.itemcode, group.alpha, group.label, blockNumberLabel(group), ...crop.locations || []].join(" ").toLowerCase();
      return terms.every((term) => text3.includes(term));
    };
  }
  function matchCrop(crop, group, matches, filters2, now) {
    if (filters2.year && crop.sale_year !== filters2.year || filters2.size && crop.container_size !== filters2.size) return null;
    if (filters2.category && !matches.some((row) => row.category === filters2.category)) return null;
    if (!filters2.matches(crop, group)) return null;
    const active = !filters2.readOnlyHistory && matches.find((row) => Date.parse(row.expires_at) > now && (!filters2.category || row.category === filters2.category));
    return { ...crop, active };
  }
  function blockGroups(groups, rows, filters2) {
    const records = inspectionIndex(rows), alphas = /* @__PURE__ */ new Map(), now = Date.now();
    for (const group of groups) {
      const crops = [...group.items.values()].map((crop) => {
        const matches = records.get(JSON.stringify([group.alpha, group.number, crop.itemcode])) || [];
        return matchCrop(crop, group, matches, filters2, now);
      }).filter(Boolean).sort((a, b) => natural2.compare(a.variety, b.variety) || natural2.compare(a.itemcode, b.itemcode));
      if (!crops.length) continue;
      if (!alphas.has(group.alpha)) alphas.set(group.alpha, []);
      alphas.get(group.alpha).push({ ...group, crops });
    }
    return alphas;
  }
  function pill(label, action) {
    const control = button(label, action);
    control.className = "drive-excel-filter-pill";
    return control;
  }
  function choicePill(label, select) {
    const menu = el("div", null, { class: "grower-filter-options", popover: "auto", "aria-label": label });
    const trigger = pill(label, open);
    trigger.setAttribute("aria-expanded", "false");
    menu.ontoggle = (event) => trigger.setAttribute("aria-expanded", String(event.newState === "open"));
    let selected = "";
    function open() {
      const box = trigger.getBoundingClientRect();
      menu.style.setProperty("--grower-filter-x", Math.min(box.left, innerWidth - 208) + "px");
      menu.style.setProperty("--grower-filter-y", Math.min(box.bottom + 5, innerHeight - 240) + "px");
      menu.togglePopover();
    }
    function choose(value) {
      selected = value;
      trigger.textContent = value ? label + " \xB7 " + value : label;
      for (const node of menu.children) node.setAttribute("aria-pressed", String(node.dataset.value === value));
      menu.hidePopover();
      trigger.focus();
      select(value);
    }
    function choices2(entries) {
      menu.replaceChildren(...["", ...entries].map((value) => {
        const option = button(value || "All", () => choose(value));
        option.dataset.value = value;
        option.setAttribute("aria-pressed", String(value === selected));
        return option;
      }));
    }
    return { trigger, menu, choices: choices2 };
  }
  function togglePill(label, change) {
    const control = pill(label, () => {
      const enabled = control.getAttribute("aria-pressed") !== "true";
      control.setAttribute("aria-pressed", String(enabled));
      change(enabled);
    });
    control.setAttribute("aria-pressed", "false");
    return control;
  }
  function filterBar(filters2, change, toggleNotes, { issueCategories = categories, label = "Grower filters" } = {}) {
    const bar = el("div", null, { class: "drive-toolbar-rail grower-filter-rail", "aria-label": label });
    const category = choicePill("Category", (value) => {
      filters2.category = value;
      change(false);
    });
    const year = choicePill("Sale Year (SY)", (value) => {
      filters2.year = value;
      change(false);
    });
    const size = choicePill("Container Size", (value) => {
      filters2.size = value;
      change(false);
    });
    const history2 = togglePill("Show Everything", (enabled) => {
      filters2.history = enabled;
      change(true);
    });
    category.choices(issueCategories);
    bar.append(category.trigger, year.trigger, size.trigger, history2);
    if (toggleNotes) bar.append(togglePill("Eval Notes", toggleNotes));
    function choices2(rows) {
      year.choices(uniqueValues(rows, "sale_year"));
      size.choices(uniqueValues(rows, "container_size"));
    }
    return { bar, choices: choices2, menus: [category.menu, year.menu, size.menu] };
  }
  function uniqueValues(rows, field2) {
    return [...new Set(rows.map((row) => row[field2]).filter(Boolean))].sort((a, b) => a.localeCompare(b, void 0, { numeric: true }));
  }

  // src/views/grower/grower-inspection-modal.js
  function locationLabel(crop) {
    const block = [crop.blockalpha, crop.blocknumber].filter(Boolean).join(".");
    const locations = [...crop.locations || []];
    return locations.length === 1 ? locations[0] : block || "\u2014";
  }
  function quantity(value) {
    return value == null ? "\u2014" : Number(value).toLocaleString();
  }
  function itemDetailHeader(crop, subtitle) {
    const header = el("header", null, { class: "grower-detail-header" });
    const title = el("div", null, { class: "grower-detail-title text-[#007a4d]" });
    title.append(
      el("h1", crop.variety || crop.itemcode, { class: "text-2xl font-black leading-none" }),
      el("p", crop.container_size || "\u2014", { class: "font-black text-xl leading-none" })
    );
    const stock = "On Hand " + quantity(crop.aggregated_on_hand) + " / Avail " + quantity(crop.aggregated_available);
    const info = [locationLabel(crop), crop.itemcode, "SY " + (crop.sale_year || "\u2014"), stock].join(" \xB7 ");
    header.append(title, el("p", subtitle ?? info, { class: "detail-meta-line grower-detail-summary" }));
    return header;
  }
  function refreshChrome() {
    if (typeof syncGlobalHeaderChrome === "function") syncGlobalHeaderChrome({ reason: "grower-item-detail", force: true });
  }
  function setScroll(top) {
    if (typeof setMainAreaScrollTop === "function") setMainAreaScrollTop(top);
  }
  function mountInspectionInViewport(frame, browse, detail, back, label = "Grower Detail") {
    const scroll = typeof getMainAreaScrollTop === "function" ? getMainAreaScrollTop() : 0;
    const search = el("input", null, {
      type: "search",
      class: "sr-only",
      "data-grower-search": "",
      placeholder: label,
      "aria-label": label,
      tabindex: "-1",
      readonly: ""
    });
    const target = button(null, back);
    target.className = "grower-detail-back-target";
    target.dataset.secondaryBack = "true";
    target.setAttribute("aria-hidden", "true");
    target.tabIndex = -1;
    detail.prepend(search);
    detail.append(target);
    browse.hidden = true;
    frame.append(detail);
    setScroll(0);
    refreshChrome();
    const headerSearch = document.getElementById("global-header-search-slot")?.querySelector('input[aria-label="' + label + '"]');
    if (headerSearch) headerSearch.readOnly = true;
    document.getElementById("global-header-inline-back")?.focus({ preventScroll: true });
    return () => {
      const wasVisible = detail.isConnected && !detail.closest("[hidden],.hidden");
      if (headerSearch) headerSearch.readOnly = false;
      detail.remove();
      browse.hidden = false;
      if (!wasVisible) return;
      setScroll(scroll);
      refreshChrome();
    };
  }
  function assertActive(active) {
    if (!active()) throw new Error("The Grower session has changed.");
  }
  async function saveInspectionDraft(service, draft, progress) {
    const { crop, row, entries, spec, photos, receipts, active } = draft;
    for (const { category, notes } of entries) {
      assertActive(active);
      let receipt = receipts.get(category);
      if (!receipt) {
        progress("Saving " + category + "\u2026");
        const saved = await service.save(row?.id, crop, category, notes, spec);
        receipt = { id: saved.id, attached: 0 };
        receipts.set(category, receipt);
      }
      while (receipt.attached < photos.length) {
        assertActive(active);
        const file = photos[receipt.attached];
        progress("Attaching " + file.name + " to " + category + "\u2026");
        await service.upload(receipt.id, file);
        receipt.attached++;
      }
    }
  }
  function issueFields(options, { label, initialCategory, initialNotes = "" }) {
    const group = el("fieldset", null, { class: "grower-issues" });
    const chips = el("div", null, { class: "grower-issue-chips" });
    const notes = el("div");
    const selected = new Set(initialCategory ? [initialCategory] : []);
    const editors = new Map(options.map((category) => [category, field(
      category + " \u2014 " + label,
      el("textarea", initialNotes, { class: "input-field resize-y dark:bg-[var(--bg-surface)] dark:text-[var(--text-main)] dark:border-[var(--border-subtle)]", maxlength: "8000", rows: "3" })
    )]));
    group.append(el("legend", "Issue Category", { class: "grower-detail-micro text-[10px] font-bold text-gray-500 uppercase" }), chips, notes);
    for (const category of options) {
      const chip = button(category, () => {
        if (initialCategory) return;
        if (selected.has(category)) selected.delete(category);
        else selected.add(category);
        chip.setAttribute("aria-pressed", String(selected.has(category)));
        editors.get(category).hidden = !selected.has(category);
      });
      chip.setAttribute("aria-pressed", String(selected.has(category)));
      if (initialCategory) chip.disabled = true;
      chips.append(chip);
      const editor = editors.get(category);
      editor.hidden = !selected.has(category);
      notes.append(editor);
    }
    const values = () => options.filter((category) => selected.has(category)).map((category) => ({
      category,
      notes: editors.get(category).querySelector("textarea").value
    }));
    return { group, values };
  }
  function shearListButton(shear, detail, status) {
    const shearButton = button("Add to Shear List", () => shear(detail, status, shearButton));
    shearButton.className = "mt-3 w-full rounded-xl border border-lime-200 bg-lime-50 px-4 py-3 text-[11px] font-black uppercase tracking-[0.14em] text-lime-800 shadow-sm active:scale-95";
    shearButton.prepend(el("i", null, { class: "ph-bold ph-scissors mr-1 text-base align-middle", "aria-hidden": "true" }));
    return shearButton;
  }
  function saveHandler(close, form, controls, state) {
    const { fields: fields3, status, submit, issues, spec, photos } = controls;
    const { service, crop, row, active, receipts } = state;
    return async (event) => {
      event.preventDefault();
      if (submit.disabled || !active()) return;
      const entries = issues.values();
      if (!entries.length) {
        status.textContent = "Select at least one issue category.";
        issues.group.querySelector("button").focus();
        return;
      }
      form.setAttribute("aria-busy", "true");
      fields3.disabled = submit.disabled = true;
      status.textContent = "Saving inspection\u2026";
      try {
        if (!writer(await service.access()) || !active()) throw new Error("Edit permission is required.");
        await saveInspectionDraft(
          service,
          { crop, row, entries, spec: spec.value, photos: photos.files(), receipts, active },
          (message) => {
            status.textContent = message;
          }
        );
        if (active()) close();
      } catch (error) {
        status.textContent = receipts.size ? "Save incomplete. Retry to finish attaching photos and saving categories. " + error.message : error.message;
        if (receipts.size) submit.textContent = "Retry save";
      } finally {
        fields3.disabled = receipts.size > 0;
        submit.disabled = false;
        form.removeAttribute("aria-busy");
      }
    };
  }
  function inspectionControls(row) {
    const form = el("form", null, { class: "grower-detail-content" });
    const fields3 = el("fieldset"), actions = el("div", null, { class: "grower-inspection-actions" });
    const status = el("p", null, { role: "status" }), submit = el("button", "Save inspection", {
      type: "submit",
      class: "w-full bg-[#007a4d] text-white font-bold py-4 rounded-xl shadow-lg active:scale-95 transition-transform uppercase"
    });
    const issues = issueFields(
      row ? [row.category] : categories.filter((category) => category !== "Shearing"),
      { label: "Grower Notes", initialCategory: row?.category, initialNotes: row?.grower_notes }
    );
    const photos = inspectionPhotos(row?.photos?.length || 0);
    const spec = el("input", null, {
      type: "text",
      value: row?.average_spec || "",
      class: "input-field dark:bg-[var(--bg-surface)] dark:text-[var(--text-main)] dark:border-[var(--border-subtle)]",
      placeholder: "e.g. 24-30 inch"
    });
    fields3.append(photos.group, field("Average Spec", spec), issues.group);
    actions.append(status, submit);
    form.append(fields3, actions);
    return { form, fields: fields3, status, submit, issues, spec, photos };
  }
  function inspectionDetail(frame, browse, state, refresh, shear) {
    if (!state.active() || frame.querySelector("[data-grower-item-detail]")) return;
    const { crop, row } = state;
    const label = row ? "Edit inspection" : "New inspection";
    const detail = el("section", null, { class: "grower-item-detail", "data-grower-item-detail": "", "aria-label": label });
    const controls = inspectionControls(row);
    const { form, fields: fields3, submit, photos, status } = controls;
    const receipts = /* @__PURE__ */ new Map();
    const opener = state.opener || document.activeElement;
    const dispose = () => {
      photos.dispose();
      releaseViewport();
    };
    function close() {
      dispose();
      if (!state.active()) return;
      opener?.focus({ preventScroll: true });
      if (receipts.size) void refresh();
    }
    const header = itemDetailHeader(crop);
    if (shear) fields3.append(shearListButton(shear, detail, status));
    detail.addEventListener("grower-detail-dispose", dispose, { once: true });
    detail.append(header, form);
    form.onsubmit = saveHandler(close, form, controls, { ...state, receipts, active: () => state.active() && detail.isConnected });
    const releaseViewport = mountInspectionInViewport(frame, browse, detail, () => {
      if (!submit.disabled) close();
    });
  }

  // src/views/grower/grower-workspace.js
  function alphaRows(alphas, select) {
    return Array.from(alphas, ([alpha, groups]) => alphaRow(alpha, groups, () => select(alpha)));
  }
  function numberRows(blocks, select) {
    return blocks.map((group) => numberRow(group, () => select(group.alpha, group.number)));
  }
  function blockDrill(area, totals, edit, noteAction, label = "Grower") {
    const crumb = el("nav", null, { "aria-label": label + " block breadcrumb", hidden: "" });
    const list2 = el("div", null, { class: "grower-drill-list" });
    let alphas = /* @__PURE__ */ new Map(), alpha = "", number2 = "";
    const back = button("\u2039 Back", () => select(number2 ? alpha : ""));
    back.dataset.secondaryBack = "true";
    const path = el("span");
    crumb.append(back, path);
    area.append(crumb, list2);
    function select(nextAlpha, nextNumber = "") {
      alpha = nextAlpha;
      number2 = nextNumber;
      paint2();
      if (crumb.hidden) list2.querySelector("button")?.focus({ preventScroll: true });
      else back.focus({ preventScroll: true });
    }
    function paint2() {
      const blocks = alphas.get(alpha);
      const block = blocks?.find((group) => group.number === number2);
      crumb.hidden = !alpha;
      path.textContent = [label, alpha, block && blockNumberLabel(block)].filter(Boolean).join(" \u203A ");
      list2.replaceChildren();
      if (!alphas.size) {
        list2.append(el("p", "No matching blocks."));
        return;
      }
      if (block) {
        void renderCrops(list2, block, totals, edit, noteAction);
        return;
      }
      const rows = blocks ? numberRows(blocks, select) : alphaRows(alphas, select);
      list2.append(...rows);
    }
    return (groups) => {
      alphas = groups;
      if (!alphas.has(alpha)) alpha = "";
      if (!alpha || !alphas.get(alpha).some((group) => group.number === number2)) number2 = "";
      paint2();
    };
  }
  async function loadInventory(context, current) {
    if (context.inventory().length || !current()) return;
    await context.pendingInventory();
    if (context.inventory().length || !current()) return;
    const loaded = await hydrateColdSource("master");
    if (!loaded && current() && !context.inventory().length) throw new Error("Inventory has not loaded.");
  }
  function groupButton(markup, open) {
    const template = el("template");
    template.innerHTML = markup;
    const source = template.content.firstElementChild;
    const row = button(null, open);
    row.className = source.className;
    row.setAttribute("aria-label", source.getAttribute("aria-label"));
    row.append(...source.childNodes);
    return row;
  }
  function alphaRow(alpha, groups, open) {
    const crops = groups.reduce((count, group) => count + group.crops.length, 0);
    const markup = renderDriveBlockGroupCard({ block: alpha, rowCount: crops, blockNumberCount: groups.length });
    const row = groupButton(markup.replace(" Rows &bull; ", " Crops &bull; "), open);
    row.dataset.growerAlpha = alpha;
    return row;
  }
  function numberRow(group, open) {
    const markup = renderDriveLocationGroupCard({ location: blockNumberLabel(group), rowCount: group.crops.length });
    const row = groupButton(markup.replace(" Rows", " Crops"), open);
    row.dataset.growerBlock = group.number;
    return row;
  }
  function cropMetric(label, value) {
    const chip = el("span", null, { class: "app-card-qty-chip" });
    chip.append(
      el("span", label, { class: "app-card-qty-label" }),
      el("strong", value == null ? "\u2014" : Number(value).toLocaleString(), { class: "app-card-qty-value" })
    );
    return chip;
  }
  function cropCard(crop, edit) {
    const card2 = edit ? button(null, (event) => edit(crop, null, event.currentTarget)) : el("article");
    card2.className = "crop app-smart-card app-smart-card--inventory app-drive-compact-card app-inventory-card-overhaul rounded-xl border shadow-sm";
    card2.dataset.growerCrop = crop.itemcode;
    const metrics2 = el("div", null, { class: "app-card-qty-row" });
    metrics2.append(cropMetric("On Hand", crop.aggregated_on_hand), cropMetric("Available", crop.aggregated_available));
    card2.append(
      el("strong", crop.variety, { class: "app-card-title" }),
      el("span", crop.itemcode + " \xB7 SY " + (crop.sale_year || "\u2014") + " \xB7 " + (crop.container_size || "\u2014")),
      metrics2
    );
    return card2;
  }
  function cropActions(crop, record2, edit, noteAction) {
    const card2 = cropCard(crop, edit);
    if ((!record2 || !edit) && !noteAction) return card2;
    const actions = el("div", null, { class: "grower-crop-actions" });
    actions.append(card2);
    if (noteAction) noteAction(actions, crop);
    if (!record2 || !edit) return actions;
    const modify = button("Edit inspection", (event) => edit(crop, record2, event.currentTarget));
    modify.setAttribute("aria-label", "Edit inspection for " + crop.variety);
    actions.append(modify);
    return actions;
  }
  async function renderCrops(list2, group, totals, edit, noteAction) {
    const result = el("div", "Loading crop totals\u2026", { "role": "status" });
    list2.append(result);
    try {
      const rows = await totals(group);
      if (!result.isConnected) return;
      const current = new Map(rows.map((row) => [row.itemcode, row]));
      const cards = group.crops.filter((crop) => current.has(crop.itemcode)).map((crop) => cropActions({ ...current.get(crop.itemcode), locations: crop.locations }, crop.active, edit, noteAction));
      result.replaceChildren(...cards.length ? cards : ["No current crops in this block."]);
      result.removeAttribute("role");
    } catch {
      if (result.isConnected) result.replaceChildren(button("Retry crop totals", () => {
        result.remove();
        void renderCrops(list2, group, totals, edit, noteAction);
      }));
    }
  }
  function exactCropRows(inventory, crop) {
    return inventory.filter((row) => {
      const block = blockOf(row);
      return block?.alpha === crop.blockalpha && block?.number === crop.blocknumber && (row.ITEMCODE || row.itemcode) === crop.itemcode && (row.LOCATIONCODE || row.locationcode);
    }).map((row) => resolveCanonicalInventoryRow(row)).filter(Boolean);
  }
  function returnToInspection(detail, modal, active, trigger) {
    const observer = new MutationObserver(() => {
      if (!modal.classList.contains("hidden") && active()) return;
      observer.disconnect();
      if (!active() || !detail.isConnected) return;
      detail.hidden = false;
      trigger.focus({ preventScroll: true });
    });
    detail.addEventListener("grower-detail-dispose", () => observer.disconnect(), { once: true });
    observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
    detail.hidden = true;
  }
  function growerShearAction(inventory, crop, active) {
    return (detail, status, trigger) => {
      if (!active()) return;
      const modal = document.getElementById("shear-list-modal");
      if (!modal || typeof openShearListModal !== "function") {
        status.textContent = "Shear List is unavailable.";
        return;
      }
      if (!canCreateShearLocationInquiry()) {
        status.textContent = "Your account cannot create Shear List inquiries.";
        return;
      }
      const matches = exactCropRows(inventory(), crop);
      if (!matches.length) {
        status.textContent = "No current inventory locations match this crop and block.";
        return;
      }
      openShearListModal(matches);
      if (!modal.classList.contains("hidden")) returnToInspection(detail, modal, active, trigger);
    };
  }
  function reportsArea(service, active, edit) {
    const history2 = el("details"), archive = el("div");
    let records = [];
    const mounted2 = () => active() && history2.open;
    const draw = (host, row) => {
      const change = edit ? () => edit(row, row) : null;
      const card2 = inspectionCard(row, service.totals, service, mounted2, change);
      deferCardLayout(card2);
      host.append(card2);
    };
    function paint2() {
      if (mounted2()) hydrateFullList(archive, records, draw, { current: mounted2 });
      else {
        cancelListHydration(archive);
        archive.replaceChildren();
      }
    }
    history2.ontoggle = paint2;
    history2.append(el("summary", "Inspection reports"), archive);
    return { history: history2, update(found) {
      records = found;
      paint2();
    } };
  }
  function mountCropBrowser(frame, service, context, access) {
    const area = el("section", null, { "aria-label": "Crop Inspections" });
    const status = el("p", null, { role: "status" });
    const browse = el("div");
    const active = () => frame.isConnected && context.active();
    let rows = [], revision = 0, groups = groupIndex(context.inventory());
    const filters2 = { category: "", year: "", size: "", history: false, matches: cropSearch("") };
    const filter = filterBar(filters2, (changed) => {
      if (changed) void refresh();
      else paint2();
    });
    const edit = writer(access) ? (crop, row, opener) => inspectionDetail(
      frame,
      area,
      { service, crop, row, active, opener },
      refresh,
      growerShearAction(context.inventory, crop, active)
    ) : null;
    const reports = reportsArea(service, active, edit);
    const search = el("input", null, {
      type: "search",
      class: "input-field",
      "data-grower-search": "",
      placeholder: "Search Names or Locs...",
      "aria-label": "Search Names or Locs...",
      autocomplete: "off",
      enterkeyhint: "search"
    });
    search.oninput = () => {
      filters2.matches = cropSearch(search.value);
      paint2();
    };
    area.append(search, filter.bar, ...filter.menus, status, browse, reports.history);
    const canWriteNote = access.edit_note_for_grower === "Y";
    const noteAction = canWriteNote ? (host, crop) => appendEvalNoteAction(host, () => exactCropRows(context.inventory(), crop), service, active) : null;
    area.append(evalFeed(service, active, canWriteNote));
    const render = blockDrill(browse, service.totals, edit, noteAction);
    function paint2() {
      render(blockGroups(groups, rows, filters2));
      reports.update(filterRows(rows, filters2));
    }
    async function refresh() {
      const epoch = ++revision;
      status.textContent = "Loading Grower blocks\u2026";
      const current = () => epoch === revision && active();
      try {
        const [found] = await Promise.all([service.inspections(filters2.history), loadInventory(context, current)]);
        if (!current()) return;
        rows = found;
        groups = groupIndex(context.inventory());
        filter.choices([...groups.flatMap((group) => [...group.items.values()]), ...rows]);
        status.textContent = "";
        paint2();
      } catch {
        if (current()) status.replaceChildren("Grower data could not be refreshed. ", button("Retry", refresh));
      }
    }
    frame.append(area);
    paint2();
    void refresh();
  }
  function mountGrowerWorkspace(panel, context, access) {
    const frame = el("section", null, { class: "grower-workspace-drill", "aria-label": "Grower" });
    panel.append(frame);
    mountCropBrowser(frame, growerService(context), context, access);
  }

  // src/ui/staging-production-home.js
  var icons = {
    grower: "M12 22v-9m0 3C5 16 3 11 3 5c6 0 10 3 9 11Zm0-3c0-6 3-9 9-10 1 6-2 10-9 10Z",
    pest: "M8 7V5l4-3 4 3v2M7 9 3 6m14 3 4-3M6 13H2m16 0h4M7 17l-4 3m14-3 4 3M12 7v14m0 0c-4 0-6-3-6-7s2-7 6-7 6 3 6 7-2 7-6 7Z",
    review: "M10 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8Zm6-2 5 5M7 10l2 2 4-4",
    scout: "M9 5H5v16h14V5h-4M9 3h6v4H9V3Zm-1 9h8m-8 4h6"
  };
  function tile(key2, title, open) {
    const control = button(null, open);
    control.className = "home-module-tile";
    control.dataset.productionTile = key2;
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    for (const [name, value] of Object.entries({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })) {
      icon.setAttribute(name, value);
    }
    const line = document.createElementNS(ns, "path");
    line.setAttribute("d", icons[key2]);
    icon.append(line);
    control.append(icon, el("span", title));
    return control;
  }
  function refreshChrome2() {
    if (typeof setMainAreaScrollTop === "function") setMainAreaScrollTop(0);
    if (typeof syncGlobalHeaderChrome === "function") syncGlobalHeaderChrome({ reason: "production-hub", force: true });
  }
  function mountPanel(frame, grid, key2, label, mount, control) {
    const panel = el("section", null, { "data-production-panel": key2, "aria-label": label });
    const back = button(null, () => {
      panel.hidden = true;
      grid.hidden = false;
      refreshChrome2();
      control.focus({ preventScroll: true });
    });
    back.className = "grower-detail-back-target";
    back.dataset.secondaryBack = "true";
    back.setAttribute("aria-hidden", "true");
    back.tabIndex = -1;
    panel.append(back);
    frame.append(panel);
    mount(panel);
    return panel;
  }
  function appendHubTile(frame, grid, [key2, label, mount]) {
    let panel;
    const control = tile(key2, label, () => {
      panel ??= mountPanel(frame, grid, key2, label, mount, control);
      grid.hidden = true;
      panel.hidden = false;
      panel.dispatchEvent(new Event("production-panel-enter"));
      refreshChrome2();
    });
    grid.append(control);
  }
  function mountProductionTileHub(frame, title, choices2) {
    const grid = el("div", null, { "data-production-hub": "", "aria-label": title, role: "group" });
    frame.append(grid);
    for (const choice of choices2) appendHubTile(frame, grid, choice);
    return grid;
  }
  var productionUsers = /* @__PURE__ */ new Set(["dylan_collyge", "matt_stubblefield", "matt_stubblefiled", "jason_brown", "libby_armstrong"]);
  var permissions;
  function scope(context) {
    return context?.active() && productionUsers.has(context.username) ? context.owner + "/" + context.farm : "";
  }
  async function readProductionPermissions(context) {
    const { grower, pest } = await readStagingProductionPermissions(context);
    return { grower, pest, visible: grower?.view_grower_tab === "Y" || pest.pest !== "HIDDEN" || pest.scout !== "HIDDEN" };
  }
  function checkStagingProductionAccess(context, refresh) {
    const key2 = scope(context);
    if (!key2) {
      permissions = null;
      return;
    }
    if (permissions?.key === key2 && (permissions.value || permissions.pending || permissions.retryAfter > Date.now())) return;
    const state = permissions = { key: key2, pending: true, value: null, retryAfter: 0 };
    void readProductionPermissions(context).then((value) => {
      if (permissions !== state || scope(context) !== key2) return;
      state.value = value;
      refresh();
    }).catch(() => {
      if (permissions === state && scope(context) === key2) state.retryAfter = Date.now() + 3e4;
    }).finally(() => {
      state.pending = false;
    });
  }
  function stagingProductionAllowed(context) {
    return Boolean(permissions?.key === scope(context) && permissions?.value?.visible);
  }
  function mountProductionPest(panel, context) {
    void mountStagingPlantHealth(panel, context).catch((error) => {
      if (context.active() && panel.isConnected) panel.append(el("p", error.message, { role: "status" }));
    });
  }
  function mountStagingProduction(root, context) {
    if (!stagingProductionAllowed(context)) return false;
    const key2 = scope(context);
    if (root.dataset.productionScope === key2 && root.firstElementChild) return true;
    root.querySelector("[data-grower-item-detail]")?.dispatchEvent(new Event("grower-detail-dispose"));
    root.replaceChildren();
    const { grower, pest } = permissions.value;
    const frame = el("section", null, { class: "grower-workspace-drill", "aria-label": "Production" });
    const scoped = { ...context, active: () => context.active() && frame.isConnected };
    const choices2 = [];
    if (grower?.view_grower_tab === "Y") choices2.push(["grower", "Grower", (panel) => mountGrowerWorkspace(panel, scoped, grower)]);
    if (pest.pest !== "HIDDEN" || pest.scout !== "HIDDEN") choices2.push(["pest", "Pest Control", (panel) => mountProductionPest(panel, scoped)]);
    root.append(frame);
    mountProductionTileHub(frame, "Production modules", choices2);
    root.dataset.productionScope = key2;
    return true;
  }

  // src/ui/staging-operations.js
  var officeMounts = /* @__PURE__ */ new WeakMap();
  function add2(parent, name, text3) {
    const node = parent.ownerDocument.createElement(name);
    node.textContent = text3;
    parent.append(node);
    return node;
  }
  function showInquiry(item, row, inquiry) {
    add2(item, "p", [inquiry.sourceLocation, "Inquiry", row.queue_farm + " Data Entry"].filter(Boolean).join(" \xB7 "));
    const actions = Array.isArray(inquiry.requestActions) ? inquiry.requestActions.join(", ") : "";
    add2(item, "p", actions || "Item inquiry");
    if (inquiry.explanation) add2(item, "p", inquiry.explanation);
  }
  function showSplit(list2, row) {
    const split = row.split_receipt;
    const fields3 = split.destinationFields || {};
    const item = add2(list2, "li", "");
    deferCardLayout(item);
    add2(item, "strong", [row.source_farm, split.itemcode, split.sourceLot].filter(Boolean).join(" \xB7 "));
    if (split.kind === "inquiry") {
      showInquiry(item, row, split);
      return;
    }
    add2(item, "p", [
      split.sourceLocation,
      split.destinationLocation,
      split.destinationSeason,
      split.quantity + " moved",
      split.status
    ].filter(Boolean).join(" \xB7 "));
    if (row.source_farm !== row.queue_farm) add2(item, "p", row.queue_farm + " Data Entry");
    if (fields3.holdstopcode) add2(item, "p", fields3.holdstopcode + " \xB7 " + fields3.holdstopreason);
    if (fields3.locationnote) add2(item, "p", fields3.locationnote);
  }
  function createOfficeHistory(host, port) {
    const details = add2(host, "details", "");
    details.className = "staging-plant-health";
    add2(details, "summary", "Reclass history");
    const status = add2(details, "p", "");
    status.setAttribute("role", "status");
    const list2 = add2(details, "ul", "");
    const end = add2(details, "div", "");
    const retry = add2(details, "button", "Retry Reclass history");
    retry.type = "button";
    retry.hidden = true;
    let cursor, pending = false, remaining = true;
    const current = () => details.isConnected && port.active();
    const observe = () => observeContinuousListEnd(end, current() && details.open && remaining && retry.hidden ? load : null);
    async function load() {
      if (pending || !remaining || !current() || !details.open) return;
      pending = true;
      retry.hidden = true;
      status.textContent = "Loading Reclass history\u2026";
      try {
        const rows = await readStagingReclassHistory(port, cursor);
        if (!current()) return;
        hydrateFullList(list2, rows, showSplit, { append: true, current });
        const last = rows.at(-1);
        remaining = new Set(rows.map((row) => row.command_id)).size === 40 && last.command_id !== cursor?.before_command;
        cursor = last && { before: last.created_at, before_command: last.command_id };
        status.textContent = list2.children.length ? "" : "No Reclass history in this queue.";
      } catch (error) {
        if (!current()) return;
        status.textContent = error.message;
        retry.hidden = false;
      } finally {
        pending = false;
        observe();
      }
    }
    retry.onclick = load;
    details.ontoggle = observe;
    return details;
  }
  function mountOfficeHistory(host, port) {
    const current = officeMounts.get(host);
    if (!port || current?.owner !== port.owner) {
      current?.details.remove();
      officeMounts.delete(host);
    }
    if (!port || !["10-PH", "60-HL"].includes(port.farm) || officeMounts.has(host)) return;
    officeMounts.set(host, { owner: port.owner, details: createOfficeHistory(host, port) });
  }
  function mountPlantHealth(host, port) {
    void mountStagingPlantHealth(host, port).catch((error) => {
      if (!port.active() || !host.isConnected) return;
      const status = add2(host, "p", error.message);
      status.setAttribute("role", "status");
    });
  }
  function hydrateCardList(host, rows, render, current) {
    const draw = (fragment, row) => {
      const card2 = render(row);
      deferCardLayout(card2);
      fragment.append(card2);
    };
    hydrateFullList(host, rows, draw, { current });
  }
  globalThis.GncStagingOperations = Object.freeze({
    hydrateCardList,
    mountOfficeHistory,
    mountPlantHealth,
    growerBadgeMarkup,
    canViewManagerSchedule,
    mountManagerSchedule,
    mountManagerSchedulePermissions,
    checkStagingProductionAccess,
    mountStagingProduction,
    stagingProductionAllowed
  });
})();
