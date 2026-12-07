"use strict";
(() => {
  // src/ui/continuous-list.js
  var continuousListObservers = /* @__PURE__ */ new WeakMap();
  function observeContinuousListEnd(sentinel, load2) {
    const previous = continuousListObservers.get(sentinel);
    if (previous) previous.disconnect();
    continuousListObservers.delete(sentinel);
    if (!load2 || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver((entries) => {
      if (!sentinel.isConnected) {
        observer.disconnect();
        return;
      }
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void load2();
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
  function hydrateFullList(host, entries, draw, { current: current2 = () => true, append = false } = {}) {
    cancelListHydration(host);
    const offset = appendChunk(host, entries, draw, 0, 80, !append);
    if (offset >= entries.length) return;
    const pending = { clock: host.ownerDocument.defaultView, entries, draw, offset, current: current2, frame: 0 };
    if (!pending.clock?.requestAnimationFrame) {
      appendChunk(host, entries, draw, offset, entries.length, false);
      return;
    }
    work.set(host, pending);
    queueChunk(host, pending);
  }
  function deferCardLayout(card) {
    card.style.contentVisibility = "auto";
    card.style.containIntrinsicSize = "auto 104px";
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
      const fields4 = { note_for_grower: note, eval_spec: spec };
      const identity = { warehouse_id: farm, itemcode, blockalpha, blocknumber, locationcode, lotcode };
      const query = id ? table().update(fields4).eq("warehouse_id", farm).eq("id", id) : table().insert({ ...identity, variety, ...fields4 });
      const receipt = confirmed(await query.select(columns).single());
      check();
      if (!receipt?.id || id && receipt.id !== id || Object.entries({ ...identity, ...fields4 }).some(([key2, value]) => receipt[key2] !== value)) {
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
    const { client, farm, active: active2, pendingInventory } = context;
    await pendingInventory?.();
    if (!active2()) throw new Error("The Grower session has changed.");
    const receipt = data(await client.rpc("staging_production_permissions_v1", { p_farm: farm }));
    if (!active2()) throw new Error("The Grower session has changed.");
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
    const { client, username, farm, active: active2 } = context;
    function check() {
      if (!active2()) throw new Error("The Grower session has changed.");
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
  function el(tag3, text4, attrs = {}) {
    const node = document.createElement(tag3);
    if (text4 !== void 0 && text4 !== null) node.textContent = text4;
    for (const [key2, value] of Object.entries(attrs)) node.setAttribute(key2, value);
    return node;
  }
  function button(text4, action) {
    const node = el("button", text4, { type: "button" });
    node.onclick = action;
    return node;
  }
  function field(label, control2) {
    const wrapper = el("label");
    control2.setAttribute("aria-label", label);
    wrapper.append(el("span", label), control2);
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
    const number4 = String(row.blocknumber ?? row.BLOCKNUMBER ?? "").trim();
    return alpha && number4 ? { alpha, number: number4, label: number4 + alpha } : null;
  }
  function filterRows(rows, filters, now = Date.now()) {
    return rows.filter((row) => (filters.history || Date.parse(row.expires_at) > now) && (!filters.category || row.category === filters.category) && (!filters.year || row.sale_year === filters.year) && (!filters.size || row.container_size === filters.size) && (!filters.matches || filters.matches(row, { alpha: row.blockalpha, number: row.blocknumber, label: row.block_label }))).sort((a, b) => Date.parse(b.inspected_at) - Date.parse(a.inspected_at) || a.id.localeCompare(b.id));
  }
  function scanText(row, path) {
    const scan = row.ml_scan_result?.[path];
    if (!scan) return "Scan pending or unavailable";
    if (!Array.isArray(scan.flags)) return "Scan unavailable";
    return scan.flags.length ? scan.flags.map((flag) => String(flag).replaceAll("_", " ")).join(", ") : "No visible signs flagged";
  }
  async function addPhotos(section, row, service, active2) {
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
      if (!active2() || expires <= Date.now()) return;
      for (const record2 of signed) {
        if (!record2.signedUrl || record2.error) continue;
        figures.get(record2.path)?.prepend(el("img", null, { src: record2.signedUrl, alt: "Private grower photo", loading: "lazy", referrerpolicy: "no-referrer" }));
      }
    } catch {
      section.append(el("p", "Private thumbnails could not be loaded."));
    }
  }
  function inspectionCard(row, liveTotals, service, active2, edit2, { showNotes = true } = {}) {
    const card = el("article", null, { "data-inspection": row.id });
    const days = Math.ceil((Date.parse(row.expires_at) - Date.now()) / 864e5);
    card.append(
      el("small", "Block " + row.block_label + " \xB7 " + dateLabel(row.inspected_at)),
      el("h3", row.variety),
      el("p", row.itemcode + " \xB7 SY " + (row.sale_year || "\u2014") + " \xB7 " + (row.container_size || "\u2014")),
      el("h4", "Average Spec"),
      el("p", row.average_spec || "\u2014"),
      el("h4", "Issue Category"),
      el("span", row.category, { class: "badge" }),
      el("span", days > 0 ? "Expires in " + days + " days" : "Expired", { class: "badge" })
    );
    if (showNotes) card.append(el("h4", "Grower Notes"), el("p", row.grower_notes || "\u2014"));
    const summary = el("div", "Loading live totals\u2026");
    card.append(summary);
    liveTotals(blockOf(row)).then((items) => {
      if (!active2()) return;
      const item = items.find((i) => i.itemcode === row.itemcode);
      summary.replaceChildren(metrics(item));
      if (!item) summary.append(el("small", "No current inventory for this block and item."));
    }).catch(() => {
      summary.textContent = "Live totals could not be loaded.";
    });
    void addPhotos(card, row, service, active2);
    if (edit2) card.append(button("Edit", () => edit2(row)));
    return card;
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
  function paintBadge(node, rows, active2) {
    const current2 = rows.filter((row) => Date.parse(row.expires_at) > Date.now());
    const categories3 = [...new Set(current2.map((row) => row.category))];
    node.replaceChildren();
    if (!categories3.length) return;
    const label = document.createElement("span");
    label.className = "app-drive-card-source-chip";
    label.textContent = "Grower: " + categories3.join(", ");
    node.append(label);
    const deadline = Math.min(...current2.map((row) => Date.parse(row.expires_at)));
    node.expiry = setTimeout(() => {
      if (active2()) paintBadge(node, current2, active2);
    }, Math.min(2147483647, Math.max(1, deadline - Date.now())));
  }
  async function refreshBadge(node) {
    clearTimeout(node.expiry);
    const revision2 = ++node.revision;
    const store = driveStore();
    const active2 = () => node.isConnected && revision2 === node.revision && store?.active() && store.farm === node.dataset.farm && node.closest("#drive-content");
    if (!active2()) {
      node.replaceChildren();
      return;
    }
    try {
      const index = await badgeIndex(store);
      if (active2()) paintBadge(node, index.get(decodeURIComponent(node.dataset.crop)) || [], active2);
    } catch {
      if (active2()) node.replaceChildren();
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

  // src/engine/rotational-shear-waterfall.js
  var SHEAR_STAGE_MARKERS = { "#?": "UNSHEARED", "#G": "SHEARED_NEW_GROWTH", "#V": "SHEARED" };
  function rotationalShearStage(row) {
    const stage = row.shear_stage ?? row.SHEAR_STAGE;
    const marker = String(row.desigitem ?? row.DESIGITEM ?? "").trim().toUpperCase();
    return stage == null ? SHEAR_STAGE_MARKERS[marker] ?? "UNSHEARED" : stage;
  }

  // src/engine/nursery-flag-rules.js
  var nurseryFlagColors = Object.freeze({
    Orange: "#ffae62",
    Green: "#8de5a1",
    "Yellow and black": "#f6d543",
    Blue: "#90c5ff",
    White: "#ffffff",
    Red: "#ff9999",
    "Blue and white polka dots": "#a8d2ff",
    Yellow: "#fff197",
    Purple: "#dbb3ff"
  });
  var seasonOrder = ["U1", "U2", "U3", "F1", "S1"];
  var upgradeColors = { U1: "Blue and white polka dots", U2: "Yellow", U3: "Purple" };
  var shearColors = { UNSHEARED: "Blue", SHEARED_NEW_GROWTH: "White", SHEARED: "Red" };
  var legacyStages = { SHEARED_FLUSHING: "SHEARED_NEW_GROWTH", SHEARED: "SHEARED" };
  function seasonCode(value) {
    const code = String(value ?? "").trim().toUpperCase().replace(/^(?:\d{2}|\d{4})\s*\.\s*/, "");
    return code === "S" || code === "F" ? code + "1" : code;
  }
  function salesYear(value) {
    const code = String(value ?? "").trim().replace(/\.0+$/, "");
    if (/^\d{4}$/.test(code)) return Number(code);
    return /^\d{1,2}$/.test(code) && Number(code) > 0 ? 2e3 + Number(code) : NaN;
  }
  function isShift(row) {
    return [row.shift, row.desigitem ?? row.DESIGITEM, row.desigloc ?? row.DESIGLOC].some((value) => value === true || /(?:^|\W)(?:SHIFT|SHFT)(?:\W|$)/i.test(String(value ?? "")));
  }
  function resolveNurseryFlagColor(row, settings) {
    const season = seasonCode(row.season ?? row.SEASON);
    if (season === "X") return "Orange";
    if (season === "Y") return "Green";
    if (!(salesYear(row.salesYear ?? row.saleyear ?? row.SALEYEAR ?? row.SALESYEAR) <= salesYear(settings.salesYear))) return "";
    if (isShift(row)) return "Yellow and black";
    const rank = seasonOrder.indexOf(season);
    if (rank < 0 || rank > seasonOrder.indexOf(seasonCode(settings.seasonCode))) return "";
    const shear = row.shear_status ?? row.SHEAR_STATUS;
    const stage = rotationalShearStage({ ...row, shear_stage: row.shear_stage ?? row.SHEAR_STAGE ?? legacyStages[shear] });
    return upgradeColors[season] ?? shearColors[stage] ?? "";
  }
  function driveFlagRowId(row) {
    return String(row.unique_id ?? row.UNIQUE_ID ?? "").trim();
  }
  function matchesNurseryFlag(flags, selection) {
    if (!selection) return true;
    if (selection === "ta") return flags?.ta_list_queued === true;
    const color = flags?.dead_pulled_flag_color;
    return Object.hasOwn(nurseryFlagColors, color) && (selection === "flagged" || color === selection);
  }
  function expectedDriveFlagState(flags, action, color) {
    if (action === "queue") return { color: flags?.dead_pulled_flag_color || "Orange", queued: true };
    const queued = flags?.ta_list_queued === true;
    if (action === "clear") return { color: null, queued };
    if (action === "flag" && Object.hasOwn(nurseryFlagColors, color)) return { color, queued };
    throw Error("Select a valid nursery flag color.");
  }

  // src/services/drive-nursery-flag-transport.js
  var pageSize = 200;
  async function callDriveFlagRpc(farm, name, args, signal) {
    const { client, owner } = await requireBloomscapesSession();
    if (getBloomscapesFarm() !== farm) throw Error("The Drive farm changed.");
    const result = bloomscapesData(await client.rpc(name, { p_farm: farm, ...args }).abortSignal(signal));
    await requireBloomscapesOwner(owner);
    if (getBloomscapesFarm() !== farm) throw Error("The Drive farm changed.");
    return result;
  }
  async function readDriveNurseryFlags(farm, signal) {
    const records = /* @__PURE__ */ new Map();
    let after = "";
    for (; ; ) {
      const page = await callDriveFlagRpc(farm, "gnc_drive_nursery_flags_read", { p_after: after }, signal);
      if (!Array.isArray(page) || page.length > pageSize) throw Error("Invalid Drive flag page.");
      for (const { unique_id, drive_flag_metadata } of page) {
        if (!unique_id || records.has(unique_id) || drive_flag_metadata?.row_id !== unique_id) {
          throw Error("Invalid Drive flag identity.");
        }
        records.set(unique_id, drive_flag_metadata);
      }
      if (page.length < pageSize) return records;
      after = page.at(-1).unique_id;
    }
  }
  async function saveDriveNurseryFlag({ farm, id, action, color, prior, actor }) {
    const expected = expectedDriveFlagState(prior, action, color);
    const receipt = await callDriveFlagRpc(farm, "gnc_drive_nursery_flag_write", {
      p_uid: id,
      p_action: action,
      p_color: color ?? null,
      p_revision: prior?.revision ?? null
    }, AbortSignal.timeout(8e3));
    const flagActor = action === "flag" ? actor : prior?.dead_pulled_by ?? actor;
    if (receipt?.row_id !== id || receipt.farm !== farm || !receipt.revision || receipt.dead_pulled_flag_color !== expected.color || receipt.ta_list_queued !== expected.queued || expected.color && (!receipt.dead_pulled_at || receipt.dead_pulled_by !== flagActor) || expected.queued && (!receipt.ta_list_queued_at || receipt.ta_list_queued_by !== (prior?.ta_list_queued_by ?? actor))) {
      throw Error("The Drive flag receipt did not match the selected row.");
    }
    return receipt;
  }
  async function confirmThrowawayRows(farm, actor, commandId, rows) {
    const receipt = await callDriveFlagRpc(farm, "gnc_confirm_ta_list_v1", {
      p_command: commandId,
      p_rows: rows
    }, AbortSignal.timeout(15e3));
    const expected = new Map(rows.map((row) => [row.row_id, row]));
    if (receipt?.farm !== farm || receipt.command_id !== commandId || !receipt.event_id || !Array.isArray(receipt.rows) || receipt.rows.length !== expected.size) {
      throw Error("The TA List receipt did not match this submission.");
    }
    for (const row of receipt.rows) {
      const prior = expected.get(row.row_id);
      if (!prior || row.farm !== farm || row.ta_list_queued !== false || !row.revision || row.revision === prior.revision || row.confirmed_ta_qty !== prior.qty || row.submitted_by !== actor || !row.submitted_at) {
        throw Error("The TA List receipt did not match the selected rows.");
      }
      expected.delete(row.row_id);
    }
    return receipt;
  }

  // src/views/drive/drive-nursery-flags.js
  var tag2 = "bloomscapes-nursery-flag";
  var mounted2 = /* @__PURE__ */ new Set();
  var options = [
    ["", "All Rows"],
    ["flagged", "Dead Pulled & Flagged (Any Color)"],
    ["ta", "In TA List"],
    ...Object.keys(nurseryFlagColors).map((color) => [color, color])
  ];
  var session2;
  var revision = 0;
  function driveFlagSession() {
    if (!nativeAuthSessionActive || isBloomscapesDriveTour()) return null;
    const farm = getBloomscapesFarm();
    const key2 = JSON.stringify([getSupabaseReadIdentityScope(), farm]);
    if (session2?.key === key2) return session2;
    session2 = { key: key2, farm, actor: currentUser, filter: "", records: /* @__PURE__ */ new Map(), pending: /* @__PURE__ */ new Set(), revision: ++revision };
    return session2;
  }
  function selectOptions(values2, selected) {
    return values2.map(([key2, label]) => '<option value="' + key2 + '"' + (key2 === selected ? " selected" : "") + ">" + label + "</option>").join("");
  }
  function paintFlags(state) {
    state.revision = ++revision;
    for (const card of mounted2) card.paint?.();
    if (state.filter && isViewVisible("drive")) renderDrive();
    window.dispatchEvent(new Event("bloomscapes-nursery-flags"));
  }
  async function loadFlags(state) {
    if (state.reading || state.pending.size || Date.now() < (state.readAfter ?? 0)) return;
    state.reading = true;
    state.readAfter = Date.now() + 3e4;
    try {
      const flags = await readDriveNurseryFlags(state.farm, AbortSignal.timeout(8e3));
      if (driveFlagSession() !== state) return;
      state.records = flags;
      state.ready = true;
      state.failed = false;
    } catch {
      if (driveFlagSession() !== state) return;
      state.failed = true;
      showToast("Drive flags unavailable", "Select the filter again to retry loading flag status.", true);
    } finally {
      state.reading = false;
      if (driveFlagSession() === state && !state.failed) paintFlags(state);
    }
  }
  function mountFlagFilter() {
    const rail = document.getElementById("drive-toolbar-rail");
    if (!rail) return;
    let control2 = rail.querySelector("[data-drive-nursery-filter]");
    const state = driveFlagSession();
    if (!state) {
      if (control2) control2.hidden = true;
      if (!nativeAuthSessionActive || isBloomscapesDriveTour()) session2 = null;
      return;
    }
    if (!control2) {
      control2 = document.createElement("select");
      control2.dataset.driveNurseryFilter = "";
      control2.setAttribute("aria-label", "Dead Pulled / Flagged");
      control2.title = "Dead Pulled / Flagged";
      control2.className = "mobile-office-section";
      control2.onchange = () => changeFlagFilter(control2.value);
      rail.append(control2);
    }
    control2.hidden = false;
    if (control2.dataset.owner !== state.key) {
      control2.innerHTML = selectOptions(options, state.filter);
      control2.dataset.owner = state.key;
    }
    void loadFlags(state);
  }
  function changeFlagFilter(value) {
    const state = driveFlagSession();
    if (!state) return;
    state.filter = value;
    if (state.failed) state.readAfter = 0;
    renderDrive();
  }
  function flagRows(rows) {
    const state = driveFlagSession();
    if (!state?.filter) return rows;
    return getCanonicalDriveProjection(rows, flagSignature(), () => rows.filter((row) => matchesNurseryFlag(state.records.get(driveFlagRowId(row)), state.filter)));
  }
  function flagSignature() {
    const state = driveFlagSession();
    return state?.filter ? JSON.stringify(["drive-nursery-filter", state.revision, state.filter]) : "";
  }
  function flagCardMarkup(row, canEdit) {
    const state = driveFlagSession();
    const id = driveFlagRowId(row);
    if (!state || !id || bloomscapesRowFarm(row, state.farm) !== state.farm) return "";
    const color = resolveNurseryFlagColor(row, getCurrentAppSeasonSettings());
    return "<" + tag2 + ' class="flex flex-wrap items-center gap-2" data-id="' + encodeURIComponent(id).replaceAll("'", "%27") + '" data-farm="' + state.farm + '" data-color="' + color + '" data-edit="' + Number(canEdit) + '"></' + tag2 + ">";
  }
  function flagBadge(color) {
    return '<span class="app-drive-card-source-chip" style="color:#17251c;background:' + nurseryFlagColors[color] + '">&#x1F6A9; Dead Pulled &middot; ' + color + "</span>";
  }
  function flagButton(action, label) {
    return '<button class="rounded border px-2 py-1" type="button" data-flag-action="' + action + '">' + label + "</button>";
  }
  function flagEditor(color) {
    const values2 = [["", "Choose a color"], ...Object.keys(nurseryFlagColors).map((name) => [name, name])];
    return '<select aria-label="Nursery flag color">' + selectOptions(values2, color) + "</select>" + flagButton("flag", "Save Flag") + flagButton("cancel", "Cancel");
  }
  var DriveNurseryFlag = class extends HTMLElement {
    connectedCallback() {
      mounted2.add(this);
      this.onclick = (event) => this.command(event);
      this.onkeydown = (event) => event.stopPropagation();
      this.paint();
    }
    disconnectedCallback() {
      mounted2.delete(this);
    }
    paint() {
      const state = driveFlagSession();
      const id = decodeURIComponent(this.dataset.id);
      if (!state || state.farm !== this.dataset.farm) {
        this.replaceChildren();
        return;
      }
      const flags = state.records.get(id);
      const color = flags?.dead_pulled_flag_color;
      const badge = matchesNurseryFlag(flags, "flagged") ? flagBadge(color) : "";
      const ta = flags?.ta_list_queued ? '<span class="app-drive-card-source-chip">Queued &middot; TA List</span>' : "";
      const disabled = this.dataset.edit !== "1" || !state.ready || state.pending.has(id) || state.reading;
      let actions = "";
      if (!disabled) {
        actions = this.editing ? flagEditor(color ?? this.dataset.color) : flagButton("edit", color ? "Change Flag" : "Dead Pulled / Flag");
        if (color && !this.editing) actions += flagButton("clear", "Clear Flag");
        if (!flags?.ta_list_queued && !this.editing) actions += flagButton("queue", "+ Add to TA List");
      }
      const chosen = this.querySelector("select")?.value;
      this.innerHTML = badge + ta + actions;
      const picker = this.querySelector("select");
      if (picker && chosen != null) picker.value = chosen;
    }
    command(event) {
      event.stopPropagation();
      const action = event.target.closest("[data-flag-action]")?.dataset.flagAction;
      if (!action) return;
      if (action === "edit" || action === "cancel") {
        this.editing = action === "edit";
        this.paint();
        if (this.editing) this.querySelector("select")?.focus();
        return;
      }
      const color = action === "flag" ? this.querySelector("select")?.value : void 0;
      if (action === "flag" && !color) {
        this.querySelector("select")?.focus();
        return;
      }
      this.editing = false;
      this.querySelector("select")?.remove();
      void this.save(action, color);
    }
    async save(action, color) {
      const state = driveFlagSession();
      const id = decodeURIComponent(this.dataset.id);
      if (!state?.ready || state.farm !== this.dataset.farm || state.pending.has(id) || state.reading || this.dataset.edit !== "1") return;
      state.pending.add(id);
      this.paint();
      try {
        const command2 = { farm: state.farm, id, action, color, actor: state.actor, prior: state.records.get(id) };
        const receipt = await saveDriveNurseryFlag(command2);
        if (driveFlagSession() !== state) return;
        state.records.set(id, receipt);
      } catch {
        if (driveFlagSession() !== state) return;
        state.readAfter = 0;
        showToast("Drive flag needs refresh", "The change could not be confirmed. Refreshing flag status.", true);
      } finally {
        state.pending.delete(id);
        if (driveFlagSession() === state) {
          paintFlags(state);
          if (!state.readAfter) void loadFlags(state);
        }
      }
    }
  };
  customElements.define(tag2, DriveNurseryFlag);
  function loadThrowawayFlagSnapshot() {
    const state = driveFlagSession();
    if (state) void loadFlags(state);
  }
  function applyThrowawayFlagReceipt(state, commands, receipt) {
    if (driveFlagSession() !== state) return;
    const prior = new Map(commands.map((row) => [row.row_id, row.revision]));
    for (const flags of receipt) {
      if (state.records.get(flags.row_id)?.revision === prior.get(flags.row_id)) state.records.set(flags.row_id, flags);
    }
    paintFlags(state);
  }
  window.GncDriveNurseryFlags = {
    mount: mountFlagFilter,
    markup: flagCardMarkup,
    scope: flagRows,
    signature: flagSignature,
    snapshot: driveFlagSession,
    loadQueue: loadThrowawayFlagSnapshot,
    applyQueueReceipt: applyThrowawayFlagReceipt,
    orangeBadge: () => flagBadge("Orange")
  };

  // src/views/throwaway-queue.js
  var natural = new Intl.Collator("en", { numeric: true });
  var view;
  function field2(row, key2) {
    return String(row[key2] ?? row[key2.toLowerCase()] ?? "");
  }
  function throwawayBlock(row) {
    const [alpha, number4] = field2(row, "LOCATIONCODE").toUpperCase().split(".");
    return [field2(row, "BLOCKALPHA") || alpha, field2(row, "BLOCKNUMBER") || number4 || ""];
  }
  function sortThrowawayRows(rows) {
    return rows.map((row) => ({ row, block: throwawayBlock(row) })).sort((a, b) => natural.compare(a.block[0], b.block[0]) || natural.compare(a.block[1], b.block[1]) || natural.compare(field2(a.row, "LOCATIONCODE"), field2(b.row, "LOCATIONCODE")) || natural.compare(driveFlagRowId(a.row), driveFlagRowId(b.row)));
  }
  function flagOwner() {
    return window.GncDriveNurseryFlags;
  }
  function allowed() {
    return nativeAuthSessionActive && !borrowedHelpPreview() && !isBloomscapesDriveTour() && canAccessView("request") && (canAccessView("drive") || isFullAppAdministrator());
  }
  function queueCount() {
    if (!allowed()) return null;
    if (getCurrentVisibleViewId() === "request") flagOwner().loadQueue();
    let count = 0;
    for (const flags of flagOwner().snapshot()?.records.values() || []) count += Number(flags.ta_list_queued === true);
    return count;
  }
  function active(state) {
    return view === state && allowed() && activeReqTab === "ta-list" && state.host.isConnected && state.flags === flagOwner().snapshot() && getCurrentVisibleViewId() === "request";
  }
  function listedRows(state) {
    const query = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const scope2 = bloomscapesWorkBrowserRows().flatMap((row) => row.__physicalInventoryRows || [row]);
    const rows = /* @__PURE__ */ new Map();
    for (const input2 of scope2) {
      const id = driveFlagRowId(input2);
      if (!id || rows.has(id) || !state.flags.records.get(id)?.ta_list_queued) continue;
      const row = resolveCanonicalInventoryRow(input2) || input2;
      const search2 = ["COMMONNAME", "ITEMCODE", "CONTSIZE", "LOCATIONCODE", "SEASON", "LOTCODE"].map((key2) => field2(row, key2)).join(" ").toLowerCase();
      if (query.every((term) => search2.includes(term))) rows.set(id, row);
    }
    return sortThrowawayRows([...rows.values()]);
  }
  function add(parent, tag3, label) {
    const node = parent.ownerDocument.createElement(tag3);
    if (label) node.textContent = label;
    parent.append(node);
    return node;
  }
  function button2(parent, label, command2) {
    const control2 = add(parent, "button", label);
    control2.type = "button";
    control2.className = "rounded border px-2 py-1";
    control2.onclick = command2;
    return control2;
  }
  function throwawayCard(host, state, row) {
    const id = driveFlagRowId(row);
    const card = add(host, "article");
    card.innerHTML = generateCard(row, "drive", "status-green", { originView: "request", workBuilder: true });
    const maximum = Math.max(0, Math.floor(Number(field2(row, "PTRONHAND").replaceAll(",", "")) || 0));
    const controls = add(card, "div");
    controls.className = "flex flex-wrap items-center gap-2 mb-3";
    add(controls, "span").innerHTML = flagOwner().orangeBadge();
    if (!canCurrentUserUseDriveCardOptions(row, "drive")) return;
    const quantity2 = add(add(controls, "label", "Confirmed Throwaway Qty "), "input");
    Object.assign(quantity2, {
      type: "number",
      inputMode: "numeric",
      min: "1",
      step: "1",
      max: String(maximum),
      value: state.quantities.get(id) ?? String(maximum)
    });
    quantity2.oninput = () => state.quantities.set(id, quantity2.value);
    quantity2.disabled = state.busy || maximum < 1;
    button2(controls, "Confirm & Throw Away", () => submitRows(state, [row])).disabled = quantity2.disabled;
  }
  function throwawayCommandRow(state, row) {
    const row_id = driveFlagRowId(row);
    const flags = state.flags.records.get(row_id);
    const maximum = Math.max(0, Math.floor(Number(field2(row, "PTRONHAND").replaceAll(",", "")) || 0));
    const qty2 = Number(state.quantities.get(row_id) ?? maximum);
    if (!Number.isSafeInteger(qty2) || qty2 < 1 || qty2 > maximum || !flags?.ta_list_queued) {
      throw Error("Enter a positive Confirmed Throwaway Qty within On Hand for " + field2(row, "LOCATIONCODE") + ".");
    }
    return { row_id, qty: qty2, revision: flags.revision };
  }
  async function submitRows(state, visible) {
    if (!active(state) || state.busy || state.flags.reading) return;
    try {
      const rows = visible.map((row) => throwawayCommandRow(state, row));
      if (!rows.length || rows.length > 500 || rows.some((row) => state.flags.pending.has(row.row_id))) {
        throw Error("Confirm up to 500 available TA List rows at a time.");
      }
      const key2 = JSON.stringify(rows);
      if (state.command?.key !== key2) state.command = { key: key2, id: crypto.randomUUID() };
      state.busy = true;
      state.message = "Confirming throwaway quantities\u2026";
      paint(state);
      const receipt = await confirmThrowawayRows(state.flags.farm, state.flags.actor, state.command.id, rows);
      state.message = rows.length + " confirmed. Summary queued for delivery.";
      for (const row of rows) state.quantities.delete(row.row_id);
      flagOwner().applyQueueReceipt(state.flags, rows, receipt.rows);
    } catch (error) {
      state.message = error.message;
    } finally {
      state.busy = false;
      if (active(state)) paint(state);
    }
  }
  function paint(state) {
    if (!active(state)) return;
    const list2 = state.list;
    list2.replaceChildren();
    const rows = listedRows(state);
    state.status.textContent = state.message || (!state.flags.ready ? state.flags.failed ? "Unable to load TA List. Return to this tab to retry." : "Loading TA List\u2026" : !isMasterFullProjectionReady() ? "Loading active-farm inventory\u2026" : !rows.length ? "No matching TA List rows." : "");
    const editable = rows.map((entry) => entry.row).filter((row) => canCurrentUserUseDriveCardOptions(row, "drive"));
    state.batch.disabled = state.busy || !editable.length;
    state.batch.onclick = () => submitRows(state, editable);
    let prior;
    for (const { row, block } of rows) {
      const key2 = block.filter(Boolean).join(".");
      if (prior !== key2) add(list2, "h3", key2 || "Unassigned block");
      prior = key2;
      throwawayCard(list2, state, row);
    }
  }
  function render(host, crumb) {
    if (!allowed() || !host) return;
    const flags = flagOwner().snapshot();
    const prior = view?.flags === flags ? view : {};
    if (view?.host === host && host.contains(view.list) && prior === view) return paint(view);
    host.replaceChildren();
    if (crumb) crumb.textContent = "TA List";
    const status = add(host, "p");
    status.setAttribute("role", "status");
    const batch = button2(host, "Submit Confirmed TA List");
    const list2 = add(host, "section");
    const state = view = {
      ...prior,
      host,
      flags,
      status,
      batch,
      list: list2,
      query: getQueHeaderSearchTerm(),
      quantities: prior.quantities ?? /* @__PURE__ */ new Map()
    };
    paint(state);
    if (!isMasterFullProjectionReady()) {
      void ensureDatasetLoaded("master", "full", { preserveRequestedMode: true, retryOnCancellation: true }).then(() => {
        if (active(state)) paint(state);
      }, (error) => {
        state.message = error.message;
        if (active(state)) paint(state);
      });
    }
  }
  function search(query) {
    if (!view || !active(view)) return;
    view.query = query;
    paint(view);
  }
  if (typeof window !== "undefined") {
    window.GncThrowawayQueue = { allowed, count: queueCount, render, search };
    window.addEventListener("bloomscapes-nursery-flags", () => {
      if (getCurrentVisibleViewId() !== "request" || !allowed()) return;
      syncQueActiveCategory();
      if (view?.flags === flagOwner().snapshot() && !view.busy) paint(view);
    });
  }

  // src/core/prod-schedule-snapshot.js
  var verifiedScheduleFreshMs = 3e4;
  function current(port, scope2, signal) {
    signal?.throwIfAborted();
    if (port.readScope() !== scope2) throw new DOMException("Schedule view changed.", "AbortError");
  }
  async function restore(store, key2, farm) {
    const saved = await Promise.resolve().then(() => store.read(key2)).catch(() => null);
    return saved?.key === key2 && saved.farm === farm && typeof saved.revision === "string" && Array.isArray(saved.rows) ? saved : null;
  }
  async function verifyPageSet(input2, entry, prior) {
    const { port, scope: scope2, signal, farm, key: key2, fetchPages } = input2;
    const result = await fetchPages(port, farm, signal, prior?.revision);
    current(port, scope2, signal);
    if (entry.snapshot !== prior) return entry.snapshot ?? result;
    const { revision: revision2 } = result;
    if (result.unchanged && prior?.revision === revision2) return prior;
    if (!Array.isArray(result.rows) || !/^[0-9a-f]{32}$/.test(revision2)) throw Error("Schedule snapshot was not confirmed.");
    const snapshot = { ...result, revision: revision2, key: key2, farm };
    entry.snapshot = snapshot;
    void port.scheduleStore.save(key2, snapshot);
    return snapshot;
  }
  function refresh(input2, entry) {
    const { port, scope: scope2 } = input2;
    const previous = entry.snapshot;
    if (entry.flight?.port.readScope() === scope2) return entry.flight.promise;
    const flight = { port };
    entry.flight = flight;
    flight.promise = verifyPageSet({ ...input2, signal: void 0 }, entry, previous).then((page) => {
      if (entry.snapshot === page && page.revision) entry.freshUntil = Date.now() + verifiedScheduleFreshMs;
      return page;
    }).catch((error) => {
      if (entry.flight === flight && [401, 403].includes(error.status)) {
        entry.snapshot = null;
        void port.scheduleStore.save(input2.key, null);
      }
      throw error;
    }).finally(() => {
      if (entry.flight === flight) entry.flight = null;
    });
    return flight.promise;
  }
  async function readDurableSchedule(input2, entry, options2) {
    const { port, scope: scope2, signal, farm, key: key2 } = input2;
    current(port, scope2, signal);
    if (!entry.snapshot && !options2.refresh) {
      entry.restoring ??= restore(port.scheduleStore, key2, farm).finally(() => {
        entry.restoring = null;
      });
      const saved2 = await entry.restoring;
      current(port, scope2, signal);
      entry.snapshot ??= saved2;
    }
    const saved = entry.snapshot;
    if (!options2.refresh && saved?.revision && entry.freshUntil > Date.now()) return { ...saved, source: "cache" };
    const flight = refresh(input2, entry);
    if (!saved || options2.refresh) {
      const page = await flight;
      current(port, scope2, signal);
      return page;
    }
    void flight.then((page) => {
      if (page !== saved && !signal?.aborted && port.readScope() === scope2) options2.changed?.(page);
    }).catch((error) => {
      if (!signal?.aborted && port.readScope() === scope2) options2.onError?.(error);
    });
    return { ...saved, source: "cache" };
  }
  function scheduleSnapshotStore() {
    return {
      read: (key2) => typeof loadCacheValue === "function" ? loadCacheValue(key2) : null,
      save: (key2, value) => typeof saveCacheValue === "function" && saveCacheValue(key2, value)
    };
  }
  function canUseSavedFarm(error) {
    return ["MIXED_SCHEDULE", "TRANSPORT_TIMEOUT"].includes(error?.code) || [502, 503, 504].includes(error?.status) || !error?.status && /failed to fetch|fetch failed|network(?:error| error| connection| request)|load failed|timed? out/i.test(error?.message);
  }

  // src/core/prod-schedule-farm-read.js
  var farmSnapshotPageSize = 6e3;
  function invalidFarmSchedule() {
    return Object.assign(new Error("The full schedule did not confirm the farm, revision or row identities."), { code: "MIXED_SCHEDULE" });
  }
  function validateFarmScope(port, scope2, signal) {
    signal?.throwIfAborted();
    if (!scope2 || scope2 !== port.readScope()) throw new Error("The active staging access scope changed.");
  }
  function readFarmScheduleKeys(keys) {
    if (!Array.isArray(keys) || !keys.includes("warehouseid") || !keys.includes("sched_line_id") || new Set(keys).size !== keys.length || keys.some((key2) => typeof key2 !== "string" || !/^[a-z][a-z_0-9]*$/.test(key2) || Object.hasOwn(Object.prototype, key2))) {
      throw invalidFarmSchedule();
    }
    return keys;
  }
  function unpackScheduleRow(keys, values2) {
    if (!Array.isArray(values2) || values2.length !== keys.length) throw invalidFarmSchedule();
    const row = {};
    for (let index = 0; index < keys.length; index++) row[keys[index]] = values2[index];
    return row;
  }
  function addScheduleRows(rows, seen, page, farm) {
    const keys = readFarmScheduleKeys(page.row_keys);
    for (const values2 of page.data) {
      const row = unpackScheduleRow(keys, values2);
      if (row.warehouseid !== farm || !row.sched_line_id || seen.has(row.sched_line_id)) throw invalidFarmSchedule();
      const itemcode = row.shift_from_itemcode;
      const locations = itemcode == null ? [] : page.shift_locations[itemcode];
      if (!Array.isArray(locations)) throw invalidFarmSchedule();
      row.shift_from_locations = locations;
      seen.add(row.sched_line_id);
      rows.push(row);
    }
  }
  async function fetchCompleteScheduleFarm(port, relation, farm, signal, cachedRevision, retrySnapshotOnce = false) {
    const scope2 = port.readScope();
    const rows = [];
    const seen = /* @__PURE__ */ new Set();
    let revision2;
    for (let offset = 0; offset != null; ) {
      validateFarmScope(port, scope2, signal);
      const request = { action: "staging_schedule_read", relation, warehouseid: farm, offset, full_list: true, farm_snapshot: true };
      if (offset === 0 && /^[0-9a-f]{32}$/.test(cachedRevision)) request.if_revision = cachedRevision;
      const page = await port.postAppFunction(request, { signal, retrySnapshotOnce, cache: "no-store", referrerPolicy: "no-referrer", includeSession: false });
      validateFarmScope(port, scope2, signal);
      if (page?.ok !== true || page.farm !== farm || !/^[0-9a-f]{32}$/.test(page.revision)) throw invalidFarmSchedule();
      if (page.unchanged === true && offset === 0 && request.if_revision === page.revision) return { unchanged: true, revision: page.revision };
      revision2 ??= page.revision;
      const next = page.next_offset;
      if (page.offset !== offset || revision2 !== page.revision || !Array.isArray(page.data) || page.data.length > farmSnapshotPageSize || !page.shift_locations || typeof page.shift_locations !== "object" || next !== null && (next !== offset + farmSnapshotPageSize || page.data.length !== farmSnapshotPageSize)) throw invalidFarmSchedule();
      addScheduleRows(rows, seen, page, farm);
      offset = next;
    }
    return { rows, revision: revision2, source: "network" };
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
    return "[" + DISCRIMINATORS.map((field4) => JSON.stringify(row[field4] ?? null)).join(", ") + "]";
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
    const shift2 = /(?:\/S\b|\b(?:SH|SHIFT|SHIFTER|(?:NC|OK|TX|PUR)SHIFT)\b|^S$|^\.?Y$)/.test(label);
    const direct = /\b(?:LD|LINERS?|PLUGS?|CUTTINGS?|(?:NC|OK|TX)?PROP|PURLINER|TRAYED|TRYD)\b/.test(label) || label === "L";
    const bare = /\b(?:BR|BRS|BRL|BARE[- ]?ROOT|WHIPS?)\b/.test(label);
    if (Number(shift2) + Number(direct) + Number(bare) > 1) return null;
    if (shift2) return heavyTarget(targetSize) && /(?:#(?:3|5|7|10)|3DP)\s*\/S\b/.test(label) ? "SS" : "S";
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
    const target2 = row.contsize || meta.size;
    const source = text(meta.source || row.source);
    const group = text(meta.csv_plant_group);
    if (/\b(?:DRILL|SHOVEL) SHIFT\b/.test(group)) return classifyPlantingType(group, target2);
    if (/\bBR\b/.test(group) || /\.991(?:\.|$)/.test(row.itemcode)) return "BR";
    if (/\bLD\b/.test(group)) return "LD";
    const donorSize = container(meta.source_size) ? meta.source_size : meta.shift_from_contsize;
    if (/^(?:NC|OK|TX|PUR)SHIFT$/.test(source) && container(donorSize)) {
      return classifyPlantingType(text(donorSize).replace(/\/S$/, "") + "/S", target2);
    }
    if (container(source)) return classifyPlantingType(source.replace(/\/S$/, "") + "/S", target2);
    const primary = classifyPlantingType(source, target2);
    if (primary && primary !== "CO") return primary;
    if (/\b(?:LD|LINER|BR)\b.*(?:\/S\b|\bSH\b)/.test(source)) return "CONFLICT";
    const extra = classifyPlantingType(meta.source_size, target2);
    if (extra === "BR") return extra;
    const area = text(meta.area_management_group);
    const direct = extra === "LD" || marked(meta.in_prop_schedule) || marked(meta.in_color_schedule) || (Number(row.warehouseid) !== 20 || !meta.shift) && Number(meta.cuttings) * Number(meta.liners_per) > 0 || /\b(?:L|LD|LINER)\b/.test(area);
    const donor = [source, meta.source_size, meta.shift].find(container);
    const shift2 = donor || marked(meta.shift) || text(meta.shift) === "SHIFT" || /\bSHIFT\b/.test(group + " " + area) || /\bS\b/.test(area) && container(meta.shift_from_contsize);
    if (shift2 && direct) return "CONFLICT";
    if (shift2) return classifyPlantingType(text(donor || meta.shift_from_contsize).replace(/\/S$/, "") + "/S", target2);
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
    const number4 = Number(value);
    return isScheduleNumber(number4) ? number4 : null;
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
  var includesKey = (values2, value) => Array.isArray(values2) && text2(value) && values2.some((entry) => text2(entry) === text2(value));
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
    const active2 = rows.filter((row) => measured(row.ptronhand) > 0);
    if (active2.some((row) => !activeCrop(row) || !(measured(row.cpb) > 0))) return null;
    const quantity2 = active2.reduce((total, row) => total + Number(row.ptronhand), 0);
    return Math.abs(quantity2 - expected) <= EPSILON ? active2 : null;
  }
  function planBlockClearance(block, blocks, inventory) {
    const target2 = normalizeBlock(block.block);
    const openBeds = measured(block.openBeds);
    const bedCapacity = measured(block.bedCapacity);
    const source = exactSourceRows(block, inventory);
    if (!target2 || openBeds === null || bedCapacity === null || !source)
      return { ok: false, reason: "UNVERIFIED_BLOCK_OCCUPANCY" };
    const eligible = blocks.filter((candidate) => key(candidate.farmCode) === key(block.farmCode) && !candidate.reserved && normalizeBlock(candidate.block) && normalizeBlock(candidate.block) !== target2 && measured(candidate.openBeds) > 0);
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
    const active2 = new Map(rows?.filter((row) => !row.retired_at && row.sched_planned_qty > 0 && row.planting_group_uid === group).map((row) => [row.sched_line_id, row]));
    const replacement = new Map(confirmedRows.map((row) => [row.sched_line_id, row]));
    const omitted = [...active2.values()].filter((row) => !replacement.has(row.sched_line_id));
    const total = confirmedRows.reduce((sum, row) => sum + row.sched_planned_qty, 0);
    if (!group || !rows || !replacement.size || replacement.size !== confirmedRows.length || omitted.length > 1 || omitted.some((row) => !["UNSPLIT", "OPEN_BALANCE"].includes(row.row_split_role)) || confirmedRows.some((row) => row.warehouseid !== farm || row.planting_group_uid !== group || !active2.has(row.sched_line_id) || row.row_split_role !== active2.get(row.sched_line_id).row_split_role || row.retired_at || !(row.sched_planned_qty > 0) || row.group_planned_qty !== total)) {
      throw new Error("Confirmed rows do not match the cached schedule planting group.");
    }
    return rows.flatMap((row) => active2.has(row.sched_line_id) ? replacement.get(row.sched_line_id) ?? [] : row);
  }
  function plantingSourceFields(row, receipt) {
    return {
      target_plant_date: receipt.target_plant_date,
      unit_list_price: receipt.unit_list_price,
      source_metadata: { ...row.source_metadata, date_precision: receipt.date_precision }
    };
  }
  var stages = { record_cuttings: "cuttings", record_shift_haul: "haul_shift", record_planting: "plant_ld_br", record_shift_complete: "shift_exec" };
  function verifyCrewReceipt(r, a, stage) {
    if (r.stage !== stage || r.commandId !== a.p_client_op_id || r.qty !== a.p_qty || r.work_date !== a.p_date) {
      throw new Error("Crew receipt does not match the submitted stage.");
    }
    if (stage === "cuttings") {
      if (!Number.isSafeInteger(r.cuttings_total) || r.cuttings_total < a.p_qty || (r.motherBlockNote ?? null) !== (a.p_note ?? null)) throw new Error("Missing cutting total.");
      return;
    }
    if (r.inquiryId !== "REQ-" + a.p_client_op_id || !r.driveRow || r.location !== a.p_location) throw new Error("Missing crew inventory or inquiry receipt.");
    if (stage === "haul_shift" && (r.sourceRow !== a.p_source_row || r.sourceBefore - r.sourceAfter !== a.p_qty || !Number.isSafeInteger(r.hauled_total) || r.hauled_total < a.p_qty)) throw new Error("Unconfirmed haul transfer.");
    if (stage === "shift_exec" && (!Array.isArray(r.consumed) || r.consumed.reduce((n, x) => n + x.qty, 0) !== a.p_qty)) throw new Error("Unconfirmed staged consumption.");
  }
  function verifyPlantingResponse(receipt, args) {
    if (receipt?.farm !== args.p_farm || receipt.line !== args.p_line || receipt.row !== args.p_row) throw new Error("Planting response has a different row or account.");
    if (args.p_command === "plant_context") return;
    const stage = stages[args.p_command];
    if (stage) verifyCrewReceipt(receipt, args, stage);
    if (stage === "cuttings" || stage === "haul_shift") return;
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
    if (receipt.stage === "cuttings") return { cuttings_total: receipt.cuttings_total };
    if (receipt.stage === "haul_shift") return { hauled_total: receipt.hauled_total };
    return {
      planted_qty: receipt.planted_qty,
      planted_qty_total: receipt.planted_qty,
      remaining_qty: receipt.remaining_qty,
      planting_complete: receipt.planting_complete,
      has_substitute: receipt.has_substitute
    };
  }
  function confirmedRoute(row, receipt) {
    return receipt.routes?.find((r) => r.warehouseid === row.warehouseid && r.sched_line_id === row.sched_line_id && r.schedule_row_id === row.schedule_row_id) ?? {};
  }

  // src/core/interco-po-api.js
  var PAGE_SIZE = 100;
  var FULL_LIST_SIZE = 1e3;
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
    "station",
    "schedule_row_id",
    "farm"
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
  function assertPageOffset(offset, fullList) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !fullList && offset > 1e4) {
      throw new RangeError("Invalid staging page offset.");
    }
  }
  function responsePage(rows, offset, watermarkColumn, source, size) {
    if (!Array.isArray(rows) || rows.length > size) throw new Error("Invalid staging page response.");
    return {
      rows,
      source,
      nextOffset: rows.length === size ? offset + size : null,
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
  async function readThroughCache(port, query, readRows, { signal, offset, watermarkColumn, size = PAGE_SIZE }) {
    const scope2 = port.readScope();
    assertReadScope(port, scope2, signal);
    const cacheStorage = port.cacheStorage ?? globalThis.caches;
    const key2 = cacheRequestKey(scope2, query);
    let page;
    try {
      page = responsePage(await readRows(), offset, watermarkColumn, "network", size);
    } catch (error) {
      assertReadScope(port, scope2, signal);
      if (!isTransientTransportFailure(error)) throw error;
      const cached = await readCachedPage(cacheStorage, key2);
      assertReadScope(port, scope2, signal);
      if (!Array.isArray(cached)) throw error;
      return responsePage(cached, offset, watermarkColumn, "cache", size);
    }
    assertReadScope(port, scope2, signal);
    await retainSuccessfulPage(cacheStorage, key2, page.rows);
    assertReadScope(port, scope2, signal);
    return page;
  }
  function stagingPageBody(relation, filters, offset, after) {
    const body = { action: "staging_schedule_read", relation, offset };
    if (after != null) {
      if (typeof after !== "string" || !TIMESTAMP.test(after) || !Number.isFinite(Date.parse(after))) {
        throw new TypeError("Use a timestamp returned by the staging reader as the cursor.");
      }
      body.after = after;
    }
    for (const [field4, value] of Object.entries(filters)) {
      if (value === void 0) continue;
      if (!STAGING_FILTERS.has(field4) || !/^[a-z0-9_.:-]{1,180}$/i.test(String(value))) {
        throw new Error("Invalid staging page filter.");
      }
      body[field4] = value;
    }
    return body;
  }
  function readStagingSchedulePage(port, relation, { offset = 0, after, signal, fullList = false, ...filters } = {}) {
    assertPageOffset(offset, fullList);
    const body = stagingPageBody(relation, filters, offset, after);
    if (fullList) body.full_list = true;
    return readThroughCache(port, body, async () => {
      const reply = await port.postAppFunction(body, { ...REQUEST_OPTIONS, signal });
      if (reply?.ok !== true || fullList && reply.page_size !== FULL_LIST_SIZE) {
        throw new Error("Staging app-api did not confirm the requested page size.");
      }
      return reply.data;
    }, { signal, offset, watermarkColumn: "updated_at", size: fullList ? FULL_LIST_SIZE : PAGE_SIZE });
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
  function bindStagingScheduleRpc(port, command2, required, optional = []) {
    return async (args, { signal } = {}) => {
      const scope2 = port.readScope();
      assertReadScope(port, scope2, signal);
      const body = { action: "staging_schedule_rpc", command: command2, args: prepareCommandArgs(args, required, optional) };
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
  var farmCodes = Object.fromEntries(Object.entries(DIVISIONS).map(([id, name]) => [id, name.split("_").slice(1, 3).join("-").toUpperCase()]));
  var snapshotFreshMs = 3e4;
  function assertScheduleDivision(warehouseId) {
    if (!Number.isInteger(warehouseId) || !Object.hasOwn(DIVISIONS, warehouseId)) {
      throw new RangeError("Use a staging schedule division ID (10, 20, 40 or 60).");
    }
  }
  function readDivisionSchedule(port, warehouseId, { schedLineId, ...options2 } = {}) {
    assertScheduleDivision(warehouseId);
    return readStagingSchedulePage(port, DIVISIONS[warehouseId], {
      ...options2,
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
  async function refreshFarmSnapshot(port, farm, scope2, entry, flight, { signal }) {
    const previous = entry.snapshot;
    try {
      const snapshot = await fetchCompleteScheduleFarm(port, DIVISIONS[farm], farm, signal, void 0, true);
      if (requireFarmScope(port, farm, signal) !== scope2) throw new Error("The active staging access scope changed.");
      if (entry.flight !== flight || entry.snapshot !== previous) return entry.snapshot ?? snapshot;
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
  async function readFullFarmSchedule(port, farm, options2 = {}) {
    const { signal, refresh: refresh3 } = options2;
    const scope2 = requireFarmScope(port, farm, signal);
    const entry = retainFarmEntry(JSON.stringify([scope2, farm]));
    const snapshotPort = port.snapshotRead || port;
    if (snapshotPort.scheduleStore) return readDurableSchedule({ port: snapshotPort, farm, scope: scope2, signal, key: "schedule-v109:" + scope2, fetchPages: (activePort, activeFarm, activeSignal, revision2) => fetchCompleteScheduleFarm(activePort, DIVISIONS[activeFarm], activeFarm, activeSignal, revision2, true) }, entry, options2);
    if (!refresh3 && entry.snapshot && Date.now() < entry.freshUntil) return { ...entry.snapshot, source: "cache" };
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
    entry.snapshot = { ...entry.snapshot, revision: null, rows: updated };
    entry.freshUntil = Date.now() + snapshotFreshMs;
    return visible;
  }
  function readProvisionalAliases(port, warehouseId, options2) {
    return readDivisionSchedule(port, warehouseId, { ...options2, provisional: true });
  }
  function readReconcileIssues(port, { warehouseId, status = "OPEN", ...options2 } = {}) {
    if (warehouseId !== void 0) assertScheduleDivision(warehouseId);
    if (!["OPEN", "RESOLVED", "IGNORED"].includes(status)) throw new Error("Unknown schedule issue status.");
    return readStagingSchedulePage(port, "gnc_00_core_schedule_reconcile_issues", {
      ...options2,
      warehouseid: warehouseId,
      issue_status: status
    });
  }
  async function executePlanting(call, port, args, options2) {
    const scope2 = requireFarmScope(port, args.p_farm, options2?.signal);
    const receipt = await call(args, options2);
    if (requireFarmScope(port, args.p_farm) !== scope2) throw new Error("Planting account changed.");
    verifyPlantingResponse(receipt, args);
    if (receipt.preview || args.p_command === "plant_context") return receipt;
    const entry = farmSnapshots.get(JSON.stringify([scope2, args.p_farm]));
    const rows = entry?.snapshot?.rows;
    const line = rows?.find((row) => row.schedule_row_id === receipt.row && row.sched_line_id === receipt.line);
    if (line) {
      Object.assign(line, args.p_command === "plant_source" ? plantingSourceFields(line, receipt) : plantingRollup(receipt));
      entry.snapshot = { ...entry.snapshot, revision: null };
    }
    return receipt;
  }
  async function reactivateScheduleShift(call, port, farm, line, options2) {
    const scope2 = requireFarmScope(port, farm, options2?.signal);
    const receipt = await call({ p_command: "reactivate_shift", p_farm: farm, p_line: line }, options2);
    if (scope2 !== requireFarmScope(port, farm) || receipt?.farm !== farm || receipt.line !== line || !Number.isInteger(receipt.reactivated_sources) || receipt.reactivated_sources < 0) {
      throw new Error("Shift reactivation receipt did not match the requested line.");
    }
    return receipt;
  }
  function retainConfirmedAssignments(port, args, receipt) {
    const entry = farmSnapshots.get(JSON.stringify([port.readScope(), args.p_farm]));
    if (!entry?.snapshot) return;
    const ids = new Set(receipt.lines);
    entry.snapshot = { ...entry.snapshot, revision: null, rows: entry.snapshot.rows.map((row) => ids.has(row.sched_line_id) ? { ...row, ...confirmedRoute(row, receipt), locationcode: receipt.block } : row) };
  }
  function plantingOperation(call, command2, port) {
    return async (args, options2) => {
      assertScheduleDivision(args.p_farm);
      const receipt = await call({ ...args, p_command: command2 }, options2);
      if (command2 === "read") {
        const validFarm = Array.isArray(receipt) && receipt.every((row) => row?.farmCode === farmCodes[args.p_farm]);
        if (!validFarm) throw new Error("Planting profiles response contains an invalid farm.");
        return receipt;
      }
      if (receipt?.ok !== true || receipt.commandId !== args.p_client_op_id || receipt.farm !== args.p_farm || receipt.block !== args.p_block || command2 === "stage" && receipt.stage !== args.p_stage || command2 === "assign" && JSON.stringify(receipt.lines) !== JSON.stringify(args.p_lines)) {
        throw new Error("Planting operation receipt does not match the submitted command.");
      }
      if (command2 === "assign") retainConfirmedAssignments(port, args, receipt);
      return receipt;
    };
  }
  function readPlantingInventory(call, farm, filter, options2) {
    assertScheduleDivision(farm);
    const selection = filter.items ? { p_items: filter.items } : { p_block: filter.alpha + filter.number };
    return call({ p_farm: farm, p_command: "inventory", ...selection }, options2).then((lots) => {
      if (!Array.isArray(lots) || lots.some((lot) => !lot?.uniqueId || lot.farmCode !== farmCodes[farm])) {
        throw new Error("Planting inventory response has an invalid farm or lot.");
      }
      return lots;
    });
  }
  async function savePlantingType(call, port, args, options2) {
    assertScheduleDivision(args.p_farm);
    const receipt = await call({ ...args, p_command: "type" }, options2);
    if (receipt?.ok !== true || receipt.commandId !== args.p_client_op_id || receipt.farm !== args.p_farm || receipt.line !== args.p_line || receipt.type !== args.p_type || !receipt.updatedBy || !receipt.updatedAt) {
      throw new Error("Planting type receipt does not match the submitted command.");
    }
    const entry = farmSnapshots.get(JSON.stringify([port.readScope(), args.p_farm]));
    if (entry?.snapshot) entry.snapshot = { ...entry.snapshot, revision: null, rows: entry.snapshot.rows.map((row) => row.sched_line_id === receipt.line ? {
      ...row,
      ...confirmedRoute(row, receipt),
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
    const read = (relation, options2) => readStagingSchedulePage(port, relation, options2);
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
        "p_search",
        "p_note",
        "p_source_row"
      ]
    );
    return Object.freeze({
      executePlanting: executePlanting.bind(null, planting, port),
      reactivateShift: reactivateScheduleShift.bind(null, planting, port),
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
  function readWeather(port, { station, ...options2 } = {}) {
    if (station !== void 0 && !STATIONS.includes(station)) throw new Error("Unknown staging weather station.");
    return readStagingSchedulePage(port, "ph_weather_daily", { ...options2, station });
  }
  function readMaster(port, relation, options2) {
    if (!Object.hasOwn(MASTER_TABLES, relation)) throw new Error("Unknown staging master relation.");
    return readStagingSchedulePage(port, relation, options2);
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
    let active2 = true;
    const dispatch = (source, relations) => {
      if (active2 && port.readScope() === scope2) onMasterChange({ source, relations });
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
      if (!active2) return;
      active2 = false;
      stopResume();
      return stopRealtime();
    };
  }
  function bindRotationalShearCommand(port, command2, additionalRequired = [], optional = []) {
    const locationKeys = ["p_warehouseid", "p_itemcode", "p_locationcode"];
    const send = bindStagingScheduleRpc(port, command2, ["p_client_op_id", ...locationKeys, ...additionalRequired], optional);
    return async (input2, options2) => {
      const { allowReviewSpill = false, ...submitted } = input2 ?? {};
      if (additionalRequired.length) submitted.p_allow_review_spill ??= allowReviewSpill;
      const receipt = await send(submitted, options2);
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
    return async (input2, options2) => {
      const operationId = input2?.p_client_op_id;
      const relation = alias ? "ph_customer_consignee_sales_reps" : input2?.p_relation;
      const keys = structuredClone(alias ? { warehouseid: input2?.p_warehouseid, source_key: input2?.p_source_key } : input2?.p_key);
      const receipt = await write(input2, options2);
      if (receipt?.client_op_id !== operationId || receipt?.relation !== relation || !receipt.row || !keys || Object.entries(keys).some(([key2, value]) => receipt.row[key2] !== value) || alias && (!Number.isSafeInteger(receipt.bound_count) || receipt.bound_count < 1 || receipt.bound_count !== receipt.sched_line_ids?.length)) {
        throw new Error("Master lookup write did not return a matching receipt.");
      }
      return receipt;
    };
  }
  function createCropGddAndReservesApi(port) {
    const read = (relation, options2) => readStagingSchedulePage(port, relation, options2);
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
  var prefetchedScheduleOwner;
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
  async function sendPermissionCommand(port, command2, username) {
    if (!port.active()) throw new Error("The signed-in account changed.");
    const response = await port.send({ action: permissionAction, ...command2 });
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
  function prefetchActiveProdSchedule(native) {
    const farm = visibleProdScheduleFarms(cachedProdSchedulePermissions(native)).find((item) => item.label === native.farm);
    if (!farm) return;
    const owner = JSON.stringify([native.owner, farm.id]);
    if (owner === prefetchedScheduleOwner) return;
    prefetchedScheduleOwner = owner;
    const { port } = createProdScheduleWorkspaceApi(native, farm.id, native.active);
    void createProdScheduleApi(port).readFullFarmSchedule(farm.id).catch(() => {
      if (prefetchedScheduleOwner === owner) prefetchedScheduleOwner = null;
    });
  }
  function createProdScheduleWorkspaceApi(native, farm, current2) {
    if (!farmNames.has(farm)) throw new RangeError("Unknown Production Schedule farm.");
    const owner = JSON.stringify([native.owner, native.username, farm]);
    const postAppFunction = (body, options2) => native.send(
      body.action === "staging_schedule_read" ? { ...body, farm } : body,
      options2
    );
    const port = { readScope: () => current2() ? owner : "", postAppFunction };
    port.snapshotRead = {
      readScope: () => native.active() ? owner : "",
      postAppFunction,
      scheduleStore: scheduleSnapshotStore()
    };
    const schedule = createProdScheduleApi(port);
    const masters = createCropGddAndReservesApi(port);
    return {
      port,
      api: {
        readSchedule: (options2) => schedule.readSchedule(farm, options2),
        readTable: (relation, options2) => readStagingSchedulePage(port, relation, options2),
        saveMasterLookupRow: masters.saveMasterLookupRow,
        bindProvisionalCustomerAlias: masters.bindProvisionalCustomerAlias
      },
      canWrite: native.username === "dylan_collyge"
    };
  }

  // src/engine/prod-schedule-drill-engine.js
  var natural2 = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  var alphabetical = new Intl.Collator("en", { sensitivity: "base" });
  var unassignedBlock = "Unassigned Block";
  var unassignedName = "Unassigned Common Name";
  var unknownSize = "Unspecified Size";
  var linerDirectBadge = "Planting: Liner Direct (LD)";
  var sourceBuckets = ["Liner / LD", "Bare Root / PUR", "Carryover (>)", unknownSize];
  var sourceSizes = /(?:^|[^\w])(#\s*\d+(?:\s*(?:DP?|GP)|\+)?|\d+\s*(?:DP|GP|INCH(?:ES)?|IN|")|QT)(?![\w])/g;
  function firstText(...values2) {
    for (const value of values2) {
      if (typeof value !== "string" && typeof value !== "number") continue;
      const text4 = String(value).trim();
      if (text4 && !/^(?:[-–—]+|0|#N\/A|#REF!|#VALUE!|#DIV\/0!)$/i.test(text4)) return text4;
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
    return sizeRank(sourceBuckets.includes(a) ? a : first) - sizeRank(sourceBuckets.includes(b) ? b : second) || natural2.compare(a, b);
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
    const number4 = clean ? Number(clean) : NaN;
    return Number.isFinite(number4) && number4 >= 0 ? number4 : null;
  }
  function scheduleLocation(row) {
    const explicit = firstText(row.block, row["2027 - Blk Sch"], row["2026 Block"]);
    const scheduled = readSourceField(row, "2027 - Blk Sch", "2026 Block", "block", "scheduled_block", "location");
    const fallback = readSourceField(row, "Area Management Group", "area_management_group", "Exposure", "exposure");
    const location2 = firstText(explicit, row.locationcode, scheduled, fallback);
    return location2 ? location2.toUpperCase() : unassignedBlock;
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
    const target2 = sizeRank(normalizeScheduleContsize(readSourceField(row, "shift_to_contsize", "Shift To Contsize", "Shift To")));
    return target2 < 9999 && target2 > from;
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
  function plantingBadge(row) {
    if (row.plantingType === "S" || row.plantingType === "SS") {
      const donor = sourceBuckets.includes(row.shiftFrom) ? "Unspecified container" : row.shiftFrom;
      return (row.plantingType === "SS" ? "Shovel Shift: " : "Shift: ") + donor + " \u2192 " + row.shiftTo;
    }
    const labels3 = { LD: linerDirectBadge, BR: "Planting: Bare Root / PUR", CO: "Carryover (>)" };
    return labels3[row.plantingType] ?? "Needs Type";
  }

  // services/productionScheduleSheets.js
  function columnName(index) {
    let number4 = Number(index);
    if (!Number.isInteger(number4) || number4 < 1) return String(index);
    let label = "";
    while (number4 > 0) {
      number4 -= 1;
      label = String.fromCharCode(65 + number4 % 26) + label;
      number4 = Math.floor(number4 / 26);
    }
    return label;
  }

  // components/managers/ProductionSchedule/render.js
  function escapeScheduleHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]);
  }

  // src/views/production-schedule-details.js
  function publishedScheduleFields({ values: values2, headers }) {
    const fields4 = Array.isArray(headers) ? headers.map((header, index) => [header + " (" + columnName(index + 1) + ")", values2?.[index + 1]]) : Object.entries(values2 || {});
    return fields4.map(([label, value]) => ({
      label,
      value: value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value)
    }));
  }
  function renderPublishedScheduleDetail(parent, row, detail) {
    const fields4 = publishedScheduleFields(detail);
    parent.innerHTML = "<h3>" + escapeScheduleHtml(row.commonname || row.itemcode) + '</h3><label>Filter column headers<input type="search" placeholder="Filter column headers..."></label><button type="button" data-schedule-show-all aria-pressed="false">Show All Headers</button><dl class="grid gap-3 [overflow-wrap:anywhere]"></dl>';
    const input2 = parent.querySelector("input");
    const toggle = parent.querySelector("[data-schedule-show-all]");
    const list2 = parent.querySelector("dl");
    const paint3 = () => {
      const query = input2.value.trim().toLowerCase();
      const all = toggle.getAttribute("aria-pressed") === "true";
      const matching = fields4.filter(({ label, value }) => label.toLowerCase().includes(query) && (all || value.trim()));
      list2.innerHTML = matching.map(({ label, value }) => '<div><dt class="font-bold">' + escapeScheduleHtml(label) + "</dt><dd>" + escapeScheduleHtml(value || "\u2014") + "</dd></div>").join("");
    };
    input2.addEventListener("input", paint3);
    toggle.addEventListener("click", () => {
      const all = toggle.getAttribute("aria-pressed") !== "true";
      toggle.setAttribute("aria-pressed", String(all));
      toggle.textContent = all ? "Show Populated" : "Show All Headers";
      paint3();
    });
    paint3();
  }

  // src/views/prod-schedule-workbook.js
  async function showScheduleWorkbook(host, context, row) {
    const alive2 = () => host.isConnected && context.current() && !context.signal?.aborted;
    try {
      const page = await context.schedule.readSchedule(row.warehouseid, {
        schedLineId: row.sched_line_id,
        schedule_row_id: row.schedule_row_id,
        signal: context.signal
      });
      if (!alive2()) return;
      const [detail] = page.rows;
      if (page.rows.length !== 1 || detail.schedule_row_id !== row.schedule_row_id || detail.sched_line_id !== row.sched_line_id || detail.warehouseid !== row.warehouseid || !detail.workbook_source) throw new Error("Workbook row was not confirmed.");
      renderPublishedScheduleDetail(host, row, detail.workbook_source);
    } catch (error) {
      if (alive2()) host.textContent = error.message || "Workbook details could not be loaded.";
    }
  }

  // src/views/prod-schedule-planting-recorder.js
  function localPlantingDay(date = /* @__PURE__ */ new Date()) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }
  function plantingStatus(row, pending = 0) {
    const p = plantingProgress(row, pending);
    const text4 = p.planted + " / " + row.sched_planned_qty;
    if (pending) return text4 + " \xB7 Saving\u2026";
    if (p.complete) return text4 + " \u2713 Complete" + (row.has_substitute ? " [SUB]" : "");
    return text4 + (p.planted ? " (" + p.remaining + " Left)" : "");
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
  function command(s, mode, fields4) {
    return s.context.send({
      p_command: mode,
      p_farm: s.row.warehouseid,
      p_line: s.row.sched_line_id,
      p_row: s.row.schedule_row_id,
      ...fields4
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
    const revision2 = ++s.revision;
    s.confirm.disabled = true;
    s.status.textContent = "Checking DriveAround row\u2026";
    try {
      const args = argumentsFor(s);
      const result = await command(s, "plant_preview", args);
      if (!alive(s) || revision2 !== s.revision) return;
      s.preview = { ...args, p_expected_price: result.headers.listprice };
      s.fields.replaceChildren();
      for (const [key2, value] of driveHeaderPreview(result)) appendProdScheduleElement(s.fields, "li", key2 + " \xB7 " + value);
      s.confirm.disabled = false;
      s.status.textContent = "Review the new DriveAround row and confirm.";
    } catch (error) {
      if (alive(s) && revision2 === s.revision) s.status.textContent = error.message;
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
      const receipt = await command(s, s.context.commandFor?.(s.row) || "plant_record", args);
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
    s.location = scheduleInput(s.controls, "Block / Location", "text", s.row.target_location_code || s.row.locationcode || "", true);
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
    let qty2 = 0;
    let extended = 0;
    for (const { quantity: quantity2, unit_cost } of entries) {
      if (!isScheduleNumber(quantity2) || !isScheduleNumber(unit_cost)) return null;
      qty2 += quantity2;
      extended += quantity2 * unit_cost;
    }
    return qty2 > 0 ? { unit_cost: roundScheduleDecimal(extended / qty2), extended_cost: roundScheduleDecimal(extended) } : null;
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
    return Object.fromEntries(ASSIGNMENT_FIELDS.map((field4) => [field4, allocation[field4] ?? null]));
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
  async function submitCf(api, args, options2) {
    const receipt = await api.applyCfChange(args, options2);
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
      submit: (options2) => {
        if (!scope2 || scope2 !== port.readScope()) throw new Error("The active staging access scope changed.");
        return submitCf(api, args, options2);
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
  function appendProdScheduleElement(parent, tag3, text4 = "") {
    const element2 = parent.ownerDocument.createElement(tag3);
    element2.textContent = text4;
    parent.append(element2);
    return element2;
  }
  var add2 = appendProdScheduleElement;
  function scheduleButton(parent, label) {
    const button4 = add2(parent, "button", label);
    button4.type = "button";
    return button4;
  }
  function openScheduleDialog(parent, title, dispose = (dialog) => dialog.remove()) {
    const dialog = add2(parent, "dialog");
    dialog.className = "staging-plant-health prod-schedule-permission-drawer";
    dialog.setAttribute("aria-label", title);
    add2(dialog, "h3", title);
    const form = add2(dialog, "form");
    const status = add2(dialog, "p");
    status.setAttribute("role", "status");
    scheduleButton(dialog, "Close").onclick = () => dialog.close();
    dialog.addEventListener("close", () => dispose(dialog), { once: true });
    return { dialog, form, status };
  }
  function scheduleInput(parent, name, type, value, required = false) {
    const input2 = add2(add2(parent, "label", name), "input");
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
  async function executeScheduleSave(state, values2, submit) {
    const { current: current2, save, editor, publish } = state;
    if (!current2() || save.disabled) return;
    const key2 = JSON.stringify(values2);
    if (state.operation?.key !== key2) state.operation = { key: key2, id: crypto.randomUUID() };
    const revision2 = state.revision;
    save.disabled = true;
    editor.status.textContent = "Saving\u2026";
    try {
      const receipt = await submit(state.operation.id);
      if (!current2()) return;
      state.operation = null;
      publish(receipt);
      finishScheduleSave(editor, revision2 === state.revision);
    } catch (error) {
      if (editor.dialog.open && current2()) editor.status.textContent = error.message;
    } finally {
      save.disabled = false;
    }
  }
  function createScheduleSave(editor, current2, publish) {
    const save = add2(editor.form, "button", "Save");
    save.type = "submit";
    const state = { editor, current: current2, publish, save, revision: 0 };
    editor.form.addEventListener("input", () => {
      state.revision++;
    });
    return executeScheduleSave.bind(null, state);
  }
  function splitSummary(group) {
    const allocated = group.filter((line) => line.row_split_role === "CUSTOMER_SPLIT");
    const plan = projectScheduleCustomerSplit(group, allocated);
    const open2 = plan.lines.find((line) => line.row_split_role !== "CUSTOMER_SPLIT");
    return allocated.length + " customer splits \xB7 " + (open2?.sched_planned_qty ?? 0) + " open units";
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
  function confirmScheduleCf(context, group, values2, operationId) {
    const command2 = prepareScheduleCfEdit(context.port, group, { ...values2, operationId });
    const previous = new Map(group.map((row) => [row.sched_line_id, row]));
    return command2.submit().then((receipt) => ({
      receipt,
      rows: command2.rows.map((row) => {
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
    const qty2 = scheduleInput(editor.form, "Group planned quantity", "number", row.group_planned_qty, true);
    qty2.min = "1";
    qty2.max = "2147483647";
    qty2.step = "1";
    cf.maxLength = 120;
    const getGroup = context.groupFor ?? (() => group);
    const update = () => {
      const active2 = getGroup();
      const current2 = active2.find((line) => line.sched_line_id === row.sched_line_id) ?? row;
      paintCfPreview(formula, current2, active2, qty2.valueAsNumber);
    };
    qty2.addEventListener("input", update);
    const submit = createScheduleSave(editor, context.current, ({ receipt, rows }) => context.confirmed(receipt, rows));
    editor.form.onsubmit = (event) => {
      event.preventDefault();
      const values2 = { cfNumber: cf.value.trim(), groupQuantity: qty2.valueAsNumber };
      void submit(values2, (operationId) => confirmScheduleCf(context, getGroup(), values2, operationId));
    };
    return update;
  }
  function paintInlineSummary(editor, update, crew, row) {
    const { dialog } = editor;
    const paint3 = () => {
      if (!dialog.open || !dialog.isConnected) return;
      update();
      crew.textContent = "Crew gate \xB7 " + crewSummary(row);
    };
    const view2 = dialog.ownerDocument.defaultView;
    if (view2?.requestAnimationFrame) view2.requestAnimationFrame(paint3);
    else queueMicrotask(paint3);
  }
  function paintReadOnlyFormula(formula, row, group) {
    if (group.length) paintCfPreview(formula, row, group, row.group_planned_qty);
    else formula.textContent = previewMetrics(row);
  }
  function prepareInlineEditor(line, row) {
    line.parentElement.querySelector("[data-schedule-editor-row]")?.remove();
    const extension = line.ownerDocument.createElement("tr");
    extension.dataset.scheduleEditorRow = "";
    const cell = add2(extension, "td");
    cell.colSpan = line.cells.length;
    const editor = openScheduleDialog(cell, (row.itemcode || "Schedule line") + " \xB7 " + row.sched_line_id, () => {
      extension.remove();
      line.querySelector("button")?.focus({ preventScroll: true });
    });
    editor.dialog.classList.add("prod-schedule-inline-editor");
    return { ...editor, extension };
  }
  async function confirmPlantingType(editor, context, type, id, buttons, status) {
    for (const button4 of buttons) button4.disabled = true;
    status.textContent = "Saving " + type + "\u2026";
    try {
      const receipt = await context.savePlantingType(type, id);
      if (context.current() && editor.dialog.isConnected) status.textContent = "Saved " + receipt.type + " by " + receipt.updatedBy;
    } catch (error) {
      if (!context.current() || !editor.dialog.isConnected) return;
      status.textContent = error.message;
      for (const button4 of buttons) button4.disabled = false;
    }
  }
  function mountTypeReview(editor, context, row) {
    if (resolvePlantingType(row).type || !context.savePlantingType || !context.canWrite || context.level !== "FULL_EDIT" || row.retired_at || row.block_detailed_at || row.planting_completed_at) return;
    const status = add2(editor.dialog, "p", "Needs Type");
    status.setAttribute("role", "status");
    const buttons = ["LD", "S", "SS", "BR", "CO"].map((type) => {
      const button4 = scheduleButton(editor.dialog, "Set " + type);
      let id;
      button4.onclick = () => {
        void confirmPlantingType(editor, context, type, id ??= crypto.randomUUID(), buttons, status);
      };
      return button4;
    });
  }
  function openProdScheduleRowEditor(line, context, row, group) {
    if (!context.current() || context.level === "HIDDEN" || line.nextElementSibling?.hasAttribute("data-schedule-editor-row")) return;
    const editor = prepareInlineEditor(line, row);
    if (context.recording) mountPlantingRecorder(editor.dialog, row, context.recording);
    mountTypeReview(editor, context, row);
    const formula = add2(editor.dialog, "p");
    const crew = add2(editor.dialog, "p");
    const editable = context.level === "FULL_EDIT" && context.canWrite && row.planting_group_uid && !row.retired_at && !group.some((line2) => line2.retired_at || line2.block_detailed_at || line2.planting_completed_at);
    const update = editable ? editCf(editor, context, row, group, formula) : () => paintReadOnlyFormula(formula, row, group);
    if (!editable && context.level === "FULL_EDIT") add2(editor.dialog, "p", "CF editing is unavailable for this line or account.");
    line.after(editor.extension);
    editor.dialog.open = true;
    paintInlineSummary(editor, update, crew, row);
    void showScheduleWorkbook(add2(editor.dialog, "section"), context, row);
  }

  // src/views/prod-schedule-upcoming-plantings.js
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
      const fields4 = s.date ? { p_target: s.input.value } : { p_price: Number(s.input.value) };
      await s.context.setSource(s.row, fields4);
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
    const button4 = scheduleButton(parent, label);
    button4.onclick = (event) => {
      event.stopPropagation();
      button4.hidden = true;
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
        button4.hidden = false;
      };
      const status = appendProdScheduleElement(form, "span");
      status.setAttribute("role", "status");
      form.onsubmit = (event2) => saveSourceEditor({ form, input: input2, save, cancel, status, date, row, context }, event2);
      input2.focus();
    };
  }
  function scheduleSourceControls(parent, row, context) {
    if (context.level === "FULL_EDIT" && !row.target_plant_date) attachSourceEditor(parent, row, context, "date");
    if (context.level === "FULL_EDIT" && !(Number(row.unit_list_price) > 0)) attachSourceEditor(parent, row, context, "price");
  }

  // src/ui/prod-schedule-funnel-nav.js
  var plantingNames = Object.freeze({
    LD: "Liner Direct (LD)",
    S: "Shift (S)",
    SS: "Shovel Shift (SS)",
    BR: "Bare Root (BR)",
    CO: "Carryover (>)",
    ALL: "All Plantings",
    UNRESOLVED: "Needs Type (N)"
  });
  var crews = {
    LD: ["Cuttings Crew", "LD Planting Crew"],
    S: ["Shift Hauling Crew", "Shifting Crew"],
    SS: ["Shift Hauling Crew", "Shifting Crew"],
    BR: ["Bare Root Planting Crew"],
    CO: ["Carryover Review"]
  };
  function scheduleViews(type) {
    const roles2 = type === "ALL" ? [...new Set(Object.values(crews).flat())] : crews[type] || [];
    return ["Schedule", "Common Name", "Block / LocationCode", "Upcoming Plantings", ...roles2];
  }
  function funnelLauncher(host) {
    const grid = appendProdScheduleElement(host, "div");
    grid.className = "schedule-funnel-launcher";
    return grid;
  }
  function mountFunnelFrame(root) {
    const frame = appendProdScheduleElement(root, "section");
    frame.dataset.prodScheduleMount = "schedule";
    return { root: frame, open(title, back) {
      frame.replaceChildren();
      const header = appendProdScheduleElement(frame, "h3", title);
      header.className = "schedule-funnel-title";
      if (back) {
        const delegate = scheduleButton(frame, "Back");
        delegate.hidden = true;
        delegate.dataset.moduleBack = "";
        delegate.onclick = back;
      }
      return appendProdScheduleElement(frame, "div");
    } };
  }
  function selectOption(host, label, values2, selected, change) {
    const select = appendProdScheduleElement(host, "select");
    select.setAttribute("aria-label", label);
    appendProdScheduleElement(select, "option", label).value = "";
    for (const value of values2) appendProdScheduleElement(select, "option", value).value = value;
    select.value = selected || "";
    select.onchange = () => change(select.value);
  }
  function values(rows, pick) {
    return [...new Set(rows.flatMap(pick).filter(Boolean))].sort();
  }
  var windows = ["Due Next 7d", "Due Next 14d", "Next 30d", "Open Partial", "Overdue", "Completed", "placeholder", "undated", "unpriced"];
  function mountWorklistControls(host, rows, filters, paint3, exportRows) {
    const bar = appendProdScheduleElement(host, "div");
    bar.className = "schedule-worklist-controls";
    const search2 = appendProdScheduleElement(bar, "input");
    search2.type = "search";
    search2.placeholder = "Search schedule";
    search2.setAttribute("aria-label", search2.placeholder);
    search2.value = filters.search || "";
    const change = (field4, value) => {
      filters[field4] = value;
      paint3();
    };
    search2.oninput = () => change("search", search2.value);
    selectOption(bar, "Date / Status Window", windows, filters.window, (value) => change("window", value));
    selectOption(bar, "PlantGroupCode", values(rows, (r) => r.raw.plant_group_code), filters.pgc, (value) => change("pgc", value));
    selectOption(bar, "Owner / Grower", values(rows, (r) => [r.raw.assigned_owner, r.raw.grower_code]), filters.person, (value) => change("person", value));
    scheduleButton(bar, "Export CSV").onclick = exportRows;
  }
  function filterWorklist(rows, filters) {
    const needle = filters.search?.trim().toLowerCase();
    const byDate = filters.window ? new Set(upcomingPlantings(rows.map((r) => r.raw), filters.window)) : null;
    return rows.filter((row) => {
      const r = row.raw;
      if (byDate && !byDate.has(r) || filters.pgc && filters.pgc !== r.plant_group_code) return false;
      if (filters.person && ![r.assigned_owner, r.grower_code].includes(filters.person)) return false;
      return !needle || [
        row.haystack,
        r.shift_from_itemcode,
        r.target_location_code,
        r.assigned_owner,
        r.grower_code,
        r.plant_group_code,
        r.target_plant_date
      ].join(" ").toLowerCase().includes(needle);
    });
  }

  // src/ui/prod-schedule-type-tabs.js
  function plantingTypeCounts(rows) {
    const counts = new Map(Object.keys(plantingNames).map((type) => [type, { lines: 0, beds: 0, unknownBeds: 0 }]));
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

  // src/ui/prod-schedule-virtual-scroller.js
  var overscan = 8;
  function rowAt(offsets, position) {
    let low = 0, high = offsets.length - 1;
    while (low + 1 < high) {
      const middle = low + high >>> 1;
      if (offsets[middle] <= position) low = middle;
      else high = middle;
    }
    return low;
  }
  function updateOffsets(list2) {
    const { offsets, heights, estimate, track } = list2;
    for (let index = 0; index < heights.length; index++) {
      offsets[index + 1] = offsets[index] + (heights[index] || estimate) + list2.gap;
    }
    track.style.height = Math.max(0, offsets[heights.length] - list2.gap) + "px";
  }
  function restoreAnchor(list2, records, resized) {
    const { host, offsets, heights } = list2;
    const top = host.scrollTop;
    const towardsEnd = top > 0 && host.scrollHeight - host.clientHeight - top <= 2;
    const index = rowAt(offsets, top);
    const within = top - offsets[index];
    let changed = resized;
    if (resized) heights.fill(0);
    for (const { target: target2, borderBoxSize } of records) {
      const row = list2.indices.get(target2);
      if (row === void 0 || list2.cards.get(row) !== target2) continue;
      const height = borderBoxSize?.[0]?.blockSize ?? target2.offsetHeight;
      if (height <= 0 || heights[row] === height) continue;
      heights[row] = height;
      changed = true;
    }
    if (!changed) return;
    updateOffsets(list2);
    host.scrollTop = towardsEnd ? host.scrollHeight : offsets[index] + within;
  }
  function hasDraft(card, active2) {
    return card.contains(active2) || card.querySelector("dialog[open], form, [data-line-editor], select, button:disabled");
  }
  function removeOffscreenCards(list2, start, end) {
    const active2 = list2.host.ownerDocument.activeElement;
    for (const [index, card] of list2.cards) {
      if (index >= start && index < end || hasDraft(card, active2)) continue;
      list2.observer?.unobserve(card);
      list2.cards.delete(index);
      card.remove();
    }
  }
  function renderWindow(list2) {
    const { host, entries, offsets, cards, track } = list2;
    const first = rowAt(offsets, host.scrollTop);
    const last = rowAt(offsets, host.scrollTop + host.clientHeight);
    const start = Math.max(0, first - overscan);
    const end = Math.min(entries.length, last + overscan + 1);
    removeOffscreenCards(list2, start, end);
    let next = null;
    for (let index = end - 1; index >= start; index--) {
      let card = cards.get(index);
      if (!card) {
        card = list2.draw(list2.fragment, entries[index]);
        track.insertBefore(card, next);
        card.style.position = "absolute";
        card.style.insetInline = "0";
        card.style.margin = "0";
        cards.set(index, card);
        list2.indices.set(card, index);
        list2.observer?.observe(card);
      }
      next = card;
    }
    for (const [index, card] of cards) card.style.top = offsets[index] + "px";
  }
  function queueWindow(list2) {
    if (list2.frame !== null) return;
    list2.frame = list2.clock.requestAnimationFrame(() => {
      list2.frame = null;
      if (list2.host.isConnected) renderWindow(list2);
    });
  }
  function observeWindow(list2) {
    const Observer = list2.clock.ResizeObserver;
    if (!Observer) return;
    list2.observer = new Observer((records) => {
      const width = list2.host.clientWidth;
      const resized = Boolean(width && width !== list2.width);
      if (resized) list2.width = width;
      restoreAnchor(list2, records, resized);
      queueWindow(list2);
    });
    list2.observer.observe(list2.host);
  }
  function mountProdScheduleVirtualScroller(host, entries, draw, estimate) {
    const doc = host.ownerDocument, clock = doc.defaultView;
    const track = doc.createElement("div");
    track.style.position = "relative";
    track.className = "prod-upcoming-list";
    host.replaceChildren(track);
    host.tabIndex = 0;
    host.setAttribute("role", "region");
    host.setAttribute("aria-label", "Production schedule lines");
    Object.assign(host.style, {
      display: "block",
      maxHeight: "62dvh",
      overflowY: "auto",
      overflowAnchor: "none",
      scrollbarGutter: "stable"
    });
    host.scrollTop = 0;
    const list2 = {
      host,
      track,
      draw,
      entries,
      estimate,
      clock,
      frame: null,
      width: host.clientWidth,
      gap: 9,
      offsets: new Float64Array(entries.length + 1),
      heights: new Float64Array(entries.length),
      cards: /* @__PURE__ */ new Map(),
      indices: /* @__PURE__ */ new WeakMap(),
      fragment: doc.createDocumentFragment()
    };
    const scroll = () => queueWindow(list2);
    const dispose = () => {
      list2.observer?.disconnect();
      if (list2.frame !== null) clock.cancelAnimationFrame(list2.frame);
      host.removeEventListener("scroll", scroll);
      track.remove();
    };
    updateOffsets(list2);
    observeWindow(list2);
    renderWindow(list2);
    host.addEventListener("scroll", scroll, { passive: true });
    return { dispose };
  }

  // src/views/prod-schedule-drill-cards.js
  var unitsFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  function createScheduleTable(parent, titles) {
    const scroller = appendProdScheduleElement(parent, "div");
    scroller.className = "prod-schedule-scroll";
    const table = appendProdScheduleElement(scroller, "table");
    const headers = appendProdScheduleElement(appendProdScheduleElement(table, "thead"), "tr");
    for (const title of titles) appendProdScheduleElement(headers, "th", title).scope = "col";
    return appendProdScheduleElement(table, "tbody");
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
  function fieldLabel(field4) {
    return field4.replaceAll("_", " ");
  }
  function fieldType(field4) {
    if (field4 === "target_plant_date") return "date";
    if (field4 === "rep_override_locked") return "checkbox";
    return numerical.test(field4) ? "number" : "text";
  }
  function parseNumericArray(field4, raw) {
    const values2 = raw.split(",").map((part) => part.trim());
    if (values2.length !== arrayLengths[field4] || values2.some((part) => !part || !Number.isFinite(Number(part)))) {
      throw new Error("Enter " + arrayLengths[field4] + " comma-separated numbers for " + fieldLabel(field4) + ".");
    }
    return values2.map(Number);
  }
  function parseDonors(raw) {
    const donors = JSON.parse(raw);
    if (!donors || typeof donors !== "object" || Array.isArray(donors) || Object.values(donors).some((value) => value !== null && !(Number.isFinite(value) && value > 0))) {
      throw new Error("Enter a JSON object of donor codes and positive CCY values.");
    }
    return donors;
  }
  function parseField(field4, input2) {
    const raw = input2.value.trim();
    if (field4 === "schedule_aliases") {
      const aliases = raw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      if (aliases.length > 64 || aliases.some((alias) => alias.length > 120)) throw new Error("Use at most 64 aliases of up to 120 characters.");
      return aliases;
    }
    if (!raw && input2.type !== "checkbox") return null;
    if (Object.hasOwn(arrayLengths, field4)) return parseNumericArray(field4, raw);
    if (field4 === "shift_ccy_by_donor") return parseDonors(raw);
    if (input2.type === "checkbox") return input2.checked;
    return input2.type === "number" ? input2.valueAsNumber : raw;
  }
  function makeField(form, field4, row, required) {
    const value = row[field4];
    if (field4 === "schedule_aliases" || field4 === "shift_ccy_by_donor") {
      const input3 = appendProdScheduleElement(appendProdScheduleElement(form, "label", fieldLabel(field4)), "textarea");
      input3.value = field4 === "schedule_aliases" ? (value ?? []).join("\n") : JSON.stringify(value ?? {});
      return input3;
    }
    const input2 = scheduleInput(form, fieldLabel(field4), fieldType(field4), value, required);
    if (input2.type === "checkbox") {
      input2.checked = value === true;
      input2.indeterminate = value == null;
    }
    if (row.rep_override_locked && ["salesrepid", "salesrepname"].includes(field4)) input2.disabled = true;
    return input2;
  }
  function fixedKey(context, field4) {
    if (field4 === "warehouseid") return context.farm;
    if (field4 === "warehouse_id") return context.farmLabel;
    return void 0;
  }
  function makeKey(form, context, relation, row) {
    return stagingMasterIdentity[relation].map((field4) => {
      const fixed = row?.[field4] ?? fixedKey(context, field4);
      if (fixed != null) appendProdScheduleElement(form, "p", fieldLabel(field4) + " \xB7 " + fixed);
      const input2 = fixed == null && makeField(form, field4, {}, true);
      return [field4, () => fixed ?? parseField(field4, input2)];
    });
  }
  function collectPatch(controls) {
    const patch = {};
    for (const [field4, input2, original] of controls) {
      if (!input2.disabled && (input2.value !== original.value || input2.checked !== original.checked)) {
        patch[field4] = parseField(field4, input2);
      }
    }
    return patch;
  }
  function scheduleTableWriteSupport(context, relation) {
    const edit2 = context.canWrite && context.levels[relation] === "FULL_EDIT" && Object.hasOwn(fields2, relation);
    return { edit: edit2, create: edit2 && relation !== coverage, alias: edit2 && relation === coverage };
  }
  function readMasterPatch(state) {
    const patch = collectPatch(state.controls);
    const identity = Object.fromEntries(state.key.map(([field4, read]) => [field4, read()]));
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
    const controls = fields2[relation].split(" ").map((field4) => {
      const input2 = makeField(editor.form, field4, row ?? {}, false);
      return [field4, input2, { value: input2.value, checked: input2.checked }];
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
    let revision2 = row.updated_at;
    const save = createScheduleSave(editor, context.current, (receipt) => {
      revision2 = receipt.row.updated_at;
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
        p_expected_updated_at: revision2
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
    for (const [field4, value] of Object.entries(row)) {
      appendProdScheduleElement(list2, "dt", field4.replaceAll("_", " "));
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
    const text4 = Object.values(row).map(displayValue).join(" ").toLowerCase();
    return terms.every((term) => text4.includes(term));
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
        const page = await state.context.api.readTable(resource.id, { offset, fullList: true });
        if (!state.context.current() || state.selection !== selection) return;
        state.rows.push(...page.rows);
        state.next = page.nextOffset > offset ? page.nextOffset : null;
        state.status.textContent = page.source === "cache" ? "Showing saved table rows." : "";
      }
      if (state.active && state.selection === selection) paintTableRows(state);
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
    const titles = state.columns.map((field4) => field4.replaceAll("_", " "));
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
  function setTableActive(state, active2) {
    state.active = active2;
    if (active2) {
      paintTableRows(state);
      void loadTablePages(state);
    } else cancelListHydration(state.body);
  }
  function mountProdScheduleAssociatedTables(root, context, { selected, select }) {
    const resources = context.resources.filter(({ id }) => Object.hasOwn(headings, id) && context.levels[id] !== "HIDDEN" && (context.farm === 40 || !ncTables.has(id)));
    if (!resources.length) {
      appendProdScheduleElement(root, "p", "No associated tables are available for this farm.");
      return null;
    }
    const resource = resources.find((candidate) => candidate.id === selected);
    if (!resource) {
      const grid = funnelLauncher(root);
      for (const choice of resources) scheduleButton(grid, choice.label).onclick = () => select(choice.id);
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
    root.querySelector("select").value = resource.id;
    selectTable(state, resource);
    return { setActive: (active2) => setTableActive(state, active2) };
  }

  // src/engine/prod-schedule-shift-balance.js
  var text3 = (value) => String(value ?? "").trim().toUpperCase();
  var qty = (value) => Math.max(0, Number(String(value ?? "").replaceAll(",", "")) || 0);
  var field3 = (row, key2) => row[key2] ?? row[key2.toLowerCase()];
  function scheduleStockBlock(location2) {
    const match = /^([A-Z]+)\.(\d{1,2})(?:\.\d{3})?$/.exec(text3(location2));
    return match ? match[1] + "." + match[2].padStart(2, "0") + ".000" : "";
  }
  function shiftHaulBalance(row) {
    const destination = scheduleStockBlock(row.target_location_code);
    const sources = (row.shift_from_locations || []).filter((lot) => {
      const source = scheduleStockBlock(lot.locationcode);
      return destination && source && source !== destination && lot.unique_id && qty(lot.ptronhand) > 0;
    });
    const offBlockSourceQty = sources.reduce((total, lot) => total + qty(lot.ptronhand), 0);
    const remainingQty = qty(row.remaining_qty ?? row.sched_planned_qty);
    const stagedOnBlockQty = qty(row.staged_on_block_qty);
    return {
      sources,
      offBlockSourceQty,
      remainingQty,
      stagedOnBlockQty,
      haulQty: Math.min(offBlockSourceQty, Math.max(0, remainingQty - stagedOnBlockQty))
    };
  }
  function balanceEntry(items, code, name) {
    if (!items.has(code)) items.set(code, {
      code,
      name,
      totalYOnHand: 0,
      totalRemainingNeeded: 0,
      sourceBlocks: /* @__PURE__ */ new Set(),
      destinationBlocks: /* @__PURE__ */ new Set()
    });
    return items.get(code);
  }
  function addSupply(items, stock) {
    const seen = /* @__PURE__ */ new Set();
    for (const row of stock) {
      const id = field3(row, "UNIQUE_ID");
      const code = text3(field3(row, "ITEMCODE"));
      const onHand = qty(field3(row, "PTRONHAND"));
      const isY = text3(field3(row, "SEASON")) === "Y" || /(?:^|\.)Y$/.test(text3(field3(row, "LOTCODE")));
      if (!id || seen.has(id) || !code || !isY || !onHand) continue;
      seen.add(id);
      const item = balanceEntry(items, code, field3(row, "COMMONNAME") || code);
      item.totalYOnHand += onHand;
      const block = scheduleStockBlock(field3(row, "LOCATIONCODE"));
      if (block) item.sourceBlocks.add(block);
    }
  }
  function addDemand(items, schedule) {
    for (const { plantingType, raw, commonName } of schedule) {
      const code = text3(raw.shift_from_itemcode);
      if (plantingType !== "S" || !code || raw.archived_completed || raw.planting_complete) continue;
      const remaining = qty(raw.remaining_qty ?? raw.sched_planned_qty);
      if (!remaining) continue;
      const item = balanceEntry(items, code, commonName || code);
      item.totalRemainingNeeded += remaining;
      const block = scheduleStockBlock(raw.target_location_code);
      if (block) item.destinationBlocks.add(block);
    }
  }
  function compareShiftStock(schedule, stock) {
    const items = /* @__PURE__ */ new Map();
    addSupply(items, stock);
    addDemand(items, schedule);
    const entries = [...items.values()].map((item) => ({
      ...item,
      netVariance: item.totalYOnHand - item.totalRemainingNeeded,
      sourceBlocks: [...item.sourceBlocks].sort(),
      destinationBlocks: [...item.destinationBlocks].sort()
    }));
    const order = (a, b) => a.netVariance - b.netVariance || a.code.localeCompare(b.code);
    return {
      shortages: entries.filter((row) => row.netVariance < 0).sort(order),
      long: entries.filter((row) => row.netVariance > 0).sort((a, b) => order(b, a))
    };
  }

  // src/views/prod-schedule-crew-stage-board.js
  var cardNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  var cardPrice = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  var measured2 = (value, format) => value != null && Number.isFinite(Number(value)) ? format.format(value) : "Unverified";
  var unknown = (value) => value == null || value === "" ? "Unverified" : String(value);
  var shift = (row) => ["S", "SS"].includes(row.plantingType);
  var target = (row) => unknown(row.raw.target_itemcode || row.raw.itemcode) + " (" + unknown(row.raw.target_contsize || row.shiftTo) + ")";
  function routing(row) {
    const r = row.raw;
    if (!shift(row)) {
      if (row.plantingType === "UNRESOLVED") return "Planting type unresolved \xB7 Target " + target(row);
      return "PLANT INTO: " + target(row) + " \xB7 NOT A SHIFT (" + unknown(r.propagation_source_label) + ")";
    }
    const sources = (r.shift_from_locations || []).map((s) => s.locationcode + " (" + s.ptronhand + ")").join(", ");
    return "SHIFT FROM: " + unknown(r.shift_from_itemcode) + " (" + unknown(r.shift_from_contsize) + ") [From: " + (sources || "No verified source lot") + "] \u2192 SHIFT TO: " + target(row);
  }
  function location(r) {
    return r.target_location_code || "UNASSIGNED \u2014 Assign in Schedule";
  }
  function fields3(row) {
    const r = row.raw;
    return {
      "Common Name": row.commonName,
      "PS Line ID": row.id,
      "Planting Type": plantingNames[row.plantingType],
      PGC: unknown(r.plant_group_code),
      Owner: unknown(r.assigned_owner),
      Grower: unknown(r.grower_code),
      "Plt Grp / Area Mgmt": [r.planting_group_label, r.area_mgmt_code].map(unknown).join(" / "),
      Routing: routing(row),
      "Plant At LocationCode": location(r),
      LotCode: unknown(r.lotcode || row.seasonLot),
      "Target Date": r.target_plant_date || "Unscheduled",
      Cuttings: (r.cuttings_total ?? 0) + " / " + unknown(r.cuttings_target_qty),
      Hauled: r.hauled_total ?? 0,
      "Planted / Shifted": r.planted_qty ?? 0,
      Remaining: r.remaining_qty ?? Math.max(0, row.units - (r.planted_qty ?? 0)),
      "Drive Mode On Hand": unknown(r.drive_on_hand),
      Beds: measured2(row.beds, cardNumber),
      CPB: measured2(row.cpb, cardNumber),
      "Unit $": measured2(r.unit_list_price, cardPrice)
    };
  }
  function exportScheduleRows(rows, doc) {
    if (!rows.length) return;
    const data2 = rows.map(fields3);
    const escape = (v) => '"' + (/^[=+@\-\t\r]/.test(String(v)) ? "'" : "") + String(v).replaceAll('"', '""') + '"';
    const lines = [Object.keys(data2[0]), ...data2.map(Object.values)].map((values2) => values2.map(escape).join(","));
    const url = URL.createObjectURL(new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = appendProdScheduleElement(doc.body, "a");
    a.href = url;
    a.download = "Production-Schedule.csv";
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }
  function crewArgs(row, form, hauling) {
    const r = row.raw;
    const base = {
      p_command: hauling ? "record_shift_haul" : "record_cuttings",
      p_line: row.id,
      p_row: r.schedule_row_id,
      p_farm: r.warehouseid,
      p_qty: Number(form.elements.qty.value),
      p_date: form.elements.day.value
    };
    return hauling ? { ...base, p_source_row: form.elements.lot.value, p_location: r.target_location_code } : { ...base, p_note: form.elements.note.value.trim() };
  }
  function sourceOptions(form, r) {
    const select = appendProdScheduleElement(appendProdScheduleElement(form, "label", "Shift From LocationCode / Lot"), "select");
    select.name = "lot";
    select.required = true;
    appendProdScheduleElement(select, "option", "Select source lot").value = "";
    for (const lot of shiftHaulBalance(r).sources) {
      appendProdScheduleElement(select, "option", [lot.locationcode, lot.lotcode, lot.ptronhand].join(" \xB7 ")).value = lot.unique_id;
    }
  }
  function mountDailyForm(host, row, ctx, hauling) {
    const form = appendProdScheduleElement(host, "form");
    const qty2 = scheduleInput(form, hauling ? "Hauled quantity" : "Cuttings taken", "number", "", true);
    qty2.name = "qty";
    qty2.min = qty2.step = "1";
    if (hauling) qty2.max = String(shiftHaulBalance(row.raw).haulQty);
    scheduleInput(form, hauling ? "Haul date" : "Harvest date", "date", localPlantingDay(), true).name = "day";
    if (hauling) sourceOptions(form, row.raw);
    else scheduleInput(form, "Mother block note", "text", "").name = "note";
    const save = scheduleButton(form, hauling ? "Record haul" : "Record cuttings");
    save.type = "submit";
    const status = appendProdScheduleElement(form, "span");
    status.setAttribute("role", "status");
    let pending;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled || !ctx.current() || !form.reportValidity()) return;
      const args = crewArgs(row, form, hauling);
      const key2 = JSON.stringify(args);
      if (pending?.key !== key2) pending = { key: key2, id: crypto.randomUUID() };
      save.disabled = true;
      try {
        await ctx.schedule.executePlanting({ ...args, p_client_op_id: pending.id });
        if (ctx.current()) ctx.crewRecorded();
      } catch (error) {
        status.textContent = error.message;
        save.disabled = false;
      }
    };
  }
  function matchesShiftStage(row, role, manager) {
    if (row.planting_complete || row.archived_completed || !row.target_location_code) return false;
    if (role === "Shift Hauling Crew") return shiftHaulBalance(row).haulQty > 0;
    const ownCrew = ["danny_fountain", "rhett_davis"].includes(manager);
    return row.staged_on_block_qty > 0 && (!ownCrew || row.shift_crew_manager === manager);
  }
  function mountArchivedShiftCard(host, row, ctx) {
    const card = appendProdScheduleElement(host, "article");
    appendProdScheduleElement(card, "strong", [row.commonName, row.id, row.raw.target_location_code].filter(Boolean).join(" \xB7 "));
    if (!ctx.canReactivateShift) return card;
    const reactivate = scheduleButton(card, "Reactivate Shift Line");
    const status = appendProdScheduleElement(card, "p");
    status.setAttribute("role", "status");
    reactivate.onclick = async () => {
      if (!ctx.current() || reactivate.disabled) return;
      reactivate.disabled = true;
      try {
        await ctx.schedule.reactivateShift(ctx.farm, row.id, { signal: ctx.signal });
        if (ctx.current()) ctx.crewRecorded();
      } catch (error) {
        status.textContent = error.message;
        reactivate.disabled = false;
      }
    };
    return card;
  }
  function crewActions(card, row, role, ctx) {
    if (ctx.level !== "FULL_EDIT" || row.raw.planting_complete) return;
    const { haulQty, offBlockSourceQty } = shiftHaulBalance(row.raw);
    const actions = [
      row.plantingType === "LD" && role !== "LD Planting Crew" && ["+ Cuttings", false],
      shift(row) && role !== "Shifting Crew" && haulQty > 0 && ["+ Haul (" + cardNumber.format(offBlockSourceQty) + " off-block)", true],
      shift(row) && role !== "Shift Hauling Crew" && row.raw.staged_on_block_qty > 0 && ["+ Shift", null],
      ["LD", "BR"].includes(row.plantingType) && role !== "Cuttings Crew" && ["+ Plant", null]
    ].filter(Boolean);
    if (!actions.length) return;
    const controls = appendProdScheduleElement(card, "div");
    const entry = appendProdScheduleElement(card, "div");
    for (const [label, hauling] of actions) {
      scheduleButton(controls, label).onclick = () => {
        entry.replaceChildren();
        if (hauling !== null) return mountDailyForm(entry, row, ctx, hauling);
        mountPlantingRecorder(entry, row.raw, ctx.recording);
      };
    }
  }
  function mountRoutingCard(host, row, role, ctx, after) {
    const card = appendProdScheduleElement(host, "article");
    card.dataset.psLine = row.id;
    const info = appendProdScheduleElement(card, "div");
    info.className = "schedule-routing-fields";
    paintRoutingFields(info, row);
    scheduleButton(card, "Line details").onclick = () => ctx.edit(card, row);
    crewActions(card, row, role, ctx);
    after?.(card);
    return card;
  }
  function paintRoutingFields(info, row) {
    info.replaceChildren();
    const f = fields3(row);
    appendProdScheduleElement(info, "strong", row.commonName + " \xB7 PS " + row.id + " \xB7 " + f["Planting Type"]);
    appendProdScheduleElement(info, "span", "PGC: " + f.PGC + " \xB7 Owner: " + f.Owner + " \xB7 Grower: " + f.Grower + " \xB7 Plt Grp / Area Mgmt: " + f["Plt Grp / Area Mgmt"]);
    appendProdScheduleElement(info, "strong", f.Routing);
    appendProdScheduleElement(info, "span", "PLANT AT LOCATIONCODE: " + f["Plant At LocationCode"] + " \xB7 LotCode: " + f.LotCode + " \xB7 Target Date: " + f["Target Date"]);
    const counts = ["Hauled", "Planted / Shifted", "Remaining", "Drive Mode On Hand"];
    if (row.plantingType === "LD") counts.unshift("Cuttings");
    appendProdScheduleElement(info, "span", counts.map((k) => k + ": " + f[k]).join(" \xB7 "));
    if (shift(row) && row.raw.staged_on_block_qty > 0) {
      appendProdScheduleElement(info, "strong", "READY TO SHIFT \xB7 Staged on Block (Already Hauled): " + row.raw.staged_on_block_qty);
    }
    appendProdScheduleElement(info, "span", "Beds / CPB: " + f.Beds + " / " + f.CPB + " \xB7 Unit $: " + f["Unit $"]);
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
  function decorateLots(lots, target2, profiles, allLines) {
    const hydro = hydroByItem(allLines);
    return lots.map((lot) => {
      const block = normalizeBlock(lot.block);
      const site = profiles.get(block);
      const requirements = block === target2 ? hydro.get(lot.itemcode) : site;
      return {
        ...lot,
        block,
        waterUse: lot.waterUse ?? requirements?.waterUse,
        waterType: lot.waterType ?? requirements?.waterType,
        exposure: lot.exposure ?? requirements?.exposure,
        reserved: Boolean(lot.reserved || block !== target2 && site?.reserved)
      };
    });
  }
  async function loadPlantingLots(api, farm, block, demand, signal) {
    const [, alpha, blockNo] = /^([A-Z]+)(\d+[A-Z]?)$/.exec(block) ?? [];
    if (!alpha) return [];
    const options2 = { signal };
    const local = await api.readPlantingInventory(farm, { alpha, number: blockNo }, options2);
    const items = [...new Set([...local.map((row) => row.itemcode), ...demand.map((row) => row.shiftFromItemcode)].filter(Boolean))];
    const byId = new Map(local.map((row) => [row.uniqueId, row]));
    for (let start = 0; start < items.length; start += 20) {
      const matching = await api.readPlantingInventory(farm, { items: items.slice(start, start + 20) }, options2);
      for (const row of matching) byId.set(row.uniqueId, row);
    }
    return [...byId.values()];
  }
  function stageCard(board, title) {
    const card = appendProdScheduleElement(board, "section");
    card.className = "prod-planting-stage";
    appendProdScheduleElement(card, "h4", title);
    return card;
  }
  function list(parent, items, empty) {
    if (!items.length) return appendProdScheduleElement(parent, "p", empty);
    const root = appendProdScheduleElement(parent, "ul");
    for (const item of items) appendProdScheduleElement(root, "li", item);
    return root;
  }
  function clearAndConsolidate(card, state, plan) {
    const local = state.lots.filter((row) => normalizeBlock(row.block) === state.block);
    list(card, local.map(describeLot), state.profile?.ptronhand === 0 ? "No crop on hand." : "Live crop rows unavailable.");
    const moves = plan?.stages[1].moves ?? [];
    list(card, moves.map((move) => move.itemcode + " \xB7 SY " + move.saleYear + " \xB7 " + move.units + " from " + move.fromLocation + " \u2192 " + move.toLocation), plan?.stages[1].ok ? "No consolidation required." : "Whole-group destination or capacity evidence is incomplete.");
    const blocked = plan?.stages[1].blocked?.length;
    if (blocked) appendProdScheduleElement(card, "p", blocked + " source groups still need a verified destination.");
    const history2 = (state.profile?.observedMoves ?? []).slice(-5);
    if (history2.length) {
      const details = appendProdScheduleElement(card, "details");
      appendProdScheduleElement(details, "summary", "Recent inferred DriveAround moves");
      list(details, history2.map((move) => move.itemcode + " \xB7 SY " + move.saleYear + " \xB7 " + move.fromLocation + " \u2192 " + move.toLocation), "");
    }
  }
  function detailBlock(card, plan) {
    const detail = plan?.stages[2];
    appendProdScheduleElement(card, "p", detail?.totalBeds == null ? "Required beds need verified CPB for every line." : number.format(detail.totalBeds) + " beds \xB7 Ground, poly and irrigation");
    list(card, (detail?.detail ?? []).filter((row) => row.bedsPerSection > 0).map((row) => row.id + " \xB7 5B/SEC " + number.format(row.bedsPerSection)), "5B/SEC is unavailable for this block.");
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
  function canFill(card, plan) {
    const fill = plan?.stages[3];
    list(card, (fill?.batches ?? []).map(recipeLine), "No complete media and fertilizer recipe.");
    if (fill?.unresolved.length) appendProdScheduleElement(card, "p", fill.unresolved.length + " lines need verified recipe or quantity evidence.");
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
  function sourceAndPlant(card, state, plan) {
    const sources = new Map((plan?.stages[4].rows ?? []).map((row) => [row.id, row]));
    for (const line of state.lines) {
      const source = sources.get(line.demand.id);
      const row = appendProdScheduleElement(card, "div");
      appendProdScheduleElement(row, "p", [line.name, line.type, source?.ready ? "Source available" : "Verify planting source"].filter(Boolean).join(" \xB7 "));
      showMaterial(row, line.type, source);
      scheduleButton(row, "CF# / quantity").onclick = () => state.openRow(row, line);
    }
  }
  function mountStageActions(card, state, index, blocked = false) {
    const button4 = scheduleButton(card, labels[index]);
    const next = steps.indexOf(state.profile?.stage) + 1;
    button4.disabled = !state.editable || !state.profile || blocked || next !== index || state.purityBlocked;
    if (index < next) button4.textContent = labels[index].replace(/^Mark /, "") + " \u2713";
    button4.onclick = () => {
      void state.advance(index, button4);
    };
  }
  function paintBlockPipeline(board, state) {
    board.replaceChildren();
    appendProdScheduleElement(board, "h3", "Block " + state.block);
    const purity = new Set(state.blockLines.map((line) => line.type).filter(Boolean));
    const mixed = purity.size > 1;
    const unknown2 = state.blockLines.some((line) => !line.type || line.type === "?");
    state = { ...state, purityBlocked: mixed || unknown2 || purity.has("CO") };
    if (mixed || unknown2) appendProdScheduleElement(board, "p", mixed ? "Purity warning \xB7 Mixed planting types: " + [...purity].join(", ") : "Purity warning \xB7 This block contains rows that need a planting type.").setAttribute("role", "alert");
    const target2 = state.profile;
    const lots = decorateLots(state.lots, state.block, state.profiles, state.allLines);
    const plan = target2 && buildPlantingExecutionPlan(state.lines.map((line) => line.demand), target2, [...state.profiles.values()], lots);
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
    mountStageActions(plant, state, 4, mixed || unknown2 || !plan?.stages[4].rows.length || plan.stages[4].rows.some((row) => !row.ready));
  }

  // src/views/prod-schedule-unassigned-scheduler.js
  var stages2 = ["CLEAR_BLOCK", "CONSOLIDATE", "DETAIL_BLOCK", "CAN_FILL", "PLANTED"];
  function blockKey(code) {
    return normalizeBlock(String(code || "").replace(/\.\d{3}$/, ""));
  }
  async function profilesFor(ctx) {
    const profiles = /* @__PURE__ */ new Map();
    let after;
    for (let page = 0; page < 25; page++) {
      const args = after ? { p_farm: ctx.farm, p_after: after } : { p_farm: ctx.farm };
      const rows = await ctx.schedule.readPlantingBlocks(args, { signal: ctx.signal });
      for (const row of rows) {
        const block = normalizeBlock(row.block);
        if (!block || profiles.has(block) || row.farmCode !== ctx.farmLabel) throw Error("Invalid farm block profile.");
        profiles.set(block, { ...row, block });
      }
      if (rows.length < 25) return profiles;
      after = rows.at(-1).block;
    }
    throw Error("Schedule block profile limit exceeded.");
  }
  function loadProfiles(ctx) {
    ctx.profileRead ??= profilesFor(ctx).catch((error) => {
      ctx.profileRead = null;
      throw error;
    });
    return ctx.profileRead;
  }
  function demandFor(row, ctx) {
    const type = row.plantingType === "UNRESOLVED" ? null : row.plantingType;
    return { row: row.raw, type, name: row.commonName, demand: {
      ...plantingDemand(row.raw, type, ctx.farmLabel),
      block: blockKey(row.raw.target_location_code),
      plantGroupCode: row.raw.plant_group_code
    } };
  }
  async function assign(row, ctx, block, button4, status) {
    button4.disabled = true;
    const id = button4.dataset.operation ||= crypto.randomUUID();
    try {
      const receipt = await ctx.schedule.assignPlantingBlock({
        p_farm: ctx.farm,
        p_block: block,
        p_lines: [row.id],
        p_client_op_id: id
      });
      if (!ctx.current()) return;
      ctx.profileRead = null;
      ctx.assigned(row, receipt);
    } catch (error) {
      status.textContent = error.message;
      button4.disabled = false;
    }
  }
  function mountPlacement(card, row, ctx) {
    if (!ctx.canWrite || ctx.level !== "FULL_EDIT") return;
    const button4 = scheduleButton(card, "Assign block");
    button4.onclick = async () => {
      button4.disabled = true;
      const status = appendProdScheduleElement(card, "p", "Checking compatible blocks\u2026");
      try {
        const profiles = await loadProfiles(ctx);
        if (!card.isConnected || !ctx.current()) return;
        const line = demandFor(row, ctx);
        const candidates = recommendPlantingBlocks(line.demand, [...profiles.values()], []);
        status.textContent = candidates.length ? "Available blocks" : "No compatible block with verified beds, water and exposure.";
        const options2 = appendProdScheduleElement(card, "select");
        options2.setAttribute("aria-label", "Compatible block");
        for (const { block, bedsAvailable } of candidates) {
          appendProdScheduleElement(options2, "option", [block.block, bedsAvailable + " beds", block.waterUse, block.exposure, line.type].filter(Boolean).join(" \xB7 ")).value = block.block;
        }
        const save = scheduleButton(card, "Confirm assignment");
        save.disabled = !candidates.length;
        save.onclick = () => assign(row, ctx, options2.value, save, status);
      } catch (error) {
        status.textContent = error.message;
        button4.disabled = false;
      }
    };
  }
  function mountBlockPrep(host, code, rows, ctx) {
    const details = appendProdScheduleElement(host, "details");
    appendProdScheduleElement(details, "summary", "Block prep \xB7 " + code);
    const board = appendProdScheduleElement(details, "div");
    details.ontoggle = () => {
      if (details.open && !board.childElementCount) void loadBlockBoard(board, code, rows, ctx);
    };
  }
  async function loadBlockBoard(board, code, rows, ctx) {
    try {
      const block = blockKey(code);
      const profiles = await loadProfiles(ctx);
      const allLines = ctx.rows().map((row) => demandFor(row, ctx));
      const lines = rows.map((row) => demandFor(row, ctx));
      const lots = await loadPlantingLots(ctx.schedule, ctx.farm, block, lines.map((line) => line.demand), ctx.signal);
      if (!ctx.current() || !board.isConnected) return;
      const state = {
        block,
        lines,
        allLines,
        lots,
        profiles,
        profile: profiles.get(block),
        blockLines: allLines.filter((line) => line.demand.block === block),
        editable: ctx.canWrite && ctx.level === "FULL_EDIT",
        openRow: (parent, line) => ctx.edit(parent, ctx.rows().find((r) => r.id === line.demand.id))
      };
      state.advance = (index, button4) => advanceBlock(state, index, button4, ctx, board);
      paintBlockPipeline(board, state);
    } catch (error) {
      board.textContent = error.message;
    }
  }
  async function advanceBlock(state, index, button4, ctx, board) {
    button4.disabled = true;
    try {
      const receipt = await ctx.schedule.advancePlantingBlock({
        p_farm: ctx.farm,
        p_block: state.block,
        p_stage: stages2[index],
        p_client_op_id: button4.dataset.operation ||= crypto.randomUUID()
      });
      if (!ctx.current() || !board.isConnected) return;
      state.profile.stage = receipt.stage;
      paintBlockPipeline(board, state);
    } catch (error) {
      appendProdScheduleElement(board, "p", error.message);
      button4.disabled = false;
    }
  }

  // src/views/prod-schedule-balance-tabs.js
  var labels2 = { shortages: "Shortages", long: "Long (.Y)" };
  var number2 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  function loadScheduleBalanceInventory(state, refresh3) {
    if (typeof isMasterFullProjectionReady !== "function" || isMasterFullProjectionReady()) return;
    if (state.balanceInventoryLoading) return;
    state.balanceInventoryLoading = true;
    void ensureDatasetLoaded("master", "full", {
      preserveRequestedMode: true,
      retryOnCancellation: true,
      retainOnGenerationChange: true
    }).then((ready) => {
      if (!state.ctx.current()) return;
      state.balanceInventoryFailed = !ready;
      if (!state.route.type && !state.route.tables) refresh3();
    }, (error) => {
      if (!state.ctx.current() || error.name === "AbortError") return;
      state.balanceInventoryFailed = true;
      if (!state.route.type && !state.route.tables) refresh3();
    }).finally(() => {
      state.balanceInventoryLoading = false;
    });
  }
  function balanceStock(state) {
    if (typeof isMasterFullProjectionReady !== "function" || !isMasterFullProjectionReady() || getBloomscapesFarm() !== state.ctx.farmLabel || state.ctx.port.preview) return null;
    return bloomscapesWorkBrowserRows().flatMap((row) => row.__physicalInventoryRows || [row]).filter((row) => bloomscapesRowFarm(row) === state.ctx.farmLabel).map((row) => resolveCanonicalInventoryRow(row) || row);
  }
  function balanceCard(host, row) {
    const card = appendProdScheduleElement(host, "article");
    appendProdScheduleElement(card, "strong", row.name + " \xB7 " + row.code);
    const diff = row.netVariance > 0 ? "Long (+" + number2.format(row.netVariance) + ")" : "Short: " + number2.format(row.netVariance);
    appendProdScheduleElement(card, "p", "Needed: " + number2.format(row.totalRemainingNeeded) + " \xB7 .Y On Hand: " + number2.format(row.totalYOnHand) + " \xB7 " + diff);
    appendProdScheduleElement(card, "p", ".Y blocks: " + (row.sourceBlocks.join(", ") || "None"));
    if (row.destinationBlocks.length) appendProdScheduleElement(card, "p", "Destination blocks: " + row.destinationBlocks.join(", "));
    return card;
  }
  function drawBalanceList(state, host, rows) {
    state.window?.dispose();
    const terms = (state.balanceQuery || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matching = rows.filter((row) => {
      const value = [row.code, row.name, ...row.sourceBlocks, ...row.destinationBlocks].join(" ").toLowerCase();
      return terms.every((term) => value.includes(term));
    });
    host.replaceChildren();
    if (!matching.length) return appendProdScheduleElement(host, "p", "No matching " + labels2[state.route.balance].toLowerCase() + ".");
    state.window = mountProdScheduleVirtualScroller(host, matching, balanceCard, 115);
  }
  function mountScheduleBalanceTabs(state, host, select, refresh3) {
    const stock = balanceStock(state);
    const balances = stock && compareShiftStock(state.rows, stock);
    const bar = appendProdScheduleElement(host, "div");
    bar.className = "schedule-worklist-controls";
    const schedule = scheduleButton(bar, "Planting Types");
    schedule.setAttribute("aria-pressed", String(!state.route.balance));
    schedule.onclick = () => select(null);
    for (const [kind, label] of Object.entries(labels2)) {
      const tab = scheduleButton(bar, label + (balances ? " (" + number2.format(balances[kind].length) + ")" : ""));
      tab.setAttribute("aria-pressed", String(state.route.balance === kind));
      tab.onclick = () => select(kind);
    }
    if (!state.route.balance) return;
    if (!balances) {
      const message = state.balanceInventoryFailed ? "Inventory unavailable. Retry to check stock." : "Waiting for a complete inventory snapshot.";
      appendProdScheduleElement(host, "p", message);
      if (state.balanceInventoryFailed) scheduleButton(host, "Retry inventory").onclick = () => loadScheduleBalanceInventory(state, refresh3);
      return;
    }
    const results = appendProdScheduleElement(host, "div");
    results.className = "prod-schedule-viewport";
    const draw = () => drawBalanceList(state, results, balances[state.route.balance]);
    bindOperationalHeaderSearch(host, {
      placeholder: "Search item, common name, or block...",
      query: () => state.balanceQuery || "",
      input: (value) => {
        state.balanceQuery = value;
        draw();
      }
    });
    draw();
  }

  // src/views/prod-schedule-farm-grid.js
  var number3 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  var archiveView = "Archived Shifts";
  var roleTypes = {
    "Cuttings Crew": ["LD"],
    "LD Planting Crew": ["LD"],
    "Shift Hauling Crew": ["S", "SS"],
    "Shifting Crew": ["S", "SS"],
    "Bare Root Planting Crew": ["BR"],
    "Carryover Review": ["CO"]
  };
  function setRows(s, rows) {
    s.raw = rows;
    s.rows = rows.map(normalizeProdScheduleDrillRow).filter(Boolean);
    s.frame.root.dataset.scheduleRowCount = String(rows.length);
  }
  function go(s, patch) {
    s.history.push(s.route);
    s.route = { ...s.route, filters: {}, ...patch };
    paint2(s);
  }
  function open(s, title) {
    const back = s.history.length ? () => {
      s.route = s.history.pop();
      paint2(s);
    } : s.back;
    const host = s.frame.open(title, back);
    if (s.route.balance) return host;
    if (typeof syncGlobalHeaderChrome === "function") syncGlobalHeaderChrome({ reason: "schedule-screen", force: true });
    return host;
  }
  function types(s) {
    const host = open(s, "Select Planting Type");
    const select = (balance) => {
      if (s.route.balance !== balance) go(s, { balance });
    };
    if (!s.ctx.port.preview) mountScheduleBalanceTabs(s, host, select, () => paint2(s));
    if (s.route.balance) return;
    const grid = funnelLauncher(host);
    const counts = plantingTypeCounts(s.rows.filter((row) => !row.raw.archived_completed));
    for (const [type, label] of Object.entries(plantingNames)) {
      const value = counts.get(type);
      const b = scheduleButton(grid, label);
      appendProdScheduleElement(b, "small", number3.format(value.lines) + " rows \xB7 " + number3.format(value.beds) + " beds" + (value.unknownBeds ? " + unmeasured" : ""));
      b.onclick = () => go(s, { type });
    }
    scheduleButton(grid, archiveView).onclick = () => go(s, { type: "ALL", role: archiveView });
    scheduleButton(grid, "16 Associated Tables").onclick = () => go(s, { tables: true });
  }
  function roles(s, rows) {
    const grid = funnelLauncher(open(s, "Select View \xB7 " + plantingNames[s.route.type]));
    for (const role of scheduleViews(s.route.type)) {
      const b = scheduleButton(grid, role);
      if (role === "Schedule") appendProdScheduleElement(b, "small", rows.filter((row) => !row.raw.target_location_code).length + " unassigned");
      b.onclick = () => go(s, { role });
    }
  }
  function groupValue(row, field4) {
    if (field4 === "location") return row.raw.target_location_code;
    return field4 === "common" ? row.commonName : row.raw.target_contsize || row.shiftTo;
  }
  function workspaceRows(s, rows) {
    const { role, group, size } = s.route;
    const permitted = roleTypes[role];
    let found = rows.filter((row) => Boolean(row.raw.archived_completed) === (role === archiveView));
    if (permitted) found = found.filter((row) => permitted.includes(row.plantingType));
    if (role === "Shifting Crew" || role === "Shift Hauling Crew") found = found.filter((row) => matchesShiftStage(row.raw, role, s.ctx.crewManager));
    if (role === "Schedule") return found.filter((row) => !row.raw.target_location_code);
    if (role === "Block / LocationCode") found = found.filter((row) => row.raw.target_location_code && (!group || row.raw.target_location_code === group));
    if (role === "Common Name" && group) found = found.filter((row) => row.commonName === group && (!size || groupValue(row, "size") === size));
    return found.toSorted((a, b) => (a.raw.target_plant_date || "9999").localeCompare(b.raw.target_plant_date || "9999") || a.id.localeCompare(b.id));
  }
  function groupList(s, rows, field4) {
    const groups = Map.groupBy(rows, (row) => groupValue(row, field4));
    const keys = [...groups.keys()].sort(field4 === "size" ? compareScheduleContsizes : (a, b) => a.localeCompare(b, void 0, { numeric: true }));
    s.window = mountProdScheduleVirtualScroller(s.list, keys, (host, key2) => {
      const button4 = scheduleButton(host, key2);
      appendProdScheduleElement(button4, "small", groups.get(key2).length + " lines");
      button4.onclick = () => go(s, field4 === "size" ? { size: key2 } : { group: key2 });
      return button4;
    }, 48);
  }
  function drawList(s, rows) {
    s.window?.dispose();
    const { role, group, size } = s.route;
    if (!rows.length) {
      s.list.replaceChildren();
      return appendProdScheduleElement(s.list, "p", "No matching schedule lines.");
    }
    if (role === "Common Name" && !size) return groupList(s, rows, group ? "size" : "common");
    if (role === "Block / LocationCode" && !group) return groupList(s, rows, "location");
    if (role === archiveView) {
      s.window = mountProdScheduleVirtualScroller(s.list, rows, (host, row) => mountArchivedShiftCard(host, row, s.ctx), 94);
      return;
    }
    s.window = mountProdScheduleVirtualScroller(s.list, rows, (parent, row) => mountRoutingCard(parent, row, role, s.ctx, (card) => {
      scheduleSourceControls(card, row.raw, s.ctx.recording);
      if (role === "Schedule") mountPlacement(card, row, s.ctx);
    }), s.list.ownerDocument.defaultView.innerWidth < 600 ? 290 : 205);
  }
  function worklist(s, rows) {
    const r = s.route;
    const host = open(s, [r.role, r.group, r.size].filter(Boolean).join(" \xB7 "));
    const selected = workspaceRows(s, rows);
    const filtered = () => filterWorklist(selected, r.filters);
    mountWorklistControls(host, selected, r.filters, () => drawList(s, filtered()), () => exportScheduleRows(filtered(), host.ownerDocument));
    if (r.role === "Block / LocationCode" && r.group) mountBlockPrep(host, r.group, selected, s.ctx);
    s.list = appendProdScheduleElement(host, "div");
    s.list.className = "prod-schedule-viewport";
    drawList(s, filtered());
  }
  function paint2(s) {
    if (!s.ctx.current()) return;
    s.window?.dispose();
    s.tables?.setActive(false);
    s.tables = null;
    if (s.route.tables) {
      s.tables = mountProdScheduleAssociatedTables(
        open(s, "16 Associated Tables"),
        s.ctx,
        { selected: s.route.tableId, select: (tableId) => go(s, { tableId }) }
      );
      return;
    }
    if (!s.route.type) return types(s);
    const scoped = s.rows.filter((row) => Boolean(row.raw.archived_completed) === (s.route.role === archiveView));
    const rows = s.route.type === "ALL" ? scoped : scoped.filter((row) => row.plantingType === s.route.type);
    if (!s.route.role) return roles(s, rows);
    worklist(s, rows);
  }
  function showScheduleReadFailure(s, error, background = false) {
    if (!s.ctx.current() || error.name === "AbortError") return;
    if (Number(error.status) === 403 || error.code === "42501") {
      s.window?.dispose();
      setRows(s, []);
      s.tables?.setActive(false);
      s.history = [];
      s.route = { filters: {} };
      appendProdScheduleElement(open(s, "Production Schedule"), "p", "Schedule access is unavailable for this farm.");
      return;
    }
    if (background) {
      s.frame.root.dataset.scheduleRefresh = "pending";
      return;
    }
    const host = s.rows ? s.frame.root : open(s, "Select Planting Type");
    appendProdScheduleElement(host, "p", error.message);
    scheduleButton(host, "Retry schedule").onclick = () => load(s, true);
  }
  async function load(s, refresh3) {
    try {
      const changed = (next) => {
        if (!s.ctx.current() || s.frame.root.querySelector("dialog[open], input:focus")) return;
        setRows(s, next.rows);
        paint2(s);
      };
      const page = await s.ctx.schedule.readFullFarmSchedule(s.ctx.farm, {
        signal: s.ctx.signal,
        refresh: refresh3,
        changed,
        onError: (error) => showScheduleReadFailure(s, error, true)
      });
      if (!s.ctx.current()) return;
      setRows(s, page.rows);
      paint2(s);
      if (!s.ctx.port.preview) loadScheduleBalanceInventory(s, () => paint2(s));
    } catch (error) {
      showScheduleReadFailure(s, error);
    }
  }
  function edit(s, parent, row) {
    if (!row) return;
    parent.querySelector("[data-line-editor]")?.remove();
    const holder = appendProdScheduleElement(parent, "div");
    holder.dataset.lineEditor = "";
    const tr = appendProdScheduleElement(createScheduleTable(holder, ["Schedule line"]), "tr");
    appendProdScheduleElement(tr, "td", row.id);
    const groupFor = () => s.raw.filter((raw) => raw.planting_group_uid === row.raw.planting_group_uid);
    const api = s.ctx.schedule;
    const confirmed2 = (receipt, lines) => {
      setRows(s, api.updateFullFarmSchedule(s.ctx.farm, receipt.planting_group_uid, lines, s.raw));
      paint2(s);
    };
    const savePlantingType2 = async (type, id) => {
      const receipt = await api.savePlantingType({
        p_farm: s.ctx.farm,
        p_line: row.id,
        p_type: type,
        p_expected_type: row.raw.source_metadata?.planting_type ?? null,
        p_client_op_id: id
      });
      if (s.ctx.current()) await load(s, true);
      return receipt;
    };
    const recording = { ...s.ctx.recording, level: "VIEW_ONLY" };
    openProdScheduleRowEditor(tr, { ...s.ctx, recording, groupFor, confirmed: confirmed2, savePlantingType: savePlantingType2 }, row.raw, groupFor());
  }
  function afterCrewReceipt(s) {
    paint2(s);
    void load(s, true);
  }
  function createCommands(s, context) {
    return {
      ...context,
      signal: s.controller.signal,
      rows: () => s.rows,
      current: () => !s.controller.signal.aborted && context.current(),
      crewRecorded: () => afterCrewReceipt(s),
      edit: (parent, row) => edit(s, parent, row),
      cascade: () => load(s, true),
      assigned: (row, receipt) => {
        if (!receipt.lines.includes(row.id)) return;
        const route = confirmedRoute(row.raw, receipt);
        if (!route.target_location_code) return void load(s, true);
        Object.assign(row.raw, route, { locationcode: receipt.block });
        paint2(s);
      }
    };
  }
  function recorder(s) {
    return {
      ...s.ctx,
      send: s.ctx.schedule.executePlanting,
      commandFor: (row) => ["S", "SS"].includes(normalizeProdScheduleDrillRow(row)?.plantingType) ? "record_shift_complete" : "record_planting",
      progress: (row, qty2) => paintPlantingProgress(s.frame.root, row, qty2),
      confirm: (row, receipt) => {
        Object.assign(row, plantingRollup(receipt));
        afterCrewReceipt(s);
      },
      setSource: async (row, fields4) => {
        const receipt = await s.ctx.schedule.executePlanting({
          p_command: "plant_source",
          p_farm: s.ctx.farm,
          p_line: row.sched_line_id,
          p_row: row.schedule_row_id,
          ...fields4
        });
        if (s.ctx.current()) Object.assign(row, plantingSourceFields(row, receipt));
      }
    };
  }
  function mountProdScheduleFarmGrid(frame, context, back) {
    const s = { frame, back, controller: new AbortController(), route: { filters: {} }, history: [] };
    s.ctx = createCommands(s, context);
    s.ctx.recording = recorder(s);
    frame.root.dataset.farm = String(context.farm);
    frame.root.dataset.access = context.level;
    appendProdScheduleElement(open(s, "Select Planting Type"), "p", "Loading farm schedule\u2026");
    void load(s, false);
    return { dispose() {
      s.controller.abort();
      s.tables?.setActive(false);
      s.window?.dispose();
    } };
  }

  // src/ui/managers-prod-schedule-shell.js
  var mounts = /* @__PURE__ */ new WeakMap();
  var farmSwitch = /* @__PURE__ */ new WeakMap();
  var names = { 10: "Park Hill", 20: "Texas", 40: "North Carolina", 60: "Hidden Lake" };
  function allowedFarms(matrix) {
    const farms = visibleProdScheduleFarms(matrix);
    if (typeof getBloomscapesAllowedFarms !== "function") return farms;
    const allowed2 = getBloomscapesAllowedFarms();
    const visible = typeof bloomscapesVisibleFarmChoices === "function" ? bloomscapesVisibleFarmChoices(allowed2) : allowed2;
    return farms.filter((farm) => visible.includes(farm.label));
  }
  function enterFarm(shell, farm) {
    shell.grid?.dispose();
    shell.farm = farm;
    const current2 = () => shell.current() && shell.farm === farm && (!shell.native || getBloomscapesFarm() === farm.label);
    const transport = createProdScheduleWorkspaceApi(shell.port, farm.id, current2);
    const preview3 = shell.port.preview;
    const context = {
      ...transport,
      current: current2,
      farm: farm.id,
      farmLabel: farm.label,
      level: preview3 ? "VIEW_ONLY" : farm.levels.schedule,
      crewManager: preview3 || shell.port.username,
      canReactivateShift: !preview3 && shell.port.username === "dylan_collyge",
      levels: farm.levels,
      resources: shell.matrix.resources.slice(1),
      schedule: createProdScheduleApi(transport.port)
    };
    shell.grid = mountProdScheduleFarmGrid(shell.frame, context, shell.farms.length > 1 ? () => farmScreen(shell) : null);
  }
  function selectFarm(shell, farm) {
    if (!shell.native || getBloomscapesFarm() === farm.label) return enterFarm(shell, farm);
    farmSwitch.set(shell.view, { username: shell.port.username, label: farm.label });
    void selectBloomscapesFarm(farm.label).catch((error) => {
      farmSwitch.delete(shell.view);
      if (shell.current()) shell.status.textContent = error.message;
    });
  }
  function farmScreen(shell) {
    shell.grid?.dispose();
    shell.grid = null;
    shell.farm = null;
    for (const key2 of ["farm", "access", "scheduleRowCount"]) delete shell.frame.root.dataset[key2];
    const host = shell.frame.open("Select Farm", null);
    if (shell.native) prefetchActiveProdSchedule(shell.port);
    const grid = funnelLauncher(host);
    for (const farm of shell.farms) {
      scheduleButton(grid, farm.label + " " + names[farm.id]).onclick = () => selectFarm(shell, farm);
    }
  }
  function permissions(shell, matrix) {
    if (!matrix || !shell.current()) return;
    const before = shell.matrix;
    shell.matrix = matrix;
    shell.farms = allowedFarms(matrix).filter((farm2) => !shell.port.preview || farm2.id === 10);
    shell.status.textContent = "";
    const selected = shell.farms.find((farm2) => farm2.id === shell.farm?.id);
    if (selected && JSON.stringify(selected.levels) === JSON.stringify(shell.farm.levels) && JSON.stringify(before) === JSON.stringify(matrix)) return;
    const requested = farmSwitch.get(shell.view);
    const switched = requested?.username === shell.port.username && requested.label === shell.port.farm;
    if (switched) farmSwitch.delete(shell.view);
    const farm = selected || switched && shell.farms.find((item) => item.label === requested.label);
    if (farm || shell.farms.length === 1) return selectFarm(shell, farm || shell.farms[0]);
    farmScreen(shell);
    if (!shell.farms.length) shell.status.textContent = "No accessible schedule farms.";
    else if (shell.native && !shell.farms.some((f) => f.label === shell.port.farm)) {
      shell.status.textContent = "Production Schedule is unavailable for " + shell.port.farm + ".";
    }
  }
  function connectFarm(shell, host) {
    if (!shell.native) return;
    const reconcile = () => {
      if (!shell.root.isConnected) return shell.controller.abort();
      const label = getBloomscapesFarm();
      if (label === shell.port.farm) return;
      farmSwitch.set(shell.view, { username: shell.port.username, label });
      shell.view.GncStagingOperations?.mountManagerSchedule(host);
    };
    for (const name of ["bloomscapes-farm-changing", "bloomscapes-farm-ready"]) {
      shell.view.addEventListener(name, reconcile, { signal: shell.controller.signal });
    }
  }
  async function refresh2(shell) {
    try {
      permissions(shell, await readMyProdSchedulePermissions(shell.port));
    } catch (error) {
      if (!shell.current()) return;
      shell.status.textContent = error.message + " ";
      scheduleButton(shell.status, "Retry access").onclick = () => {
        shell.status.textContent = "";
        void refresh2(shell);
      };
    }
  }
  function mountManagersProdScheduleShell(host, port) {
    if (!host) return;
    const previous = mounts.get(host);
    if (port.active() && previous?.port.owner === port.owner && previous.port.farm === port.farm && previous.port.username === port.username && previous.port.preview === port.preview && previous.current()) {
      permissions(previous, cachedProdSchedulePermissions(port));
      return;
    }
    previous?.grid?.dispose();
    previous?.controller.abort();
    host.replaceChildren();
    if (!port.active()) return;
    const root = appendProdScheduleElement(host, "section");
    root.className = "staging-plant-health prod-schedule-shell";
    const view2 = host.ownerDocument.defaultView;
    const shell = {
      root,
      view: view2,
      port,
      controller: new view2.AbortController(),
      native: typeof getBloomscapesFarm === "function",
      current: () => root.isConnected && port.active() && mounts.get(host)?.root === root
    };
    mounts.set(host, shell);
    shell.status = appendProdScheduleElement(root, "p", "Loading farm access\u2026");
    shell.status.setAttribute("role", "status");
    shell.frame = mountFunnelFrame(root);
    permissions(shell, cachedProdSchedulePermissions(port));
    connectFarm(shell, host);
    void refresh2(shell);
  }
  function unmountManagersProdScheduleShell(host) {
    if (!host) return false;
    const shell = mounts.get(host);
    if (!shell || host.querySelector("dialog[open], form, [data-line-editor]")) return false;
    shell.grid?.dispose();
    shell.controller.abort();
    mounts.delete(host);
    host.replaceChildren();
    return true;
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
    const { matrix, farm, fields: fields4 } = drawer;
    const selection = matrix.farms.find((entry) => entry.id === Number(farm.value));
    fields4.replaceChildren();
    for (const resource of matrix.resources) {
      addPermissionSelect(fields4, resource, selection.levels[resource.id], !matrix.editable || drawer.saving);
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
    const revision2 = ++drawer.revision;
    drawer.status.textContent = "Loading permissions\u2026";
    try {
      const matrix = await drawer.api.read(drawer.username);
      if (drawer.current() && revision2 === drawer.revision) renderDrawerFarms(drawer, matrix);
    } catch (error) {
      if (drawer.current() && revision2 === drawer.revision) drawer.status.textContent = error.message;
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
    const fields4 = appendProdScheduleElement(dialog, "div");
    fields4.className = "prod-schedule-permission-fields";
    const current2 = () => dialog.isConnected && port.active() && dialog.open;
    const drawer = {
      api: createProdSchedulePermsApi(port),
      current: current2,
      username,
      status,
      farm,
      fields: fields4,
      matrix: null,
      revision: 0,
      saving: false
    };
    trigger.addEventListener("click", () => {
      dialog.showModal();
      if (!drawer.saving) void loadDrawerMatrix(drawer);
    });
    farm.addEventListener("change", () => renderDrawerMatrix(drawer));
    fields4.addEventListener("change", (event) => {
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
    const preview3 = borrowedHelpPreview()?.username || "";
    const farm = getBloomscapesFarm();
    const active2 = () => Boolean(owner && nativeAuthSessionActive && owner === getSupabaseReadIdentityScope() && username === currentUser && preview3 === (borrowedHelpPreview()?.username || "") && (!borrowedHelpPreview() || farm === "10-PH" && ["danny_fountain", "rhett_davis"].includes(preview3)));
    return {
      owner,
      username,
      preview: preview3,
      farm,
      active: active2,
      send: (body, options2) => postAppFunctionJson(APP_API_FUNCTION_URL, body, { ...options2, timeoutMs: 15e3, label: "Production Schedule" })
    };
  }
  function canViewManagerSchedule() {
    const port = managerProdSchedulePort();
    const visible = managerProdScheduleAccess(port, () => {
      const view2 = getCurrentVisibleViewId();
      if (view2 === "managers") {
        prefetchActiveProdSchedule(port);
        scheduleManagersRender(true);
      }
      if (view2 === "home") syncBloomscapesHomeTileVisibility(document.getElementById("home-dashboard-grid"));
    });
    if (visible && getCurrentVisibleViewId() === "managers") prefetchActiveProdSchedule(port);
    return visible;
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
  function createStagingPlantHealthClient({ farm, active: active2, send }) {
    async function command2(commandName, fields4) {
      if (!active2()) throw new Error("The current farm has changed.");
      const result = await send({ action: "staging_plant_health", farm, command: commandName, fields: fields4 });
      if (!active2()) throw new Error("The current farm has changed.");
      if (result?.ok !== true) throw new Error("Plant Health could not confirm the operation.");
      return result.data;
    }
    return {
      async permissions() {
        const data2 = expectFarm(await command2("permissions"), farm);
        if (!levels.has(data2.pest) || !levels.has(data2.scout)) throw new Error("Plant Health access could not be confirmed.");
        return data2;
      },
      async list(mode, cursor = {}, history2 = false) {
        const rows = await command2(mode === "scout" ? "scout_read" : "diagnostic_read", { ...cursor, history: history2 });
        if (!Array.isArray(rows)) throw new Error("Plant Health returned an invalid page.");
        return rows.map((row) => expectFarm(row, farm));
      },
      async saveScout(fields4) {
        const receipt = expectFarm(await command2("scout_create", fields4), farm);
        const identity = ["id", "locationcode", "itemcode", "contsize", "category", "scout_notes"];
        if (identity.some((key2) => receipt[key2] !== fields4[key2])) throw new Error("The Scout receipt did not confirm this report.");
        return receipt;
      },
      async referScout(id) {
        const receipt = expectFarm(await command2("diagnostic_create", { id }), farm);
        if (receipt.scout_id !== id) throw new Error("The diagnostic receipt did not confirm this report.");
        return receipt;
      },
      async review(row, status, diagnosis, notes) {
        const receipt = expectFarm(await command2("diagnostic_review", {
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
  async function readStagingReclassHistory({ farm, active: active2, send }, cursor = {}) {
    if (!active2()) return [];
    const result = await send({ action: "staging_reclass_office_history", farm, ...cursor });
    if (!active2()) return [];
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
  function element(parent, tag3, text4 = "") {
    const node = parent.ownerDocument.createElement(tag3);
    node.textContent = text4;
    parent.append(node);
    return node;
  }
  function button3(parent, text4, handler) {
    const control2 = element(parent, "button", text4);
    control2.type = "button";
    control2.addEventListener("click", handler);
    return control2;
  }
  function input(parent, name, caption, maxLength, required = false) {
    const label = element(parent, "label", caption);
    const field4 = element(label, maxLength > 500 ? "textarea" : "input");
    field4.name = name;
    field4.required = required;
    field4.maxLength = maxLength;
    return field4;
  }
  async function perform(ctx, control2, work2) {
    control2.disabled = true;
    ctx.status.textContent = "Working\u2026";
    try {
      const message = await work2();
      if (ctx.current()) ctx.status.textContent = message;
    } catch (error) {
      if (ctx.current()) ctx.status.textContent = error.message;
    } finally {
      control2.disabled = false;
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
      const fields4 = Object.fromEntries(new FormData(form));
      const fingerprint = JSON.stringify(fields4);
      if (attempt?.fingerprint !== fingerprint) attempt = { fingerprint, id: crypto.randomUUID() };
      void perform(ctx, save, async () => {
        const row = await ctx.client.saveScout({ ...fields4, id: attempt.id });
        if (!ctx.current()) return "";
        attempt = null;
        if (JSON.stringify(Object.fromEntries(new FormData(form))) === fingerprint) form.reset();
        const target2 = renderScoutRow(ctx, row, ctx.rows);
        ctx.rows.prepend(target2);
        return "Scout report saved.";
      });
    });
  }
  function renderScoutRow(ctx, row, list2) {
    const item = element(list2, "li");
    element(item, "strong", [row.locationcode, row.itemcode, row.contsize, row.category].join(" \xB7 "));
    if (row.scout_notes) element(item, "p", row.scout_notes);
    if (ctx.levels.pest === "FULL_EDIT" && row.category === "Pests") {
      const refer = button3(item, "Create diagnostic review", () => perform(ctx, refer, async () => {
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
      button3(buttons, label, () => selectMode2(ctx, mode));
    }
    ctx.body = element(ctx.root, "div");
    selectMode2(ctx, ctx.levels.scout !== "HIDDEN" ? "scout" : "pest");
  }
  function selectMode2(ctx, mode) {
    ctx.body.replaceChildren();
    const surface = element(ctx.body, "section");
    element(surface, "h3", mode === "scout" ? "Scout Reports" : "Pest Diagnostics");
    const current2 = () => ctx.current() && surface.isConnected;
    const panel = { ...ctx, current: current2 };
    if (mode === "scout" && panel.levels.scout === "FULL_EDIT") scoutForm(panel, surface);
    const history2 = mode === "scout" ? input(surface, "history", "Include expired reports", 0) : null;
    if (history2) history2.type = "checkbox";
    panel.rows = element(surface, "ul");
    const end = element(surface, "div");
    const retry = button3(surface, "Retry records", () => void loadRecords(state));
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
    const current2 = () => panel.current() && state.generation === generation;
    try {
      const page = await panel.client.list(mode, state.cursor, history2?.checked);
      if (!current2()) return;
      const last = page.at(-1);
      state.remaining = page.length === 40 && last.id !== state.cursor?.before_id;
      state.cursor = last ? pagingCursor(mode, last) : void 0;
      hydrateFullList(
        panel.rows,
        page,
        (host, row) => appendPlantHealthRecord(panel, mode, host, row),
        { append: true, current: current2 }
      );
      panel.status.textContent = panel.rows.children.length ? "" : "No records in this farm.";
    } catch (error) {
      if (!current2()) return;
      panel.status.textContent = error.message;
      retry.hidden = false;
    } finally {
      if (state.flight === generation) state.flight = void 0;
      if (current2()) observeRecords(state);
    }
  }
  function observeRecords(state) {
    observeContinuousListEnd(state.end, state.remaining && state.retry.hidden ? () => loadRecords(state) : null);
  }
  function appendPlantHealthRecord(panel, mode, host, row) {
    const card = mode === "scout" ? renderScoutRow(panel, row, host) : diagnosticRow(panel, row);
    if (mode !== "scout") host.append(card);
    if (card) deferCardLayout(card);
  }
  async function mountStagingPlantHealth(host, port) {
    if (activePanels.get(host)?.owner === port.owner) return;
    const root = host.ownerDocument.createElement("section");
    root.className = "staging-plant-health";
    activePanels.get(host)?.root.remove();
    activePanels.set(host, { root, owner: port.owner });
    const current2 = () => activePanels.get(host)?.root === root && host.isConnected && port.active();
    const client = createStagingPlantHealthClient(port);
    const levels2 = await client.permissions();
    if (!current2() || levels2.pest === "HIDDEN" && levels2.scout === "HIDDEN") return;
    host.append(root);
    const status = element(root, "p");
    status.setAttribute("role", "status");
    plantHealthTabs({ root, status, current: current2, client, levels: levels2 });
  }

  // src/views/grower/grower-eval-feed.js
  function notePhoto(value) {
    const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
    if (url?.protocol !== "https:") return null;
    const link = el("a", null, { href: url.href, target: "_blank", rel: "noopener noreferrer" });
    link.append(el("img", null, { src: url.href, alt: "Eval photo", loading: "lazy", referrerpolicy: "no-referrer" }));
    return link;
  }
  function noteCard(row, edit2) {
    const card = el("article");
    deferCardLayout(card);
    const block = row.blocknumber + row.blockalpha;
    card.append(
      el("h3", row.variety || row.itemcode),
      el("p", [block, row.locationcode, row.lotcode, row.itemcode].filter(Boolean).join(" \xB7 ")),
      el("h4", "Note for Grower"),
      el("p", row.note_for_grower),
      el("h4", "Eval Spec"),
      el("p", row.eval_spec || "\u2014"),
      el("small", [row.created_by, new Date(row.created_at).toLocaleDateString()].join(" \xB7 "))
    );
    card.append(...(row.eval_photo_urls || []).map(notePhoto).filter(Boolean));
    if (edit2) card.append(button("Edit Eval Note", () => edit2(row, card)));
    return card;
  }
  function exactStockChoice(rows) {
    const select = el("select", null, { required: "" });
    select.append(el("option", "Select a location and lot", { value: "" }));
    for (const [index, row] of rows.entries()) {
      select.append(el("option", [row.locationcode, row.lotcode].filter(Boolean).join(" \xB7 "), { value: String(index) }));
    }
    return select;
  }
  function noteEditor(host, rows, service, active2, saved) {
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
      if (!active2() || submit.disabled || !note.value.trim() || choice?.value === "") return;
      submit.disabled = discard.disabled = true;
      try {
        const receipt = await service.saveNote(rows[Number(choice?.value || 0)], note.value.trim(), spec.value.trim() || null);
        if (active2() && form.isConnected) saved(receipt, form);
      } catch {
        if (active2()) status.textContent = "Eval Note could not be saved. Your draft is still open.";
      } finally {
        submit.disabled = discard.disabled = false;
      }
    };
    host.append(form);
    (choice || note).focus();
  }
  function evalFeed(service, active2, writable) {
    const section = el("details", null, { "data-grower-eval-notes": "" });
    const list2 = el("div"), status = el("p", null, { role: "status" }), end = el("div");
    const retry = button("Retry Eval notes", load2);
    retry.hidden = true;
    section.append(el("summary", "Eval Notes"), el("h2", "Eval Notes for Grower"), list2, status, end, retry);
    let offset = 0, pending = false, remaining = true;
    const current2 = () => active2() && section.isConnected && section.open;
    const edit2 = writable ? (row, card) => {
      if (card.querySelector("form")) return;
      noteEditor(card, [row], service, active2, (receipt) => card.replaceWith(noteCard(receipt, edit2)));
    } : null;
    const draw = (host, row) => host.append(noteCard(row, edit2));
    const observe = () => observeContinuousListEnd(end, current2() && remaining && retry.hidden ? load2 : null);
    async function load2() {
      if (!current2() || pending || !remaining) return;
      pending = true;
      retry.hidden = true;
      try {
        const notes = await service.notes(offset);
        if (!active2() || !section.isConnected) return;
        hydrateFullList(list2, notes, draw, { append: true, current: active2 });
        offset += notes.length;
        remaining = notes.length === growerNotePageSize;
        status.textContent = offset ? "" : "No Eval notes for this farm.";
      } catch {
        if (active2()) status.textContent = "Eval notes could not be loaded.";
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
  function appendEvalNoteAction(host, rows, service, active2) {
    host.append(button("Add Eval Note", () => {
      if (!active2() || host.querySelector("form")) return;
      const distinct = exactNoteRows(rows());
      if (!distinct.length) {
        host.append(el("p", "No current locations match this crop.", { role: "status" }));
        return;
      }
      noteEditor(
        host,
        distinct,
        service,
        () => host.isConnected && active2(),
        (receipt, form) => form.replaceWith(el("p", "Eval Note saved for " + receipt.locationcode + ".", { role: "status" }))
      );
    }));
  }

  // src/views/grower/grower-block-groups.js
  var natural3 = new Intl.Collator(void 0, { numeric: true });
  function least(prior, next) {
    return [prior, next].filter(Boolean).sort()[0] || "";
  }
  function blockNumberLabel(group) {
    return group.alpha + "." + group.number;
  }
  function addCrop(group, row, itemcode) {
    const prior = group.items.get(itemcode);
    const locations = prior?.locations ?? /* @__PURE__ */ new Set();
    const location2 = row.locationcode || row.LOCATIONCODE;
    if (location2) locations.add(location2);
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
    return [...groups.values()].sort((a, b) => natural3.compare(blockNumberLabel(a), blockNumberLabel(b)));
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
      const text4 = [crop.variety, crop.itemcode, group.alpha, group.label, blockNumberLabel(group), ...crop.locations || []].join(" ").toLowerCase();
      return terms.every((term) => text4.includes(term));
    };
  }
  function matchCrop(crop, group, matches, filters, now) {
    if (filters.year && crop.sale_year !== filters.year || filters.size && crop.container_size !== filters.size) return null;
    if (filters.category && !matches.some((row) => row.category === filters.category)) return null;
    if (!filters.matches(crop, group)) return null;
    const active2 = !filters.readOnlyHistory && matches.find((row) => Date.parse(row.expires_at) > now && (!filters.category || row.category === filters.category));
    return { ...crop, active: active2 };
  }
  function blockGroups(groups, rows, filters) {
    const records = inspectionIndex(rows), alphas = /* @__PURE__ */ new Map(), now = Date.now();
    for (const group of groups) {
      const crops = [...group.items.values()].map((crop) => {
        const matches = records.get(JSON.stringify([group.alpha, group.number, crop.itemcode])) || [];
        return matchCrop(crop, group, matches, filters, now);
      }).filter(Boolean).sort((a, b) => natural3.compare(a.variety, b.variety) || natural3.compare(a.itemcode, b.itemcode));
      if (!crops.length) continue;
      if (!alphas.has(group.alpha)) alphas.set(group.alpha, []);
      alphas.get(group.alpha).push({ ...group, crops });
    }
    return alphas;
  }
  function pill(label, action) {
    const control2 = button(label, action);
    control2.className = "drive-excel-filter-pill";
    return control2;
  }
  function choicePill(label, select) {
    const menu = el("div", null, { class: "grower-filter-options", popover: "auto", "aria-label": label });
    const trigger = pill(label, open2);
    trigger.setAttribute("aria-expanded", "false");
    menu.ontoggle = (event) => trigger.setAttribute("aria-expanded", String(event.newState === "open"));
    let selected = "";
    function open2() {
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
    function choices(entries) {
      menu.replaceChildren(...["", ...entries].map((value) => {
        const option = button(value || "All", () => choose(value));
        option.dataset.value = value;
        option.setAttribute("aria-pressed", String(value === selected));
        return option;
      }));
    }
    return { trigger, menu, choices };
  }
  function togglePill(label, change) {
    const control2 = pill(label, () => {
      const enabled = control2.getAttribute("aria-pressed") !== "true";
      control2.setAttribute("aria-pressed", String(enabled));
      change(enabled);
    });
    control2.setAttribute("aria-pressed", "false");
    return control2;
  }
  function filterBar(filters, change, toggleNotes, { issueCategories = categories, label = "Grower filters" } = {}) {
    const bar = el("div", null, { class: "drive-toolbar-rail grower-filter-rail", "aria-label": label });
    const category = choicePill("Category", (value) => {
      filters.category = value;
      change(false);
    });
    const year = choicePill("Sale Year (SY)", (value) => {
      filters.year = value;
      change(false);
    });
    const size = choicePill("Container Size", (value) => {
      filters.size = value;
      change(false);
    });
    const history2 = togglePill("Show Everything", (enabled) => {
      filters.history = enabled;
      change(true);
    });
    category.choices(issueCategories);
    bar.append(category.trigger, year.trigger, size.trigger, history2);
    if (toggleNotes) bar.append(togglePill("Eval Notes", toggleNotes));
    function choices(rows) {
      year.choices(uniqueValues(rows, "sale_year"));
      size.choices(uniqueValues(rows, "container_size"));
    }
    return { bar, choices, menus: [category.menu, year.menu, size.menu] };
  }
  function uniqueValues(rows, field4) {
    return [...new Set(rows.map((row) => row[field4]).filter(Boolean))].sort((a, b) => a.localeCompare(b, void 0, { numeric: true }));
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
    const search2 = el("input", null, {
      type: "search",
      class: "sr-only",
      "data-grower-search": "",
      placeholder: label,
      "aria-label": label,
      tabindex: "-1",
      readonly: ""
    });
    const target2 = button(null, back);
    target2.className = "grower-detail-back-target";
    target2.dataset.secondaryBack = "true";
    target2.setAttribute("aria-hidden", "true");
    target2.tabIndex = -1;
    detail.prepend(search2);
    detail.append(target2);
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
  function assertActive(active2) {
    if (!active2()) throw new Error("The Grower session has changed.");
  }
  async function saveInspectionDraft(service, draft, progress) {
    const { crop, row, entries, spec, photos, receipts, active: active2 } = draft;
    for (const { category, notes } of entries) {
      assertActive(active2);
      let receipt = receipts.get(category);
      if (!receipt) {
        progress("Saving " + category + "\u2026");
        const saved = await service.save(row?.id, crop, category, notes, spec);
        receipt = { id: saved.id, attached: 0 };
        receipts.set(category, receipt);
      }
      while (receipt.attached < photos.length) {
        assertActive(active2);
        const file = photos[receipt.attached];
        progress("Attaching " + file.name + " to " + category + "\u2026");
        await service.upload(receipt.id, file);
        receipt.attached++;
      }
    }
  }
  function issueFields(options2, { label, initialCategory, initialNotes = "" }) {
    const group = el("fieldset", null, { class: "grower-issues" });
    const chips = el("div", null, { class: "grower-issue-chips" });
    const notes = el("div");
    const selected = new Set(initialCategory ? [initialCategory] : []);
    const editors = new Map(options2.map((category) => [category, field(
      category + " \u2014 " + label,
      el("textarea", initialNotes, { class: "input-field resize-y dark:bg-[var(--bg-surface)] dark:text-[var(--text-main)] dark:border-[var(--border-subtle)]", maxlength: "8000", rows: "3" })
    )]));
    group.append(el("legend", "Issue Category", { class: "grower-detail-micro text-[10px] font-bold text-gray-500 uppercase" }), chips, notes);
    for (const category of options2) {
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
    const values2 = () => options2.filter((category) => selected.has(category)).map((category) => ({
      category,
      notes: editors.get(category).querySelector("textarea").value
    }));
    return { group, values: values2 };
  }
  function shearListButton(shear, detail, status) {
    const shearButton = button("Add to Shear List", () => shear(detail, status, shearButton));
    shearButton.className = "mt-3 w-full rounded-xl border border-lime-200 bg-lime-50 px-4 py-3 text-[11px] font-black uppercase tracking-[0.14em] text-lime-800 shadow-sm active:scale-95";
    shearButton.prepend(el("i", null, { class: "ph-bold ph-scissors mr-1 text-base align-middle", "aria-hidden": "true" }));
    return shearButton;
  }
  function saveHandler(close, form, controls, state) {
    const { fields: fields4, status, submit, issues, spec, photos } = controls;
    const { service, crop, row, active: active2, receipts } = state;
    return async (event) => {
      event.preventDefault();
      if (submit.disabled || !active2()) return;
      const entries = issues.values();
      if (!entries.length) {
        status.textContent = "Select at least one issue category.";
        issues.group.querySelector("button").focus();
        return;
      }
      form.setAttribute("aria-busy", "true");
      fields4.disabled = submit.disabled = true;
      status.textContent = "Saving inspection\u2026";
      try {
        if (!writer(await service.access()) || !active2()) throw new Error("Edit permission is required.");
        await saveInspectionDraft(
          service,
          { crop, row, entries, spec: spec.value, photos: photos.files(), receipts, active: active2 },
          (message) => {
            status.textContent = message;
          }
        );
        if (active2()) close();
      } catch (error) {
        status.textContent = receipts.size ? "Save incomplete. Retry to finish attaching photos and saving categories. " + error.message : error.message;
        if (receipts.size) submit.textContent = "Retry save";
      } finally {
        fields4.disabled = receipts.size > 0;
        submit.disabled = false;
        form.removeAttribute("aria-busy");
      }
    };
  }
  function inspectionControls(row) {
    const form = el("form", null, { class: "grower-detail-content" });
    const fields4 = el("fieldset"), actions = el("div", null, { class: "grower-inspection-actions" });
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
    fields4.append(photos.group, field("Average Spec", spec), issues.group);
    actions.append(status, submit);
    form.append(fields4, actions);
    return { form, fields: fields4, status, submit, issues, spec, photos };
  }
  function inspectionDetail(frame, browse, state, refresh3, shear) {
    if (!state.active() || frame.querySelector("[data-grower-item-detail]")) return;
    const { crop, row } = state;
    const label = row ? "Edit inspection" : "New inspection";
    const detail = el("section", null, { class: "grower-item-detail", "data-grower-item-detail": "", "aria-label": label });
    const controls = inspectionControls(row);
    const { form, fields: fields4, submit, photos, status } = controls;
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
      if (receipts.size) void refresh3();
    }
    const header = itemDetailHeader(crop);
    if (shear) fields4.append(shearListButton(shear, detail, status));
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
  function blockDrill(area, totals, edit2, noteAction, label = "Grower") {
    const crumb = el("nav", null, { "aria-label": label + " block breadcrumb", hidden: "" });
    const list2 = el("div", null, { class: "grower-drill-list" });
    let alphas = /* @__PURE__ */ new Map(), alpha = "", number4 = "";
    const back = button("\u2039 Back", () => select(number4 ? alpha : ""));
    back.dataset.secondaryBack = "true";
    const path = el("span");
    crumb.append(back, path);
    area.append(crumb, list2);
    function select(nextAlpha, nextNumber = "") {
      alpha = nextAlpha;
      number4 = nextNumber;
      paint3();
      if (crumb.hidden) list2.querySelector("button")?.focus({ preventScroll: true });
      else back.focus({ preventScroll: true });
    }
    function paint3() {
      const blocks = alphas.get(alpha);
      const block = blocks?.find((group) => group.number === number4);
      crumb.hidden = !alpha;
      path.textContent = [label, alpha, block && blockNumberLabel(block)].filter(Boolean).join(" \u203A ");
      list2.replaceChildren();
      if (!alphas.size) {
        list2.append(el("p", "No matching blocks."));
        return;
      }
      if (block) {
        void renderCrops(list2, block, totals, edit2, noteAction);
        return;
      }
      const rows = blocks ? numberRows(blocks, select) : alphaRows(alphas, select);
      list2.append(...rows);
    }
    return (groups) => {
      alphas = groups;
      if (!alphas.has(alpha)) alpha = "";
      if (!alpha || !alphas.get(alpha).some((group) => group.number === number4)) number4 = "";
      paint3();
    };
  }
  async function loadInventory(context, current2) {
    if (context.inventory().length || !current2()) return;
    await context.pendingInventory();
    if (context.inventory().length || !current2()) return;
    const loaded = await hydrateColdSource("master");
    if (!loaded && current2() && !context.inventory().length) throw new Error("Inventory has not loaded.");
  }
  function groupButton(markup, open2) {
    const template = el("template");
    template.innerHTML = markup;
    const source = template.content.firstElementChild;
    const row = button(null, open2);
    row.className = source.className;
    row.setAttribute("aria-label", source.getAttribute("aria-label"));
    row.append(...source.childNodes);
    return row;
  }
  function alphaRow(alpha, groups, open2) {
    const crops = groups.reduce((count, group) => count + group.crops.length, 0);
    const markup = renderDriveBlockGroupCard({ block: alpha, rowCount: crops, blockNumberCount: groups.length });
    const row = groupButton(markup.replace(" Rows &bull; ", " Crops &bull; "), open2);
    row.dataset.growerAlpha = alpha;
    return row;
  }
  function numberRow(group, open2) {
    const markup = renderDriveLocationGroupCard({ location: blockNumberLabel(group), rowCount: group.crops.length });
    const row = groupButton(markup.replace(" Rows", " Crops"), open2);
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
  function cropCard(crop, edit2) {
    const card = edit2 ? button(null, (event) => edit2(crop, null, event.currentTarget)) : el("article");
    card.className = "crop app-smart-card app-smart-card--inventory app-drive-compact-card app-inventory-card-overhaul rounded-xl border shadow-sm";
    card.dataset.growerCrop = crop.itemcode;
    const metrics2 = el("div", null, { class: "app-card-qty-row" });
    metrics2.append(cropMetric("On Hand", crop.aggregated_on_hand), cropMetric("Available", crop.aggregated_available));
    card.append(
      el("strong", crop.variety, { class: "app-card-title" }),
      el("span", crop.itemcode + " \xB7 SY " + (crop.sale_year || "\u2014") + " \xB7 " + (crop.container_size || "\u2014")),
      metrics2
    );
    return card;
  }
  function cropActions(crop, record2, edit2, noteAction) {
    const card = cropCard(crop, edit2);
    if ((!record2 || !edit2) && !noteAction) return card;
    const actions = el("div", null, { class: "grower-crop-actions" });
    actions.append(card);
    if (noteAction) noteAction(actions, crop);
    if (!record2 || !edit2) return actions;
    const modify = button("Edit inspection", (event) => edit2(crop, record2, event.currentTarget));
    modify.setAttribute("aria-label", "Edit inspection for " + crop.variety);
    actions.append(modify);
    return actions;
  }
  async function renderCrops(list2, group, totals, edit2, noteAction) {
    const result = el("div", "Loading crop totals\u2026", { "role": "status" });
    list2.append(result);
    try {
      const rows = await totals(group);
      if (!result.isConnected) return;
      const current2 = new Map(rows.map((row) => [row.itemcode, row]));
      const cards = group.crops.filter((crop) => current2.has(crop.itemcode)).map((crop) => cropActions({ ...current2.get(crop.itemcode), locations: crop.locations }, crop.active, edit2, noteAction));
      result.replaceChildren(...cards.length ? cards : ["No current crops in this block."]);
      result.removeAttribute("role");
    } catch {
      if (result.isConnected) result.replaceChildren(button("Retry crop totals", () => {
        result.remove();
        void renderCrops(list2, group, totals, edit2, noteAction);
      }));
    }
  }
  function exactCropRows(inventory, crop) {
    return inventory.filter((row) => {
      const block = blockOf(row);
      return block?.alpha === crop.blockalpha && block?.number === crop.blocknumber && (row.ITEMCODE || row.itemcode) === crop.itemcode && (row.LOCATIONCODE || row.locationcode);
    }).map((row) => resolveCanonicalInventoryRow(row)).filter(Boolean);
  }
  function returnToInspection(detail, modal, active2, trigger) {
    const observer = new MutationObserver(() => {
      if (!modal.classList.contains("hidden") && active2()) return;
      observer.disconnect();
      if (!active2() || !detail.isConnected) return;
      detail.hidden = false;
      trigger.focus({ preventScroll: true });
    });
    detail.addEventListener("grower-detail-dispose", () => observer.disconnect(), { once: true });
    observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
    detail.hidden = true;
  }
  function growerShearAction(inventory, crop, active2) {
    return (detail, status, trigger) => {
      if (!active2()) return;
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
      if (!modal.classList.contains("hidden")) returnToInspection(detail, modal, active2, trigger);
    };
  }
  function reportsArea(service, active2, edit2) {
    const history2 = el("details"), archive = el("div");
    let records = [];
    const mounted3 = () => active2() && history2.open;
    const draw = (host, row) => {
      const change = edit2 ? () => edit2(row, row) : null;
      const card = inspectionCard(row, service.totals, service, mounted3, change);
      deferCardLayout(card);
      host.append(card);
    };
    function paint3() {
      if (mounted3()) hydrateFullList(archive, records, draw, { current: mounted3 });
      else {
        cancelListHydration(archive);
        archive.replaceChildren();
      }
    }
    history2.ontoggle = paint3;
    history2.append(el("summary", "Inspection reports"), archive);
    return { history: history2, update(found) {
      records = found;
      paint3();
    } };
  }
  function mountCropBrowser(frame, service, context, access) {
    const area = el("section", null, { "aria-label": "Crop Inspections" });
    const status = el("p", null, { role: "status" });
    const browse = el("div");
    const active2 = () => frame.isConnected && context.active();
    let rows = [], revision2 = 0, groups = groupIndex(context.inventory());
    const filters = { category: "", year: "", size: "", history: false, matches: cropSearch("") };
    const filter = filterBar(filters, (changed) => {
      if (changed) void refresh3();
      else paint3();
    });
    const edit2 = writer(access) ? (crop, row, opener) => inspectionDetail(
      frame,
      area,
      { service, crop, row, active: active2, opener },
      refresh3,
      growerShearAction(context.inventory, crop, active2)
    ) : null;
    const reports = reportsArea(service, active2, edit2);
    const search2 = el("input", null, {
      type: "search",
      class: "input-field",
      "data-grower-search": "",
      placeholder: "Search Names or Locs...",
      "aria-label": "Search Names or Locs...",
      autocomplete: "off",
      enterkeyhint: "search"
    });
    search2.oninput = () => {
      filters.matches = cropSearch(search2.value);
      paint3();
    };
    area.append(search2, filter.bar, ...filter.menus, status, browse, reports.history);
    const canWriteNote = access.edit_note_for_grower === "Y";
    const noteAction = canWriteNote ? (host, crop) => appendEvalNoteAction(host, () => exactCropRows(context.inventory(), crop), service, active2) : null;
    area.append(evalFeed(service, active2, canWriteNote));
    const render2 = blockDrill(browse, service.totals, edit2, noteAction);
    function paint3() {
      render2(blockGroups(groups, rows, filters));
      reports.update(filterRows(rows, filters));
    }
    async function refresh3() {
      const epoch = ++revision2;
      status.textContent = "Loading Grower blocks\u2026";
      const current2 = () => epoch === revision2 && active2();
      try {
        const [found] = await Promise.all([service.inspections(filters.history), loadInventory(context, current2)]);
        if (!current2()) return;
        rows = found;
        groups = groupIndex(context.inventory());
        filter.choices([...groups.flatMap((group) => [...group.items.values()]), ...rows]);
        status.textContent = "";
        paint3();
      } catch {
        if (current2()) status.replaceChildren("Grower data could not be refreshed. ", button("Retry", refresh3));
      }
    }
    frame.append(area);
    paint3();
    void refresh3();
  }
  function mountGrowerWorkspace(panel, context, access) {
    const frame = el("section", null, { class: "grower-workspace-drill", "aria-label": "Grower" });
    panel.append(frame);
    mountCropBrowser(frame, growerService(context), context, access);
  }

  // src/engine/production-prop-model.js
  function matchesPropBay(bay, query) {
    const text4 = [
      bay.itemcode,
      bay.commonname,
      bay.variety_code,
      bay.greenhouse_code,
      bay.bay_code,
      bay.prop_location_display,
      bay.erp_bridge_loc,
      ...bay.mother_source_blocks || [],
      bay.reserved_ps_line_id
    ].filter(Boolean).join(" ").toLowerCase();
    const words = String(query ?? "").trim().toLowerCase().split(/\s+/);
    const compact = (value) => value.replace(/[^\p{L}\p{N}]/gu, "");
    return words.every((word) => text4.includes(word)) || compact(text4).includes(compact(words.join("")));
  }
  function calculatePropTrays(qty2, cells, percent) {
    if (!Number.isSafeInteger(qty2) || qty2 <= 0 || !Number.isSafeInteger(cells) || cells <= 0 || !Number.isFinite(percent) || percent <= 0 || percent > 100) return null;
    return Math.ceil(qty2 * 1e4 / (cells * Math.round(percent * 100)));
  }
  function propDaysBetween(start, end) {
    return (Date.parse(end) - Date.parse(start)) / 864e5;
  }

  // src/engine/keyer-slip-pdf-engine.js
  var pageSize2 = [612, 792];
  var ascii = (value) => String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[·–—]/g, "-").replace(/[^\x20-\x7e]/g, "?");
  var pdfText = (value) => ascii(value).replace(/[\\()]/g, "\\$&");
  var rowFields = [
    ["Farm", "warehouse_id"],
    ["Itemcode", "itemcode"],
    ["Common Name", "commonname"],
    ["Container Size", "contsize"],
    ["Planting Type", "planting_type"],
    ["Qty", "qty"],
    ["Source Code", "source_code"],
    ["Lot Code", "lotcode"],
    ["From LocationCode", "from_locationcode"],
    ["To LocationCode", "to_locationcode"],
    ["PS Line ID", "ps_line_id"],
    ["Sub for Itemcode", "sub_from_itemcode"],
    ["Mother Blocks", "mother_source_blocks"]
  ];
  function wrapKeyerText(value, width = 57) {
    const words = ascii(value).match(new RegExp(".{1," + width + "}(?:\\s+|$)|.{1," + width + "}", "g")) ?? [""];
    return words.map((word) => word.trim());
  }
  function keyerVectorText(text4, x, y, size) {
    return "/F1 " + size + " Tf 1 0 0 1 " + x + " " + y + " Tm (" + pdfText(text4) + ") Tj";
  }
  function keyerPageStream(slip) {
    const fields4 = rowFields.map(([label, key2]) => {
      const value = Array.isArray(slip[key2]) ? slip[key2].join(", ") : slip[key2];
      return { label, lines: wrapKeyerText(value || "\u2014") };
    });
    const lineCount = fields4.reduce((count, field4) => count + field4.lines.length + 1, 0);
    const step = Math.min(20, Math.floor(655 / lineCount));
    const size = Math.min(11, Math.max(6, step - 2));
    const text4 = [keyerVectorText("Keyer Slip " + slip.slip_number, 42, 742, 21)];
    let y = 691;
    for (const { label, lines } of fields4) {
      text4.push(keyerVectorText(label, 42, y, size));
      for (const line of lines) {
        text4.push(keyerVectorText(line, 184, y, size));
        y -= step;
      }
      y -= step;
    }
    return ["0.07 0.20 0.13 rg 0.07 0.20 0.13 RG", "42 711 m 570 711 l S", "BT", ...text4, "ET"].join("\n") + "\n";
  }
  function keyerPdfObjects(slips) {
    const pageNumbers = slips.map((_, index) => 4 + index * 2);
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [" + pageNumbers.map((number4) => number4 + " 0 R").join(" ") + "] /Count " + slips.length + " >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>"
    ];
    for (const [index, slip] of slips.entries()) {
      const stream = keyerPageStream(slip);
      objects.push(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + pageSize2.join(" ") + "] /Resources << /Font << /F1 3 0 R >> >> /Contents " + (pageNumbers[index] + 1) + " 0 R >>",
        "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream"
      );
    }
    return objects;
  }
  function buildKeyerSlipPdf(slips) {
    if (!Array.isArray(slips) || !slips.length || slips.some((slip) => !slip?.slip_number || !slip?.itemcode || !Number.isSafeInteger(slip.qty) || slip.qty <= 0)) throw new TypeError("Select confirmed keyer slips.");
    let document2 = "%PDF-1.4\n";
    const offsets = [0];
    for (const [index, body] of keyerPdfObjects(slips).entries()) {
      offsets.push(document2.length);
      document2 += index + 1 + " 0 obj\n" + body + "\nendobj\n";
    }
    return new TextEncoder().encode(document2 + "xref\n0 " + offsets.length + "\n0000000000 65535 f \n" + offsets.slice(1).map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("") + "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + document2.length + "\n%%EOF\n");
  }

  // src/services/production-prop-transport.js
  var commandReads = /* @__PURE__ */ new Set(["permissions", "inventory", "shortages", "keying_slips", "lineage"]);
  async function sendProductionProp(context, action, input2 = {}) {
    if (!context.active() || !context.client) throw new Error("The Production session has changed.");
    const read = commandReads.has(action);
    const response = await context.client.rpc("staging_prop_ops_v1", {
      p_farm: context.farm,
      p_action: action,
      p_input: input2
    }).abortSignal(AbortSignal.timeout(read ? 12e3 : 18e3));
    if (!context.active()) throw new Error("The Production session has changed.");
    if (response.error) {
      const error = new Error(response.error.message || "Production Prop is unavailable.");
      error.code = response.error.code;
      throw error;
    }
    if (!read && (response.data?.command_id !== input2.command_id || (response.data?.bay ?? response.data?.slip)?.warehouse_id !== context.farm)) {
      throw new Error("The service did not confirm this Prop command.");
    }
    return response.data;
  }

  // src/views/production-prop-fields.js
  var htmlEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  var editableFields = [
    ["itemcode", "Itemcode", "text", true],
    ["commonname", "Common Name", "text"],
    ["variety_code", "Variety code", "text"],
    ["contsize", "Container size", "text", true],
    ["plant_group_code", "Plant group", "text"],
    ["greenhouse_code", "Greenhouse", "text", true],
    ["bay_code", "Bay", "text", true],
    ["tray_count", "Tray count", "number", true],
    ["cells_per_tray", "Cells per tray", "number", true],
    ["stick_date", "Stick date", "date"],
    ["ready_date", "Ready date", "date"],
    ["pull_window_label", "Pull window", "text"],
    ["care_schedule_note", "Care schedule note", "text"],
    ["mother_source_blocks", "Mother blocks (comma separated)", "text"],
    ["trial_treatment_tag", "Biological / Trial Tag", "text"],
    ["flag_marker_note", "Flag marker note", "text"],
    ["reserved_order_note", "Reserved order note", "text"]
  ];
  var stages3 = [
    ["mother_cuttings", "Mother cuttings"],
    ["stuck_unrooted", "Stuck unrooted"],
    ["rooted_liner", "Rooted liner"],
    ["potted_prop_hold", "Potted Prop hold"]
  ];
  function escapePropMarkup(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => htmlEntities[character]);
  }
  function propControl(name, label, type, value, required = false, extras = "") {
    return "<label>" + escapePropMarkup(label) + '<input name="' + name + '" type="' + type + '" value="' + escapePropMarkup(value) + '"' + (required ? " required" : "") + extras + "></label>";
  }
  function propStageOptions(stage) {
    const choices = stage === "field_return_watch" ? [...stages3, [stage, "Field return watch"]] : stages3;
    return '<label>Stage<select name="prop_stage">' + choices.map(([value, label]) => '<option value="' + value + '"' + (value === stage ? " selected" : "") + ">" + label + "</option>").join("") + "</select></label>";
  }
  function propFormFields(bay, operation, today) {
    if (operation === "upsert_bay") {
      const fields4 = editableFields.map(([name, label, type, required]) => propControl(
        name,
        label,
        type,
        Array.isArray(bay[name]) ? bay[name].join(", ") : bay[name],
        required,
        type === "number" ? ' min="0" step="1"' : ' maxlength="500"'
      ));
      return propStageOptions(bay.prop_stage) + fields4.join("");
    }
    if (operation === "root_sample") return propControl(
      "sampled_rooted_pct",
      "Sampled rooted %",
      "number",
      bay.sampled_rooted_pct,
      true,
      ' min="0" max="100" step="0.01"'
    );
    if (operation === "prehaul_pull") return propControl("qty", "Target liners", "number", "", true, ' min="1" step="1"') + propControl("target_date", "Target planting date", "date", today, true) + propControl("to_locationcode", "Destination LocationCode", "text", "") + '<p data-prop-calculation role="status"></p><label class="prop-checkbox" data-prop-early hidden><input name="confirm_early" type="checkbox"> Confirm pull more than 14 days early</label>';
    if (operation === "field_tray_return") return propControl("itemcode", "Confirm itemcode", "text", "", true) + propControl("greenhouse_code", "Confirm greenhouse", "text", "", true) + propControl("bay_code", "Confirm bay", "text", "", true) + propControl("tray_count", "Trays returned", "number", "", true, ' min="1" step="1"');
    if (operation === "reserve_line") return propControl("ps_line_id", "PS Line ID", "text", "", true) + propControl("qty", "Liners to reserve", "number", "", true, ' min="1" step="1"') + propControl("reserved_order_note", "Reserved order note", "text", bay.reserved_order_note);
    return "";
  }
  function readPropFields(form) {
    const data2 = new FormData(form);
    const numbers = /* @__PURE__ */ new Set(["tray_count", "cells_per_tray", "sampled_rooted_pct", "qty"]);
    return Object.fromEntries([...data2.entries()].map(([name, value]) => {
      if (name === "mother_source_blocks") return [name, value.split(",").map((block) => block.trim()).filter(Boolean)];
      if (name === "confirm_early") return [name, true];
      if (numbers.has(name)) return [name, value === "" ? null : Number(value)];
      return [name, value === "" ? null : value];
    }));
  }

  // src/views/production-prop-cards.js
  function control(text4, operation, identity = "", qualifier = "") {
    return '<button type="button" data-prop-action="' + operation + '" data-prop-id="' + escapePropMarkup(identity) + '" data-prop-qualifier="' + escapePropMarkup(qualifier) + '">' + escapePropMarkup(text4) + "</button>";
  }
  function renderPropBay(bay, writable, step) {
    const id = bay.prop_lot_id;
    const labels3 = [bay.commonname, bay.contsize, bay.prop_location_display, bay.erp_bridge_loc].filter(Boolean).join(" \xB7 ");
    const rows = "<p>" + escapePropMarkup(labels3) + "</p><p>" + escapePropMarkup(bay.prop_stage.replaceAll("_", " ")) + " \xB7 " + escapePropMarkup(bay.usable_liner_qty) + " usable liners" + (bay.sampled_rooted_pct === null ? "" : " \xB7 " + escapePropMarkup(bay.sampled_rooted_pct) + "% rooted") + "</p>";
    const details = [
      bay.mother_source_blocks?.join(", "),
      bay.reserved_ps_line_id,
      bay.flag_marker_note,
      bay.trial_treatment_tag,
      bay.reserved_order_note,
      bay.pull_window_label,
      bay.care_schedule_note
    ].filter(Boolean).map((value) => "<p>" + escapePropMarkup(value) + "</p>").join("");
    const watch = bay.return_watch_until ? '<p class="prop-watch">Return watch until ' + escapePropMarkup(bay.return_watch_until) + "</p>" : "";
    const edits = writable && step === "inventory" ? control("Edit Bay Group", "upsert_bay", id) + control("Update Rooted %", "root_sample", id) + (bay.reserved_ps_line_id ? control("Release reservation", "release_sub", id) : control("Reserve", "reserve_line", id)) : "";
    const pulls = writable && step === "pulls" ? control("Calculate tray pull", "prehaul_pull", id) + (bay.prehaul_trays > 0 ? control("Check in field return", "field_tray_return", id) : "") : "";
    return '<article class="prop-card" data-prop-bay="' + escapePropMarkup(id) + '"><h4>' + escapePropMarkup(bay.itemcode) + "</h4>" + rows + watch + details + '<div class="prop-actions">' + edits + pulls + control("View lineage", "lineage", bay.itemcode) + "</div></article>";
  }
  function renderPropShortage(row, writable) {
    const choices = row.candidates.map((candidate) => "<li><span>" + escapePropMarkup(candidate.itemcode) + " \xB7 " + escapePropMarkup(candidate.prop_location_display) + " \xB7 " + escapePropMarkup(candidate.surplus) + " surplus \xB7 $" + escapePropMarkup(candidate.unit_price) + (candidate.one_year_holdover ? " \xB7 1-Yr Holdover" : "") + "</span>" + (writable ? control("Allocate Sub", "allocate_sub", candidate.prop_lot_id, row.schedule_row_id) : "") + "</li>").join("");
    return '<article class="prop-card"><h4>' + escapePropMarkup(row.itemcode) + " \xB7 " + escapePropMarkup(row.commonname) + "</h4><p>" + escapePropMarkup(row.planting_type) + " \xB7 " + escapePropMarkup(row.contsize) + " \xB7 " + escapePropMarkup(row.target_date) + " \xB7 " + escapePropMarkup(row.shortage_qty) + " liners short</p><p>PS Line ID " + escapePropMarkup(row.ps_line_id) + "</p>" + (choices ? "<ul>" + choices + "</ul>" : "<p>No verified same-farm surplus.</p>") + "</article>";
  }
  function renderPropSlip(slip, writable) {
    const keyed = slip.keying_status === "keyed";
    const from = slip.from_locationcode || "\u2014";
    const to = slip.to_locationcode || "\u2014";
    return '<article class="prop-card"><h4>' + escapePropMarkup(slip.slip_number) + "</h4><p>" + escapePropMarkup(slip.itemcode) + " \xB7 " + escapePropMarkup(slip.planting_type) + " \xB7 " + escapePropMarkup(slip.qty) + " \xB7 " + escapePropMarkup(from) + " \u2192 " + escapePropMarkup(to) + "</p><p>PS Line ID " + escapePropMarkup(slip.ps_line_id || "\u2014") + "</p><p>" + escapePropMarkup(slip.created_at?.slice(0, 10)) + " \xB7 " + (keyed ? "Keyed" : "Pending keying") + '</p><div class="prop-actions">' + control("Download PDF", "pdf", slip.slip_id) + (writable ? control(keyed ? "Mark Pending" : "Mark Keyed", "keying_status", slip.slip_id) : "") + "</div></article>";
  }
  function renderPropTrace(payload) {
    const events = payload.events.map((event) => '<article class="prop-card"><h4>' + escapePropMarkup(event.itemcode) + " \xB7 " + escapePropMarkup(event.event_type.replaceAll("_", " ")) + "</h4><p>" + escapePropMarkup(event.mother_source_blocks?.join(", ") || "\u2014") + " \u2192 " + escapePropMarkup(event.from_prop_loc || "\u2014") + " \u2192 " + escapePropMarkup(event.to_field_locationcode || "\u2014") + "</p><p>PS Line ID " + escapePropMarkup(event.ps_line_id || "\u2014") + " \xB7 " + escapePropMarkup(event.created_at?.slice(0, 10)) + "</p><p>" + escapePropMarkup(event.notes) + "</p></article>");
    const lab = payload.health.lab.map((row) => "<li>" + escapePropMarkup(row.diagnosis || row.review_status) + " \xB7 " + escapePropMarkup(row.locationcode) + "</li>");
    const ai = payload.health.ai.map((row) => "<li>" + escapePropMarkup(row.corrected_diagnosis || row.diagnosis) + "</li>");
    return (events.join("") || "<p>No Prop lineage for this item.</p>") + (ai.length ? '<section class="prop-card"><h4>AI Review</h4><ul>' + ai.join("") + "</ul></section>" : "") + (lab.length ? '<section class="prop-card"><h4>Lab diagnoses</h4><ul>' + lab.join("") + "</ul></section>" : "");
  }

  // src/views/production-prop-events.js
  function submitPropForm(state, event, actions) {
    const form = event.target;
    if (!form.matches("[data-prop-command],[data-prop-query]")) return;
    event.preventDefault();
    const input2 = readPropFields(form);
    if (form.matches("[data-prop-query]")) {
      if (state.step === "lineage") state.item = input2.itemcode;
      else state.range = input2;
      void actions.loadPropStep(state);
      return;
    }
    const bay = state.bays.find((row) => row.prop_lot_id === form.dataset.propId);
    if (bay) Object.assign(input2, { prop_lot_id: bay.prop_lot_id, expected_updated_at: bay.updated_at });
    void actions.sendPropWrite(state, form.dataset.propCommand, input2, form);
  }
  function mountPropEventHandlers(state, actions) {
    state.root.onsubmit = (event) => submitPropForm(state, event, actions);
    state.root.onclick = (event) => handleProductionPropClick(state, event, actions);
    state.root.oninput = (event) => {
      if (event.target.matches("[data-prop-filter]")) {
        state.filter = event.target.value;
        actions.paintPropRows(state);
      }
      const form = event.target.closest('[data-prop-command="prehaul_pull"]');
      if (form) actions.updatePropCalculation(state, form);
    };
    state.root.onchange = (event) => {
      if (event.target.matches("[data-prop-slip-status]")) {
        state.slipStatus = event.target.value;
        actions.paintPropRows(state);
      }
      if (event.target.matches("[data-prop-slip-farm]")) {
        state.slipFarm = event.target.value;
        state.slips = [];
        actions.paintPropRows(state);
        void actions.loadPropStep(state);
      }
    };
  }
  function handleProductionPropClick(state, event, actions) {
    const control2 = event.target.closest("[data-prop-step],[data-prop-action]");
    if (!control2 || !actions.isCurrent(state)) return;
    if (control2.dataset.propStep) {
      actions.showPropStep(state, control2.dataset.propStep);
      return;
    }
    const { propAction: action, propId: id, propQualifier: qualifier } = control2.dataset;
    if (action === "cancel") {
      state.root.querySelector("[data-prop-editor]").replaceChildren();
      return;
    }
    if (action === "lineage") {
      state.item = id;
      state.previousStep = state.step;
      actions.showPropStep(state, "lineage");
      return;
    }
    if (action === "packet") {
      actions.savePropPdf(state, actions.matchingSlips(state));
      return;
    }
    if (action === "pdf") {
      actions.savePropPdf(state, state.slips.filter((slip) => slip.slip_id === id));
      return;
    }
    if (action === "keying_status") {
      const slip = state.slips.find((row) => row.slip_id === id);
      if (!slip) return;
      const keying_status = slip.keying_status === "keyed" ? "pending_keying" : "keyed";
      void actions.sendPropWrite(state, action, { slip_id: id, keying_status });
      return;
    }
    if (action === "allocate_sub" || action === "release_sub") {
      void actions.changePropReservation(state, action, id, qualifier);
      return;
    }
    if (state.writable && actions.isEditorAction(action)) actions.openPropEditor(state, action, id);
  }

  // src/views/production-prop-workspace.js
  var mounts2 = /* @__PURE__ */ new WeakMap();
  var stepLabels = {
    inventory: "Prop Bay Inventory & 5C Lookup",
    shortages: "Shortage Radar & Sub Finder",
    pulls: "Root-% Pulls & 21-Day Return Watch",
    lineage: "Mother-Block Lineage",
    keying_slips: "Keyer Slips & PDFs"
  };
  var commandLabels2 = {
    upsert_bay: "Save Bay Group",
    root_sample: "Save Rooted %",
    prehaul_pull: "Record tray pull",
    field_tray_return: "Check in field return",
    reserve_line: "Reserve for planting"
  };
  var readForStep = { inventory: "inventory", pulls: "inventory", shortages: "shortages", keying_slips: "keying_slips" };
  var itemLookup = '<input type="search" data-prop-filter aria-label="Filter Prop bays" placeholder="Item, GH \xB7 Bay, 5C, mother block, PS line">';
  function dayISO(addDays = 0) {
    const now = /* @__PURE__ */ new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + addDays)).toISOString().slice(0, 10);
  }
  function isCurrent(state) {
    return state.context.active() && state.root.isConnected && mounts2.get(state.root) === state;
  }
  function dateFields(state) {
    return '<form data-prop-query><label>From<input type="date" name="from" required value="' + escapePropMarkup(state.range.from) + '"></label><label>Through<input type="date" name="through" required value="' + escapePropMarkup(state.range.through) + '"></label><button type="submit">Apply dates</button></form>';
  }
  function panelControls(state) {
    if (state.step === "inventory") return itemLookup + (state.writable ? '<button type="button" data-prop-action="upsert_bay">+ Add Bay Group</button>' : "");
    if (state.step === "pulls") return itemLookup;
    if (state.step === "lineage") return '<form data-prop-query><label>Itemcode<input name="itemcode" required value="' + escapePropMarkup(state.item) + '"></label><button type="submit">Trace item</button></form>';
    if (state.step === "shortages") return dateFields(state);
    if (state.step !== "keying_slips") return "";
    const farms = state.farms.map((farm) => "<option" + (farm === state.slipFarm ? " selected" : "") + ">" + escapePropMarkup(farm) + "</option>").join("");
    return dateFields(state) + "<label>Farm<select data-prop-slip-farm>" + farms + '</select></label><label>Status<select data-prop-slip-status><option value="">All statuses</option><option value="pending_keying">Pending Keying</option><option value="keyed">Keyed</option></select></label><button type="button" data-prop-action="packet">Download PDF packet</button>';
  }
  function propStatus(state, text4) {
    state.root.querySelector("[data-prop-status]").textContent = text4;
  }
  function renderMatchingPropBays(state) {
    return state.bays.filter((row) => matchesPropBay(row, state.filter)).map((row) => renderPropBay(row, state.writable, state.step)).join("") || "<p>No matching Prop bays.</p>";
  }
  function visiblePropRows(state) {
    if (state.step === "lineage") return state.trace ? renderPropTrace(state.trace) : "";
    if (state.step === "inventory" || state.step === "pulls") return renderMatchingPropBays(state);
    const rows = state.step === "shortages" ? state.shortages : matchingSlips(state);
    const draw = state.step === "shortages" ? renderPropShortage : renderPropSlip;
    return rows.map((row) => draw(row, state.writable)).join("") || (state.step === "shortages" ? "<p>No LD or BR shortages in this date range.</p>" : "<p>No matching Keyer Slips.</p>");
  }
  function paintPropRows(state) {
    state.root.querySelector("[data-prop-rows]").innerHTML = visiblePropRows(state);
  }
  function showPropStep(state, step) {
    state.step = step;
    state.filter = "";
    state.trace = null;
    const home = state.root.querySelector("[data-prop-steps]");
    home.hidden = Boolean(step);
    state.root.querySelector("[data-prop-heading]").textContent = step ? stepLabels[step] : "";
    state.root.querySelector("[data-prop-controls]").innerHTML = panelControls(state);
    state.root.querySelector("[data-prop-rows]").replaceChildren();
    state.root.querySelector("[data-prop-editor]").replaceChildren();
    propStatus(state, "");
    if (step) void loadPropStep(state);
  }
  function matchingSlips(state) {
    return state.slips.filter((row) => !state.slipStatus || row.keying_status === state.slipStatus);
  }
  async function loadPropStep(state) {
    const step = state.step, slot = ++state.generation;
    const action = readForStep[step] || step === "lineage" && state.item && "lineage";
    if (!action) return;
    const context = step === "keying_slips" ? { ...state.context, farm: state.slipFarm } : state.context;
    propStatus(state, "Loading\u2026");
    try {
      const data2 = await sendProductionProp(context, action, { ...state.range, itemcode: state.item });
      if (!isCurrent(state) || slot !== state.generation || step !== state.step) return;
      const resultKey = { inventory: "bays", shortages: "shortages", keying_slips: "slips", lineage: "trace" }[action];
      state[resultKey] = data2;
      paintPropRows(state);
      propStatus(state, "");
    } catch (error) {
      if (isCurrent(state) && slot === state.generation) propStatus(state, error.message);
    }
  }
  function openPropEditor(state, action, id) {
    const current2 = state.bays.find((row) => row.prop_lot_id === id);
    if (id && !current2) return;
    const bay = current2 ?? { prop_stage: "mother_cuttings" };
    const editor = state.root.querySelector("[data-prop-editor]");
    editor.innerHTML = '<form data-prop-command="' + action + '" data-prop-id="' + escapePropMarkup(id) + '" class="prop-card"><h4>' + escapePropMarkup(current2?.prop_location_display || "New Prop bay") + "</h4>" + propFormFields(bay, action, dayISO()) + '<div class="prop-actions"><button type="submit">' + escapePropMarkup(commandLabels2[action]) + '</button><button type="button" data-prop-action="cancel">Cancel</button></div></form>';
    editor.querySelector("input,select")?.focus();
  }
  function updatePropCalculation(state, form) {
    const fields4 = readPropFields(form);
    const bay = state.bays.find((row) => row.prop_lot_id === form.dataset.propId);
    const trays = calculatePropTrays(fields4.qty, bay?.cells_per_tray, bay?.sampled_rooted_pct);
    const early = propDaysBetween(dayISO(), fields4.target_date) > 14;
    form.querySelector("[data-prop-calculation]").textContent = trays === null ? "Enter a target for a sampled bay." : trays + " trays to pull at " + bay.sampled_rooted_pct + "% rooted.";
    form.querySelector("[data-prop-early]").hidden = !early;
    form.elements.confirm_early.required = early;
  }
  function savePropPdf(state, slips) {
    if (!slips.length) {
      propStatus(state, "Select Keyer Slips to download.");
      return;
    }
    const url = URL.createObjectURL(new Blob([buildKeyerSlipPdf(slips)], { type: "application/pdf" }));
    const link = state.root.ownerDocument.createElement("a");
    link.href = url;
    link.download = (slips.length === 1 ? slips[0].slip_number : "Keyer-Slips-" + state.slipFarm) + ".pdf";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  async function sendPropWrite(state, action, input2, form) {
    if (!state.writable || state.pending) return;
    const context = action === "keying_status" ? { ...state.context, farm: state.slipFarm } : state.context;
    const payload = JSON.stringify(input2);
    const command2 = state.retry?.payload === payload && state.retry.action === action ? state.retry.id : crypto.randomUUID();
    state.retry = { id: command2, payload, action };
    state.pending = true;
    if (form) form.querySelector("button[type=submit]").disabled = true;
    try {
      const result = await sendProductionProp(context, action, { ...input2, command_id: command2 });
      if (!isCurrent(state)) return;
      state.retry = null;
      form?.remove();
      await loadPropStep(state);
      if (isCurrent(state)) propStatus(state, result.trays_to_pull ? result.trays_to_pull + " tray pull confirmed." : "Saved.");
    } catch (error) {
      if (isCurrent(state)) propStatus(state, error.message);
    } finally {
      state.pending = false;
      if (form?.isConnected) form.querySelector("button[type=submit]").disabled = false;
    }
  }
  async function changePropReservation(state, action, id, qualifier) {
    if (!state.writable || state.pending) return;
    const line = state.shortages.find((row) => row.schedule_row_id === qualifier);
    const candidate = line?.candidates.find((row) => row.prop_lot_id === id);
    if (action === "allocate_sub" && !candidate) return;
    try {
      const bays = action === "allocate_sub" ? await sendProductionProp(state.context, "inventory") : state.bays;
      if (!isCurrent(state)) return;
      const bay = bays.find((row) => row.prop_lot_id === id);
      if (!bay) {
        propStatus(state, "The selected Prop bay changed.");
        return;
      }
      await sendPropWrite(state, action, {
        prop_lot_id: id,
        expected_updated_at: bay.updated_at,
        ps_line_id: line?.ps_line_id ?? bay.reserved_ps_line_id,
        schedule_row_id: qualifier || null,
        qty: candidate ? Math.min(line.shortage_qty, candidate.surplus) : null
      });
    } catch (error) {
      if (isCurrent(state)) propStatus(state, error.message);
    }
  }
  async function mountProductionProp(host, context) {
    const root = host.ownerDocument.createElement("section");
    root.className = "production-prop";
    root.setAttribute("aria-label", "Prop");
    root.innerHTML = '<nav data-prop-steps aria-label="Prop work types">' + Object.entries(stepLabels).map(([step, label]) => '<button type="button" data-prop-step="' + step + '">' + escapePropMarkup(label) + "</button>").join("") + '</nav><h3 data-prop-heading></h3><div data-prop-controls></div><p data-prop-status role="status"></p><div data-prop-editor></div><div data-prop-rows></div>';
    host.append(root);
    const state = {
      root,
      context,
      step: "",
      item: "",
      filter: "",
      generation: 0,
      slipFarm: context.farm,
      slipStatus: "",
      bays: [],
      shortages: [],
      slips: [],
      range: { from: dayISO(-14), through: dayISO(60) }
    };
    mounts2.set(root, state);
    root.querySelector("[data-prop-steps]").hidden = true;
    try {
      const permission = await sendProductionProp(context, "permissions");
      if (!isCurrent(state)) return;
      if (permission.warehouse_id !== context.farm || permission.level === "HIDDEN") {
        propStatus(state, "Prop access is unavailable for this farm.");
        return;
      }
      state.writable = permission.level === "FULL_EDIT";
      state.farms = permission.farms;
      root.querySelector("[data-prop-steps]").hidden = false;
      mountPropEventHandlers(state, {
        isCurrent,
        loadPropStep,
        sendPropWrite,
        paintPropRows,
        updatePropCalculation,
        showPropStep,
        savePropPdf,
        matchingSlips,
        changePropReservation,
        openPropEditor,
        isEditorAction: (action) => Object.hasOwn(commandLabels2, action)
      });
    } catch (error) {
      if (isCurrent(state)) propStatus(state, error.message);
    }
  }
  function backProductionProp(owner) {
    const state = mounts2.get(owner?.querySelector(".production-prop"));
    if (!state?.step) return false;
    const editor = state.root.querySelector("[data-prop-editor]");
    if (editor.firstChild) {
      editor.replaceChildren();
      return true;
    }
    const previous = state.step === "lineage" ? state.previousStep : "";
    state.previousStep = "";
    showPropStep(state, previous || "");
    return true;
  }

  // src/ui/staging-production-home.js
  var propOpenedFromProduction = false;
  function openProductionPropFromHub() {
    if (!canUseBloomscapesWorkStudio() || !canAccessView("production")) return false;
    propOpenedFromProduction = true;
    openBloomscapesFieldWorkStudio("prop");
    return true;
  }
  function mountStudioProp(menu, panel, context) {
    const back = document.createElement("button");
    back.hidden = true;
    back.dataset.moduleBack = "";
    back.onclick = () => {
      panel.replaceChildren();
      delete panel.dataset.studioPhase;
      menu.hidden = false;
      if (propOpenedFromProduction) {
        propOpenedFromProduction = false;
        fastBackToView("grower-inspections");
      } else syncGlobalHeaderChrome({ reason: "prop-close", force: true });
    };
    panel.replaceChildren(back);
    syncGlobalHeaderChrome({ reason: "prop-open", force: true });
    return mountProductionProp(panel, context);
  }
  var icons = {
    grower: "M12 22v-9m0 3C5 16 3 11 3 5c6 0 10 3 9 11Zm0-3c0-6 3-9 9-10 1 6-2 10-9 10Z",
    pest: "M8 7V5l4-3 4 3v2M7 9 3 6m14 3 4-3M6 13H2m16 0h4M7 17l-4 3m14-3 4 3M12 7v14m0 0c-4 0-6-3-6-7s2-7 6-7 6 3 6 7-2 7-6 7Z",
    review: "M10 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8Zm6-2 5 5M7 10l2 2 4-4",
    scout: "M9 5H5v16h14V5h-4M9 3h6v4H9V3Zm-1 9h8m-8 4h6",
    prop: "M4 18h16M5 18v3h14v-3M12 18v-7M12 13C7 13 5 9 5 5c4 0 7 3 7 8Zm0-2c0-4 3-7 7-7 0 4-2 7-7 7Z"
  };
  function tile(key2, title, open2) {
    const control2 = button(null, open2);
    control2.className = "home-module-tile";
    control2.dataset.productionTile = key2;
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
    control2.append(icon, el("span", title));
    return control2;
  }
  function refreshChrome2() {
    if (typeof setMainAreaScrollTop === "function") setMainAreaScrollTop(0);
    if (typeof syncGlobalHeaderChrome === "function") syncGlobalHeaderChrome({ reason: "production-hub", force: true });
  }
  function mountPanel(frame, grid, key2, label, mount, control2) {
    const panel = el("section", null, { "data-production-panel": key2, "aria-label": label });
    const back = button(null, () => {
      panel.hidden = true;
      grid.hidden = false;
      refreshChrome2();
      control2.focus({ preventScroll: true });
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
    const control2 = tile(key2, label, () => {
      if (key2 === "prop" && openProductionPropFromHub()) return;
      panel ??= mountPanel(frame, grid, key2, label, mount, control2);
      grid.hidden = true;
      panel.hidden = false;
      panel.dispatchEvent(new Event("production-panel-enter"));
      refreshChrome2();
    });
    grid.append(control2);
  }
  function mountProductionTileHub(frame, title, choices) {
    const grid = el("div", null, { "data-production-hub": "", "aria-label": title, role: "group" });
    frame.append(grid);
    for (const choice of choices) appendHubTile(frame, grid, choice);
    return grid;
  }
  var productionUsers = /* @__PURE__ */ new Set(["dylan_collyge", "matt_stubblefield", "matt_stubblefiled", "jason_brown", "libby_armstrong"]);
  var permissions2;
  function scope(context) {
    return context?.active() && productionUsers.has(context.username) ? context.owner + "/" + context.farm : "";
  }
  async function readProductionPermissions(context) {
    const { grower, pest } = await readStagingProductionPermissions(context);
    return { grower, pest, visible: grower?.view_grower_tab === "Y" || pest.pest !== "HIDDEN" || pest.scout !== "HIDDEN" };
  }
  function checkStagingProductionAccess(context, refresh3) {
    const key2 = scope(context);
    if (!key2) {
      permissions2 = null;
      return;
    }
    if (permissions2?.key === key2 && (permissions2.value || permissions2.pending || permissions2.retryAfter > Date.now())) return;
    const state = permissions2 = { key: key2, pending: true, value: null, retryAfter: 0 };
    void readProductionPermissions(context).then((value) => {
      if (permissions2 !== state || scope(context) !== key2) return;
      state.value = value;
      refresh3();
    }).catch(() => {
      if (permissions2 === state && scope(context) === key2) state.retryAfter = Date.now() + 3e4;
    }).finally(() => {
      state.pending = false;
    });
  }
  function stagingProductionAllowed(context) {
    return Boolean(permissions2?.key === scope(context) && permissions2?.value?.visible);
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
    const { grower, pest } = permissions2.value;
    const frame = el("section", null, { class: "grower-workspace-drill", "aria-label": "Production" });
    const scoped = { ...context, active: () => context.active() && frame.isConnected };
    const choices = [];
    choices.push(["prop", "Prop", (panel) => void mountProductionProp(panel, scoped)]);
    if (grower?.view_grower_tab === "Y") choices.push(["grower", "Grower", (panel) => mountGrowerWorkspace(panel, scoped, grower)]);
    if (pest.pest !== "HIDDEN" || pest.scout !== "HIDDEN") choices.push(["pest", "Pest Control", (panel) => mountProductionPest(panel, scoped)]);
    root.append(frame);
    mountProductionTileHub(frame, "Production modules", choices);
    root.dataset.productionScope = key2;
    return true;
  }

  // src/ui/staging-operations.js
  var officeMounts = /* @__PURE__ */ new WeakMap();
  function add3(parent, name, text4) {
    const node = parent.ownerDocument.createElement(name);
    node.textContent = text4;
    parent.append(node);
    return node;
  }
  function showInquiry(item, row, inquiry) {
    add3(item, "p", [inquiry.sourceLocation, "Inquiry", row.queue_farm + " Data Entry"].filter(Boolean).join(" \xB7 "));
    const actions = Array.isArray(inquiry.requestActions) ? inquiry.requestActions.join(", ") : "";
    add3(item, "p", actions || "Item inquiry");
    if (inquiry.explanation) add3(item, "p", inquiry.explanation);
  }
  function showSplit(list2, row) {
    const split = row.split_receipt;
    const fields4 = split.destinationFields || {};
    const item = add3(list2, "li", "");
    deferCardLayout(item);
    add3(item, "strong", [row.source_farm, split.itemcode, split.sourceLot].filter(Boolean).join(" \xB7 "));
    if (split.kind === "inquiry") {
      showInquiry(item, row, split);
      return;
    }
    add3(item, "p", [
      split.sourceLocation,
      split.destinationLocation,
      split.destinationSeason,
      split.quantity + " moved",
      split.status
    ].filter(Boolean).join(" \xB7 "));
    if (row.source_farm !== row.queue_farm) add3(item, "p", row.queue_farm + " Data Entry");
    if (fields4.holdstopcode) add3(item, "p", fields4.holdstopcode + " \xB7 " + fields4.holdstopreason);
    if (fields4.locationnote) add3(item, "p", fields4.locationnote);
  }
  function createOfficeHistory(host, port) {
    const details = add3(host, "details", "");
    details.className = "staging-plant-health";
    add3(details, "summary", "Reclass history");
    const status = add3(details, "p", "");
    status.setAttribute("role", "status");
    const list2 = add3(details, "ul", "");
    const end = add3(details, "div", "");
    const retry = add3(details, "button", "Retry Reclass history");
    retry.type = "button";
    retry.hidden = true;
    let cursor, pending = false, remaining = true;
    const current2 = () => details.isConnected && port.active();
    const observe = () => observeContinuousListEnd(end, current2() && details.open && remaining && retry.hidden ? load2 : null);
    async function load2() {
      if (pending || !remaining || !current2() || !details.open) return;
      pending = true;
      retry.hidden = true;
      status.textContent = "Loading Reclass history\u2026";
      try {
        const rows = await readStagingReclassHistory(port, cursor);
        if (!current2()) return;
        hydrateFullList(list2, rows, showSplit, { append: true, current: current2 });
        const last = rows.at(-1);
        remaining = new Set(rows.map((row) => row.command_id)).size === 40 && last.command_id !== cursor?.before_command;
        cursor = last && { before: last.created_at, before_command: last.command_id };
        status.textContent = list2.children.length ? "" : "No Reclass history in this queue.";
      } catch (error) {
        if (!current2()) return;
        status.textContent = error.message;
        retry.hidden = false;
      } finally {
        pending = false;
        observe();
      }
    }
    retry.onclick = load2;
    details.ontoggle = observe;
    return details;
  }
  function mountOfficeHistory(host, port) {
    const current2 = officeMounts.get(host);
    if (!port || current2?.owner !== port.owner) {
      current2?.details.remove();
      officeMounts.delete(host);
    }
    if (!port || !["10-PH", "60-HL"].includes(port.farm) || officeMounts.has(host)) return;
    officeMounts.set(host, { owner: port.owner, details: createOfficeHistory(host, port) });
  }
  function mountPlantHealth(host, port) {
    void mountStagingPlantHealth(host, port).catch((error) => {
      if (!port.active() || !host.isConnected) return;
      const status = add3(host, "p", error.message);
      status.setAttribute("role", "status");
    });
  }
  function hydrateCardList(host, rows, render2, current2) {
    const draw = (fragment, row) => {
      const card = render2(row);
      deferCardLayout(card);
      fragment.append(card);
    };
    hydrateFullList(host, rows, draw, { current: current2 });
  }
  globalThis.GncStagingOperations = Object.freeze({
    hydrateCardList,
    mountOfficeHistory,
    mountPlantHealth,
    growerBadgeMarkup,
    canViewManagerSchedule,
    mountManagerSchedule,
    mountManagerSchedulePermissions,
    unmountManagerSchedule: unmountManagersProdScheduleShell,
    checkStagingProductionAccess,
    mountStagingProduction,
    stagingProductionAllowed,
    backProductionProp,
    mountStudioProp
  });
})();
