/* ==========================================================================
   Bansko Local Guide — Admin CMS
   Auth gate • CRUD for places / essentials / categories • photo compression
   • drafts • backup/import • Publish Live via js/github-sync.js
   ========================================================================== */
(() => {
  "use strict";

  /* NOTE: this client-side gate only hides the UI. Real write protection comes
     from the GitHub token, which lives only in the admin's own browser. */
  const CREDENTIALS = { username: "admin", password: "change" };
  const SESSION_KEY = "blg:admin-session";
  const DRAFT_KEY = "blg:admin-draft";
  const DATA_PATH = "data/places.json";
  const UPLOAD_DIR = "assets/uploads/";

  const { blobToBase64, loadSettings, saveSettings, forgetToken } = window.GitHubSyncUtils;

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const state = {
    data: null,
    settings: loadSettings(),
    sync: null,
    connection: "local", // local | checking | connected | error
    changes: 0,
    publishedSnapshot: "",
    pendingUploads: new Map(), // path -> { base64, mime }
    pendingDeletes: new Set(), // repo paths to delete on publish
    query: "",
    catFilter: "all",
    editing: null,
    publishing: false,
    skipUnloadWarning: false,
    bound: false,
  };

  /* ======================================================================
     Utilities
     ====================================================================== */
  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const CYR = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya" };
  function slugify(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[а-я]/g, (c) => CYR[c] || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
  }
  function uniqueId(base, taken) {
    const root = base || "item";
    let id = root, n = 2;
    while (taken.has(id)) id = `${root}-${n++}`;
    return id;
  }
  function normalize(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  function isHttpUrl(u) {
    try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:"; } catch { return false; }
  }
  function mix(hex, amount) {
    const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex || "");
    if (!m) return "#F3E8DA";
    const c = m.slice(1).map((h) => Math.round(parseInt(h, 16) + (255 - parseInt(h, 16)) * amount));
    return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  function toast(msg, type = "", ms = 2600) {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    $("#toast-stack").appendChild(el);
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 240); }, ms);
  }
  const isLocalUpload = (p) => typeof p === "string" && p.startsWith(UPLOAD_DIR);

  /* ======================================================================
     Auth gate
     ====================================================================== */
  function isLoggedIn() {
    try { return sessionStorage.getItem(SESSION_KEY) === "1"; } catch { return false; }
  }

  function showLogin() {
    $("#admin-app").hidden = true;
    $("#login-view").hidden = false;
    setTimeout(() => $("#login-user").focus(), 50);
  }

  function bindLogin() {
    $("#login-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const u = $("#login-user").value.trim();
      const p = $("#login-pass").value;
      if (u === CREDENTIALS.username && p === CREDENTIALS.password) {
        try { sessionStorage.setItem(SESSION_KEY, "1"); } catch { /* ignore */ }
        $("#login-error").hidden = true;
        showApp();
      } else {
        $("#login-error").hidden = false;
        const card = $("#login-form");
        card.classList.remove("shake"); void card.offsetWidth; card.classList.add("shake");
        $("#login-pass").select();
      }
    });
  }

  async function showApp() {
    $("#login-view").hidden = true;
    $("#admin-app").hidden = false;
    if (!state.bound) { bindApp(); state.bound = true; }
    initSync();
    await loadData();
  }

  /* ======================================================================
     GitHub connection
     ====================================================================== */
  function initSync() {
    state.sync = new window.GitHubSync(state.settings);
    verifyConnection();
  }

  async function verifyConnection() {
    if (!state.sync.configured) { setConnection("local"); return false; }
    setConnection("checking");
    try {
      const info = await state.sync.verify();
      setConnection("connected", info);
      return info;
    } catch (err) {
      setConnection("error", err);
      return false;
    }
  }

  function setConnection(kind, info) {
    state.connection = kind;
    const chip = $("#status-chip");
    const text = $("#status-text");
    chip.classList.remove("is-connected", "is-error");
    if (kind === "connected") {
      chip.classList.add("is-connected");
      text.textContent = "Connected to GitHub";
      chip.title = `${state.sync.owner}/${state.sync.repo} @ ${state.sync.branch}`;
    } else if (kind === "checking") {
      text.textContent = "Checking GitHub…";
    } else if (kind === "error") {
      chip.classList.add("is-error");
      text.textContent = "GitHub error";
      chip.title = info && info.message ? info.message : "Connection failed";
    } else {
      text.textContent = "Local Preview Mode";
      chip.title = "Not connected — click to add a GitHub token";
    }
    renderPublishBar();
  }

  /* ======================================================================
     Data loading / normalising / drafts
     ====================================================================== */
  function normalizeData(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    const categories = Array.isArray(data.categories) ? data.categories : [];
    const places = Array.isArray(data.places) ? data.places : [];
    const catIds = new Set();
    const cleanCats = categories.map((c) => {
      const id = uniqueId(slugify(c.id || c.name) || "category", catIds);
      catIds.add(id);
      return { id, name: c.name || id, icon: c.icon || "📍", color: c.color || "#D97757", note: c.note || "" };
    });
    const ids = new Set();
    const cleanPlaces = places.map((p) => {
      const id = uniqueId(slugify(p.id || p.name) || "place", ids);
      ids.add(id);
      return {
        id,
        name: p.name || "Untitled",
        category: p.category || (cleanCats[0] && cleanCats[0].id) || "",
        area: p.area || "",
        description: p.description || "",
        mapsUrl: p.mapsUrl || "",
        phone: p.phone || "",
        website: p.website || "",
        image: p.image || "",
        essential: !!p.essential,
        essentialLabel: p.essentialLabel || "",
        essentialTitle: p.essentialTitle || "",
        essentialOrder: Number(p.essentialOrder) || 0,
      };
    });
    return {
      version: data.version || 1,
      updatedAt: data.updatedAt || new Date().toISOString(),
      site: { title: (data.site && data.site.title) || "Bansko Local Guide", subtitle: (data.site && data.site.subtitle) || "Pirin Mountains • Curated Places & Essentials" },
      categories: cleanCats,
      places: cleanPlaces,
    };
  }

  async function loadData() {
    $("#places-list").innerHTML = `<li class="empty-state">Loading content…</li>`;
    let data = null;
    if (state.sync.configured) {
      try {
        data = await state.sync.getJson(DATA_PATH);
      } catch (err) {
        console.warn("GitHub read failed, falling back to site copy:", err);
        toast("Couldn't read from GitHub — showing the site copy.", "error");
      }
    }
    if (!data) {
      try {
        const res = await fetch(`../${DATA_PATH}?t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
      } catch (err) {
        console.error(err);
        $("#places-list").innerHTML = `<li class="empty-state">Couldn't load <code>${DATA_PATH}</code>. Import a backup from the Backup tab to start.</li>`;
        data = { categories: [], places: [] };
      }
    }
    state.data = normalizeData(data);
    state.publishedSnapshot = dataSnapshot(state.data);
    state.changes = 0;
    state.pendingUploads.clear();
    state.pendingDeletes.clear();
    checkDraft();
    renderAll();
  }

  function dataSnapshot(d) {
    return JSON.stringify({ site: d.site, categories: d.categories, places: d.places });
  }

  function saveDraft() {
    const payload = {
      savedAt: new Date().toISOString(),
      changes: state.changes,
      data: state.data,
      uploads: [...state.pendingUploads],
      deletes: [...state.pendingDeletes],
    };
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...payload, uploads: [], imagesDropped: true }));
      } catch { /* storage full — beforeunload warning still protects the session */ }
    }
  }
  function clearDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
    $("#draft-banner").hidden = true;
  }
  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; }
  }
  function checkDraft() {
    const draft = readDraft();
    if (!draft || !draft.data || !draft.changes) { $("#draft-banner").hidden = true; return; }
    if (JSON.stringify(normalizeData(draft.data).places) === JSON.stringify(state.data.places) &&
        JSON.stringify(normalizeData(draft.data).categories) === JSON.stringify(state.data.categories)) {
      clearDraft();
      return;
    }
    $("#draft-time").textContent = new Date(draft.savedAt).toLocaleString();
    $("#draft-banner").hidden = false;
  }
  function restoreDraft() {
    const draft = readDraft();
    if (!draft) return;
    state.data = normalizeData(draft.data);
    state.pendingUploads = new Map(draft.uploads || []);
    state.pendingDeletes = new Set(draft.deletes || []);
    state.changes = Math.max(1, draft.changes || 1);
    $("#draft-banner").hidden = true;
    renderAll();
    toast(draft.imagesDropped ? "Draft restored (unpublished photos were too large to keep — re-upload them)." : "Draft restored.", draft.imagesDropped ? "error" : "success", 4000);
  }

  function markChanged() {
    const matchesPublished =
      state.publishedSnapshot &&
      dataSnapshot(state.data) === state.publishedSnapshot &&
      state.pendingUploads.size === 0 &&
      state.pendingDeletes.size === 0;
    if (matchesPublished) {
      state.changes = 0;
      clearDraft();
    } else {
      state.changes++;
      saveDraft();
    }
    renderPublishBar();
  }

  /* ======================================================================
     Rendering
     ====================================================================== */
  function catOf(id) {
    return state.data.categories.find((c) => c.id === id) || { id, name: "Uncategorised", icon: "📍", color: "#D97757", note: "" };
  }
  function placeholderHtml(cat) {
    return `<div class="placeholder" style="--ph-a:${esc(cat.color || "#D97757")};--ph-b:${mix(cat.color, 0.72)}"><span class="placeholder-icon" aria-hidden="true">${esc(cat.icon || "📍")}</span></div>`;
  }
  function imgSrc(path) {
    if (!path) return "";
    const up = state.pendingUploads.get(path);
    if (up) return `data:${up.mime};base64,${up.base64}`;
    if (/^(https?:|data:|blob:)/i.test(path)) return path;
    return `../${path.replace(/^\/+/, "")}`;
  }
  function imgTag(path, cat, alt = "") {
    return `<img src="${esc(imgSrc(path))}" alt="${esc(alt)}" loading="lazy" decoding="async" data-path="${esc(path)}" data-cat="${esc(cat.id)}">`;
  }
  function sortedEssentials() {
    return state.data.places.filter((p) => p.essential).sort((a, b) => (a.essentialOrder || 999) - (b.essentialOrder || 999));
  }
  function normalizeEssentialOrder() {
    sortedEssentials().forEach((p, i) => { p.essentialOrder = i + 1; });
    state.data.places.filter((p) => !p.essential).forEach((p) => { p.essentialOrder = 0; });
  }

  function renderAll() {
    renderCounts();
    renderCatFilter();
    renderPlaces();
    renderEssentials();
    renderCategories();
    renderSiteTexts();
    renderPublishBar();
  }

  function renderCounts() {
    $("#tab-count-places").textContent = state.data.places.length;
    $("#tab-count-essentials").textContent = state.data.places.filter((p) => p.essential).length;
    $("#tab-count-categories").textContent = state.data.categories.length;
  }

  function renderCatFilter() {
    const sel = $("#admin-cat-filter");
    const counts = {};
    state.data.places.forEach((p) => { counts[p.category] = (counts[p.category] || 0) + 1; });
    if (state.catFilter !== "all" && !state.data.categories.some((c) => c.id === state.catFilter)) state.catFilter = "all";
    sel.innerHTML = `<option value="all">All categories (${state.data.places.length})</option>` +
      state.data.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)} (${counts[c.id] || 0})</option>`).join("");
    sel.value = state.catFilter;
  }

  function renderPlaces() {
    const q = normalize(state.query.trim());
    const list = state.data.places.filter((p) => {
      if (state.catFilter !== "all" && p.category !== state.catFilter) return false;
      if (!q) return true;
      const hay = normalize([p.name, p.area, p.description, catOf(p.category).name, p.phone].join(" "));
      return q.split(/\s+/).every((t) => hay.includes(t));
    });
    $("#places-meta").textContent = `${list.length} of ${state.data.places.length} places${state.query ? ` matching “${state.query}”` : ""}`;

    if (!list.length) {
      $("#places-list").innerHTML = `<li class="empty-state">No places found. <button type="button" class="link-btn" data-add-place>Add a new place</button></li>`;
      return;
    }
    $("#places-list").innerHTML = list.map((p) => {
      const cat = catOf(p.category);
      const badges = [];
      if (p.essential) badges.push(`<span class="badge ess">★ Essential #${p.essentialOrder}</span>`);
      if (state.pendingUploads.has(p.image)) badges.push(`<span class="badge new">● New photo</span>`);
      if (!p.image) badges.push(`<span class="badge warn">No photo</span>`);
      if (!p.mapsUrl && !p.phone) badges.push(`<span class="badge warn">No link</span>`);
      if (p.phone) badges.push(`<span class="badge">📞 ${esc(p.phone)}</span>`);
      return `<li class="item is-clickable" data-edit="${esc(p.id)}" tabindex="0">
        <div class="thumb">${p.image ? imgTag(p.image, cat, p.name) : placeholderHtml(cat)}</div>
        <div class="item-main">
          <p class="item-title">${esc(p.name)}</p>
          <p class="item-sub">${esc(cat.icon)} ${esc(cat.name)}${p.area ? ` · ${esc(p.area)}` : ""}</p>
          ${badges.length ? `<div class="badges">${badges.join("")}</div>` : ""}
        </div>
        <div class="item-actions">
          <button type="button" class="icon-btn" data-edit="${esc(p.id)}" aria-label="Edit ${esc(p.name)}" title="Edit">✎</button>
          <button type="button" class="icon-btn danger" data-delete="${esc(p.id)}" aria-label="Delete ${esc(p.name)}" title="Delete">🗑</button>
        </div>
      </li>`;
    }).join("");
  }

  function renderEssentials() {
    const pinned = sortedEssentials();
    const list = $("#essentials-list");
    if (!pinned.length) {
      list.innerHTML = `<li class="empty-state">No places pinned yet. Pick one below, or toggle “Pin to Daily Essentials” when editing a place.</li>`;
    } else {
      list.innerHTML = pinned.map((p, i) => {
        const cat = catOf(p.category);
        const action = p.phone ? "📞 Call + Copy buttons" : p.mapsUrl ? "🗺️ Google Maps button" : "⚠️ no phone or map link";
        return `<li class="item ${i >= 4 ? "is-dim" : ""}" data-id="${esc(p.id)}">
          <span class="ess-index" title="${i >= 4 ? "Not shown — only the first 4 appear" : "Shown on homepage"}">${i + 1}</span>
          <div class="edit-grid">
            <input class="input" data-field="essentialLabel" value="${esc(p.essentialLabel)}" placeholder="Card label (e.g. Closest ATM)" aria-label="Card label">
            <input class="input" data-field="essentialTitle" value="${esc(p.essentialTitle)}" placeholder="${esc(p.name)}" aria-label="Card title">
            <p class="hint">${esc(cat.icon)} ${esc(p.name)} · ${action}${i >= 4 ? " · hidden (5th+)" : ""}</p>
          </div>
          <div class="stack-actions">
            <button type="button" class="icon-btn" data-move="-1" aria-label="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="icon-btn" data-move="1" aria-label="Move down" ${i === pinned.length - 1 ? "disabled" : ""}>↓</button>
            <button type="button" class="icon-btn danger" data-unpin aria-label="Unpin">✕</button>
          </div>
        </li>`;
      }).join("");
    }
    const sel = $("#pin-select");
    const groups = state.data.categories.map((c) => {
      const opts = state.data.places.filter((p) => p.category === c.id && !p.essential)
        .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
      return opts ? `<optgroup label="${esc(c.icon)} ${esc(c.name)}">${opts}</optgroup>` : "";
    }).join("");
    sel.innerHTML = `<option value="">Choose a place to pin…</option>${groups}`;
  }

  function renderCategories() {
    const counts = {};
    state.data.places.forEach((p) => { counts[p.category] = (counts[p.category] || 0) + 1; });
    const cats = state.data.categories;
    $("#categories-list").innerHTML = cats.length ? cats.map((c, i) => `
      <li class="item cat-row" data-id="${esc(c.id)}">
        <div class="edit-grid">
          <input class="input icon-input" data-field="icon" value="${esc(c.icon)}" maxlength="4" aria-label="Icon">
          <input class="input" data-field="name" value="${esc(c.name)}" aria-label="Category name" required>
          <input type="color" class="color-input" data-field="color" value="${esc(/^#[\da-f]{6}$/i.test(c.color) ? c.color : "#D97757")}" aria-label="Placeholder colour" title="Placeholder colour">
          <input class="input note-input" data-field="note" value="${esc(c.note)}" placeholder="Optional note (shown when this category is selected)" aria-label="Category note">
        </div>
        <div class="stack-actions">
          <span class="badge">${counts[c.id] || 0} places</span>
          <button type="button" class="icon-btn" data-move="-1" aria-label="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="icon-btn" data-move="1" aria-label="Move down" ${i === cats.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="icon-btn danger" data-delete-cat aria-label="Delete category">🗑</button>
        </div>
      </li>`).join("") : `<li class="empty-state">No categories yet — add one below.</li>`;
  }

  function renderSiteTexts() {
    $("#site-title-input").value = state.data.site.title;
    $("#site-subtitle-input").value = state.data.site.subtitle;
  }

  function renderPublishBar() {
    const bar = $("#publish-bar");
    if (!bar || !state.data) return;
    const btn = $("#publish-btn");
    const dirty = state.changes > 0;
    const connected = state.connection === "connected";
    bar.classList.toggle("is-dirty", dirty);
    bar.classList.toggle("is-clean", !dirty);
    bar.classList.toggle("is-busy", state.publishing);
    btn.classList.toggle("is-busy", state.publishing);
    btn.disabled = state.publishing || !dirty;

    if (state.publishing) return; // progress text handled in publish()
    const target = state.sync ? `${state.sync.owner}/${state.sync.repo} @ ${state.sync.branch}` : "";
    if (dirty) {
      const extras = [];
      if (state.pendingUploads.size) extras.push(`${state.pendingUploads.size} photo${state.pendingUploads.size > 1 ? "s" : ""} to upload`);
      if (state.pendingDeletes.size) extras.push(`${state.pendingDeletes.size} to remove`);
      $("#publish-title").textContent = `${state.changes} unpublished change${state.changes > 1 ? "s" : ""}`;
      $("#publish-sub").textContent = connected
        ? `${extras.length ? extras.join(" · ") + " · " : ""}→ ${target}`
        : "Local Preview Mode — connect GitHub to publish";
    } else {
      $("#publish-title").textContent = "All changes published";
      $("#publish-sub").textContent = connected ? `Live site in sync with ${target}` : "Local Preview Mode — edits stay in this browser";
    }
  }

  /* ======================================================================
     Place drawer
     ====================================================================== */
  function fillCategorySelect(selected) {
    $("#f-category").innerHTML = state.data.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</option>`).join("") +
      `<option value="__new__">＋ New category…</option>`;
    $("#f-category").value = selected && state.data.categories.some((c) => c.id === selected) ? selected : (state.data.categories[0] || {}).id || "";
  }

  function openDrawer(id = null) {
    if (!state.data.categories.length) {
      toast("Create a category first (Categories tab).", "error");
      switchTab("categories");
      return;
    }
    const existing = id ? state.data.places.find((p) => p.id === id) : null;
    const place = existing ? { ...existing } : {
      id: null, name: "", category: state.catFilter !== "all" ? state.catFilter : state.data.categories[0].id,
      area: "", description: "", mapsUrl: "", phone: "", website: "", image: "",
      essential: false, essentialLabel: "", essentialTitle: "", essentialOrder: 0,
    };
    state.editing = { id: existing ? existing.id : null, original: place, image: { mode: "keep", path: place.image } };

    $("#drawer-title").textContent = existing ? `Edit: ${existing.name}` : "Add a new place";
    $("#f-name").value = place.name;
    fillCategorySelect(place.category);
    $("#f-area").value = place.area;
    $("#f-description").value = place.description;
    $("#f-maps").value = place.mapsUrl;
    $("#f-phone").value = place.phone;
    $("#f-website").value = place.website;
    $("#f-essential").checked = place.essential;
    $("#f-ess-label").value = place.essentialLabel;
    $("#f-ess-title").value = place.essentialTitle;
    $("#essential-fields").hidden = !place.essential;
    $("#delete-place-btn").hidden = !existing;
    $("#photo-url-row").hidden = true;
    $("#photo-url").value = "";
    $("#photo-info").textContent = "";

    const areas = [...new Set(state.data.places.map((p) => p.area).filter(Boolean).concat(["Ski Area / Uptown", "Old Bansko / Downtown", "Banya Village", "Dobrinishte"]))];
    $("#area-list").innerHTML = areas.map((a) => `<option value="${esc(a)}"></option>`).join("");

    renderPhotoPreview();

    const drawer = $("#drawer");
    const backdrop = $("#drawer-backdrop");
    drawer.hidden = false; backdrop.hidden = false;
    document.body.classList.add("no-scroll");
    requestAnimationFrame(() => requestAnimationFrame(() => { drawer.classList.add("is-open"); backdrop.classList.add("is-open"); }));
    $(".drawer-body").scrollTop = 0;
    if (window.matchMedia("(hover: hover)").matches) setTimeout(() => $("#f-name").focus(), 300);
  }

  function collectForm() {
    return {
      name: $("#f-name").value.trim(),
      category: $("#f-category").value,
      area: $("#f-area").value.trim(),
      description: $("#f-description").value.trim(),
      mapsUrl: $("#f-maps").value.trim(),
      phone: $("#f-phone").value.trim(),
      website: $("#f-website").value.trim(),
      essential: $("#f-essential").checked,
      essentialLabel: $("#f-ess-label").value.trim(),
      essentialTitle: $("#f-ess-title").value.trim(),
    };
  }

  function drawerIsDirty() {
    if (!state.editing) return false;
    const f = collectForm();
    const o = state.editing.original;
    if (state.editing.image.mode !== "keep") return true;
    return Object.keys(f).some((k) => String(f[k] ?? "") !== String(o[k] ?? ""));
  }

  async function closeDrawer({ force = false } = {}) {
    if (!state.editing) return;
    if (!force && drawerIsDirty()) {
      const ok = await confirmDialog({ title: "Discard changes?", body: "You have unsaved edits to this place.", okText: "Discard", danger: true });
      if (!ok) return;
    }
    state.editing = null;
    const drawer = $("#drawer");
    const backdrop = $("#drawer-backdrop");
    drawer.classList.remove("is-open"); backdrop.classList.remove("is-open");
    document.body.classList.remove("no-scroll");
    setTimeout(() => { if (!state.editing) { drawer.hidden = true; backdrop.hidden = true; } }, 420);
  }

  function renderPhotoPreview() {
    const box = $("#photo-preview");
    const img = state.editing.image;
    const cat = catOf($("#f-category").value);
    let src = "", tag = "";
    if (img.mode === "upload") { src = `data:${img.mime};base64,${img.base64}`; tag = "New photo · uploads on Publish"; }
    else if (img.mode === "url") { src = img.url; tag = "External image URL"; }
    else if (img.mode === "keep" && img.path) { src = imgSrc(img.path); tag = state.pendingUploads.has(img.path) ? "Unpublished photo" : "Current photo"; }
    else { tag = "No photo · branded placeholder"; }

    box.innerHTML = (src
      ? `<img src="${esc(src)}" alt="Photo preview" data-path="${esc(img.mode === "keep" ? img.path : "")}" data-cat="${esc(cat.id)}">`
      : placeholderHtml(cat)) + `<span class="tag">${esc(tag)}</span>`;
    $("#photo-remove").hidden = !src;
  }

  async function compressImage(file, { maxW = 1200, maxH = 1600, quality = 0.82 } = {}) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error("This image format can't be read by your browser. Try a JPG, PNG or WebP."));
        i.src = url;
      });
      const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, w, h);
      const toBlob = (type) => new Promise((r) => canvas.toBlob(r, type, quality));
      let blob = await toBlob("image/webp");
      let mime = "image/webp", ext = "webp";
      if (!blob || blob.type !== "image/webp") { blob = await toBlob("image/jpeg"); mime = "image/jpeg"; ext = "jpg"; }
      if (!blob) throw new Error("Image compression failed.");
      return { blob, mime, ext, width: w, height: h };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function handlePhotoFile(file) {
    if (!file || !state.editing) return;
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.name)) {
      toast("Please choose an image file.", "error");
      return;
    }
    const dz = $("#dropzone");
    dz.classList.add("is-busy");
    $("#photo-info").textContent = "Compressing…";
    try {
      const out = await compressImage(file);
      const base64 = await blobToBase64(out.blob);
      if (!state.editing) return;
      state.editing.image = { mode: "upload", base64, mime: out.mime, ext: out.ext, path: state.editing.image.path };
      $("#photo-info").textContent = `Compressed ${fmtBytes(file.size)} → ${fmtBytes(out.blob.size)} · ${out.width}×${out.height}px · ${out.ext.toUpperCase()}`;
      renderPhotoPreview();
    } catch (err) {
      $("#photo-info").textContent = "";
      toast(err.message || "Couldn't process image.", "error", 4000);
    } finally {
      dz.classList.remove("is-busy");
    }
  }

  /** Release an image that is no longer referenced (delete on next publish). */
  function releaseImage(path) {
    if (!isLocalUpload(path)) return;
    if (state.data.places.some((p) => p.image === path)) return; // still used elsewhere
    if (state.pendingUploads.has(path)) state.pendingUploads.delete(path); // never published
    else state.pendingDeletes.add(path);
  }

  function insertPlace(place) {
    const list = state.data.places;
    let idx = -1;
    list.forEach((p, i) => { if (p.category === place.category) idx = i; });
    if (idx === -1) {
      // place after the last item of the closest preceding category in category order
      const order = state.data.categories.map((c) => c.id);
      const myRank = order.indexOf(place.category);
      list.forEach((p, i) => { if (order.indexOf(p.category) <= myRank) idx = i; });
    }
    list.splice(idx + 1, 0, place);
  }

  async function savePlace(e) {
    e.preventDefault();
    if (!state.editing) return;
    const f = collectForm();
    if (!f.name) { toast("Please enter a name.", "error"); $("#f-name").focus(); return; }
    if (!state.data.categories.some((c) => c.id === f.category)) { toast("Please choose a category.", "error"); $("#f-category").focus(); return; }
    if (f.mapsUrl && !isHttpUrl(f.mapsUrl)) { toast("Google Maps URL must start with https://", "error"); $("#f-maps").focus(); return; }
    if (f.website && !isHttpUrl(f.website)) { toast("Website must start with https://", "error"); $("#f-website").focus(); return; }

    const isNew = !state.editing.id;
    const places = state.data.places;
    let place = isNew ? null : places.find((p) => p.id === state.editing.id);
    if (!isNew && !place) { toast("This place no longer exists.", "error"); closeDrawer({ force: true }); return; }
    if (isNew) place = { id: uniqueId(slugify(f.name) || "place", new Set(places.map((p) => p.id))), image: "", essentialOrder: 0 };

    const oldImage = place.image || "";
    let newImage = oldImage;
    const img = state.editing.image;
    if (img.mode === "upload") {
      const path = `${UPLOAD_DIR}${slugify(f.name) || "photo"}-${Date.now().toString(36)}.${img.ext}`;
      state.pendingUploads.set(path, { base64: img.base64, mime: img.mime });
      newImage = path;
    } else if (img.mode === "url") {
      newImage = img.url;
    } else if (img.mode === "none") {
      newImage = "";
    }

    const wasEssential = !!place.essential;
    const oldCategory = place.category;
    Object.assign(place, f, { image: newImage });
    if (f.essential && !wasEssential) place.essentialOrder = sortedEssentials().filter((p) => p !== place).length + 1;
    if (!f.essential) place.essentialOrder = 0;

    if (isNew) {
      insertPlace(place);
    } else if (oldCategory !== place.category) {
      places.splice(places.indexOf(place), 1);
      insertPlace(place);
    }
    if (oldImage && oldImage !== newImage) releaseImage(oldImage);
    normalizeEssentialOrder();

    markChanged();
    await closeDrawer({ force: true });
    renderAll();
    toast(isNew ? `Added “${place.name}”` : `Saved “${place.name}”`, "success");
    if (isNew) requestAnimationFrame(() => {
      const row = $(`#places-list [data-edit="${CSS.escape(place.id)}"]`);
      if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    if (state.settings.autoPublish && state.connection === "connected") publish();
  }

  async function deletePlace(id) {
    const place = state.data.places.find((p) => p.id === id);
    if (!place) return;
    const ok = await confirmDialog({
      title: `Delete “${place.name}”?`,
      body: `This removes the place${isLocalUpload(place.image) ? " and its photo" : ""} from the guide after you publish. You can restore it from a backup.`,
      okText: "Delete", danger: true,
    });
    if (!ok) return;
    state.data.places = state.data.places.filter((p) => p.id !== id);
    if (place.image) releaseImage(place.image);
    normalizeEssentialOrder();
    markChanged();
    if (state.editing && state.editing.id === id) await closeDrawer({ force: true });
    renderAll();
    toast(`Deleted “${place.name}”`);
  }

  /* ======================================================================
     Categories
     ====================================================================== */
  async function createCategory(name, icon) {
    const clean = String(name || "").trim();
    if (!clean) return null;
    const id = uniqueId(slugify(clean) || "category", new Set(state.data.categories.map((c) => c.id)));
    const cat = { id, name: clean, icon: (icon || "").trim() || "📍", color: "#D97757", note: "" };
    state.data.categories.push(cat);
    markChanged();
    return cat;
  }

  async function deleteCategory(id) {
    const cat = catOf(id);
    const inUse = state.data.places.filter((p) => p.category === id);
    const others = state.data.categories.filter((c) => c.id !== id);
    if (inUse.length && !others.length) { toast("Can't delete the only category while it has places.", "error"); return; }
    const body = inUse.length
      ? `<p>${inUse.length} place${inUse.length > 1 ? "s" : ""} use this category. Move them to:</p>
         <select class="select" id="move-to-cat">${others.map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</option>`).join("")}</select>`
      : "<p>This category is empty.</p>";
    const res = await confirmDialog({ title: `Delete “${cat.name}”?`, body, html: true, okText: "Delete category", danger: true });
    if (!res) return;
    if (inUse.length) {
      const target = res.querySelector("#move-to-cat").value;
      inUse.forEach((p) => { p.category = target; });
      // keep grouping tidy: move them after the target's last item
      state.data.places = state.data.places.filter((p) => !inUse.includes(p));
      inUse.forEach((p) => insertPlace(p));
    }
    state.data.categories = state.data.categories.filter((c) => c.id !== id);
    if (state.catFilter === id) state.catFilter = "all";
    markChanged();
    renderAll();
    toast(`Deleted category “${cat.name}”`);
  }

  /* ======================================================================
     Publishing
     ====================================================================== */
  async function publish() {
    if (state.publishing || !state.changes) return;
    if (!state.sync.configured) {
      openSettings("Add your GitHub token to publish changes live. Until then you're in Local Preview Mode.");
      return;
    }
    state.publishing = true;
    renderPublishBar();
    const bar = $("#publish-bar");
    const progress = $("#publish-progress span");
    progress.style.width = "4%";
    $("#publish-title").textContent = "Publishing…";
    $("#publish-sub").textContent = "Committing to GitHub";

    state.data.updatedAt = new Date().toISOString();
    const json = JSON.stringify(state.data, null, 2) + "\n";
    const uploads = [...state.pendingUploads].map(([path, v]) => ({ path, base64: v.base64 }));
    const deletes = [...state.pendingDeletes];

    try {
      await state.sync.publish({
        jsonPath: DATA_PATH, json, uploads, deletes,
        onProgress: ({ step, total, label }) => {
          progress.style.width = `${Math.round((step / total) * 100)}%`;
          $("#publish-sub").textContent = `${label} (${step}/${total})`;
        },
      });
      state.pendingUploads.clear();
      state.pendingDeletes.clear();
      state.publishedSnapshot = dataSnapshot(state.data);
      state.changes = 0;
      clearDraft();
      if (state.connection !== "connected") setConnection("connected");
      toast("Published! The live site updates in about a minute.", "success", 4200);
    } catch (err) {
      console.error(err);
      toast(err.message || "Publishing failed.", "error", 6000);
      if (err.status === 401 || err.status === 403) setConnection("error", err);
    } finally {
      state.publishing = false;
      setTimeout(() => { progress.style.width = "0"; }, 400);
      bar.classList.remove("is-busy");
      renderPublishBar();
      renderPlaces();
    }
  }

  /* ======================================================================
     Settings modal
     ====================================================================== */
  function openSettings(message) {
    const s = state.settings;
    $("#s-owner").value = s.owner;
    $("#s-repo").value = s.repo;
    $("#s-branch").value = s.branch;
    $("#s-token").value = "";
    $("#s-token").type = "password";
    $("#s-token-show").textContent = "Show";
    $("#s-token").placeholder = s.token ? `Saved token ••••${s.token.slice(-4)} — leave blank to keep` : "github_pat_…";
    $("#s-auto").checked = !!s.autoPublish;
    $("#s-forget").hidden = !s.token;
    const res = $("#conn-result");
    if (message) { res.className = "conn-result busy"; res.textContent = message; res.hidden = false; }
    else if (state.connection === "connected") { res.className = "conn-result ok"; res.textContent = `✓ Connected to ${state.sync.owner}/${state.sync.repo} @ ${state.sync.branch}`; res.hidden = false; }
    else if (state.connection === "error") { res.className = "conn-result err"; res.textContent = `✕ ${$("#status-chip").title}`; res.hidden = false; }
    else res.hidden = true;
    openModal($("#settings-modal"));
  }

  async function submitSettings(e) {
    e.preventDefault();
    const next = {
      owner: $("#s-owner").value.trim() || "ertug01",
      repo: $("#s-repo").value.trim() || "banskolocalguide",
      branch: $("#s-branch").value.trim() || "main",
      autoPublish: $("#s-auto").checked,
      token: $("#s-token").value.trim() || state.settings.token,
    };
    const res = $("#conn-result");
    try {
      saveSettings(next);
    } catch {
      res.className = "conn-result err"; res.textContent = "Couldn't save settings (browser storage blocked)."; res.hidden = false;
      return;
    }
    state.settings = { ...next };
    state.sync.update(state.settings);
    if (!next.token) {
      setConnection("local");
      res.className = "conn-result busy"; res.textContent = "Settings saved. Add a token to enable Publish Live."; res.hidden = false;
      return;
    }
    res.className = "conn-result busy"; res.textContent = "Testing connection…"; res.hidden = false;
    $("#s-save").disabled = true;
    const info = await verifyConnection();
    $("#s-save").disabled = false;
    $("#s-forget").hidden = false;
    $("#s-token").value = "";
    $("#s-token").placeholder = `Saved token ••••${next.token.slice(-4)} — leave blank to keep`;
    if (info) {
      res.className = "conn-result ok";
      res.textContent = `✓ Connected to ${info.fullName}${info.private ? " (private)" : ""} @ ${state.sync.branch}`;
      toast("Connected to GitHub", "success");
      setTimeout(() => closeModal($("#settings-modal")), 900);
    } else {
      res.className = "conn-result err";
      res.textContent = `✕ ${$("#status-chip").title}`;
    }
  }

  /* ======================================================================
     Modals / confirm dialog
     ====================================================================== */
  function openModal(el) {
    el.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("is-open")));
  }
  function closeModal(el) {
    el.classList.remove("is-open");
    setTimeout(() => { if (!el.classList.contains("is-open")) el.hidden = true; }, 320);
  }

  let confirmResolver = null;
  function confirmDialog({ title, body = "", html = false, okText = "Confirm", danger = false }) {
    const modal = $("#confirm-modal");
    $("#confirm-title").textContent = title;
    const bodyEl = $("#confirm-body");
    if (html) bodyEl.innerHTML = body; else bodyEl.textContent = body;
    const ok = $("#confirm-ok");
    ok.textContent = okText;
    ok.className = `btn ${danger ? "btn-accent" : "btn-primary"}`;
    openModal(modal);
    setTimeout(() => { (bodyEl.querySelector("input, select") || ok).focus(); }, 60);
    return new Promise((resolve) => {
      confirmResolver = (val) => { confirmResolver = null; closeModal(modal); resolve(val); };
    });
  }

  /* ======================================================================
     Backup / import
     ====================================================================== */
  function downloadBackup() {
    const json = JSON.stringify({ ...state.data, updatedAt: new Date().toISOString() }, null, 2) + "\n";
    const blob = new Blob([json], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `places-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(state.pendingUploads.size ? `Backup downloaded (note: ${state.pendingUploads.size} unpublished photo(s) aren't inside the JSON).` : "Backup downloaded", "success", 4000);
  }

  async function importBackup(file) {
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch { toast("That file isn't valid JSON.", "error"); return; }
    if (!parsed || !Array.isArray(parsed.places) || !Array.isArray(parsed.categories)) {
      toast("Invalid backup: expected “categories” and “places” arrays.", "error", 4000);
      return;
    }
    const ok = await confirmDialog({
      title: "Replace all content?",
      body: `Import ${parsed.places.length} places in ${parsed.categories.length} categories. Current content will be replaced (publish to make it live).`,
      okText: "Import",
    });
    if (!ok) return;
    state.data = normalizeData(parsed);
    // drop unpublished uploads no longer referenced, and cancel pending deletes if re-referenced
    [...state.pendingUploads.keys()].forEach((p) => { if (!state.data.places.some((x) => x.image === p)) state.pendingUploads.delete(p); });
    [...state.pendingDeletes].forEach((p) => { if (state.data.places.some((x) => x.image === p)) state.pendingDeletes.delete(p); });
    state.catFilter = "all";
    markChanged();
    renderAll();
    toast("Backup imported — review and Publish Live.", "success");
  }

  /* ======================================================================
     Tabs
     ====================================================================== */
  function switchTab(name) {
    $$(".tab").forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle("is-active", on);
      t.setAttribute("aria-selected", String(on));
    });
    $$(".panel").forEach((p) => { p.hidden = p.id !== `panel-${name}`; });
  }

  /* ======================================================================
     Event binding
     ====================================================================== */
  function bindApp() {
    // Tabs
    $(".tabs").addEventListener("click", (e) => {
      const t = e.target.closest(".tab");
      if (t) switchTab(t.dataset.tab);
    });

    // Header
    $("#status-chip").addEventListener("click", () => openSettings());
    $("#settings-btn").addEventListener("click", () => openSettings());
    $("#logout-btn").addEventListener("click", async () => {
      if (state.changes) {
        const ok = await confirmDialog({ title: "Log out with unpublished changes?", body: "Your draft is kept in this browser and can be restored next time you sign in.", okText: "Log out" });
        if (!ok) return;
      }
      try { sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
      state.skipUnloadWarning = true;
      location.reload();
    });

    // Draft banner
    $("#draft-restore").addEventListener("click", restoreDraft);
    $("#draft-discard").addEventListener("click", () => { clearDraft(); toast("Draft discarded"); });

    // Places toolbar
    const search = $("#admin-search");
    search.addEventListener("input", () => {
      state.query = search.value;
      $("#admin-search-wrap").classList.toggle("has-value", !!search.value);
      renderPlaces();
    });
    $("#admin-search-clear").addEventListener("click", () => {
      search.value = ""; state.query = "";
      $("#admin-search-wrap").classList.remove("has-value");
      renderPlaces(); search.focus();
    });
    $("#admin-cat-filter").addEventListener("change", (e) => { state.catFilter = e.target.value; renderPlaces(); });
    $("#add-place-btn").addEventListener("click", () => openDrawer(null));

    const placesList = $("#places-list");
    placesList.addEventListener("click", (e) => {
      if (e.target.closest("[data-add-place]")) { openDrawer(null); return; }
      const del = e.target.closest("[data-delete]");
      if (del) { e.stopPropagation(); deletePlace(del.dataset.delete); return; }
      const edit = e.target.closest("[data-edit]");
      if (edit) openDrawer(edit.dataset.edit);
    });
    placesList.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("li[data-edit]")) openDrawer(e.target.dataset.edit);
    });

    // Image fallbacks (capture: error doesn't bubble)
    document.addEventListener("error", (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.dataset.cat) return;
      const path = img.dataset.path;
      if (path && isLocalUpload(path) && !img.dataset.triedRaw && state.sync && !state.pendingUploads.has(path)) {
        img.dataset.triedRaw = "1"; // freshly published files exist on GitHub before Pages redeploys
        img.src = state.sync.rawUrl(path);
        return;
      }
      img.insertAdjacentHTML("afterend", placeholderHtml(catOf(img.dataset.cat)));
      img.remove();
    }, true);

    // Essentials
    const essList = $("#essentials-list");
    essList.addEventListener("change", (e) => {
      const input = e.target.closest("[data-field]");
      if (!input) return;
      const place = state.data.places.find((p) => p.id === input.closest("[data-id]").dataset.id);
      if (!place) return;
      place[input.dataset.field] = input.value.trim();
      markChanged();
    });
    essList.addEventListener("click", (e) => {
      const row = e.target.closest("[data-id]");
      if (!row) return;
      const pinned = sortedEssentials();
      const idx = pinned.findIndex((p) => p.id === row.dataset.id);
      if (idx < 0) return;
      const move = e.target.closest("[data-move]");
      if (move) {
        const to = idx + Number(move.dataset.move);
        if (to < 0 || to >= pinned.length) return;
        [pinned[idx], pinned[to]] = [pinned[to], pinned[idx]];
        pinned.forEach((p, i) => { p.essentialOrder = i + 1; });
        markChanged(); renderEssentials(); renderPlaces();
        return;
      }
      if (e.target.closest("[data-unpin]")) {
        pinned[idx].essential = false;
        normalizeEssentialOrder();
        markChanged(); renderAll();
        toast(`Unpinned “${pinned[idx].name}”`);
      }
    });
    $("#pin-btn").addEventListener("click", () => {
      const id = $("#pin-select").value;
      const place = state.data.places.find((p) => p.id === id);
      if (!place) { toast("Choose a place first.", "error"); return; }
      place.essential = true;
      place.essentialLabel = place.essentialLabel || catOf(place.category).name;
      place.essentialOrder = sortedEssentials().length + 1;
      normalizeEssentialOrder();
      markChanged(); renderAll();
      toast(`Pinned “${place.name}”`, "success");
    });

    // Categories
    const catList = $("#categories-list");
    catList.addEventListener("change", (e) => {
      const input = e.target.closest("[data-field]");
      if (!input) return;
      const cat = state.data.categories.find((c) => c.id === input.closest("[data-id]").dataset.id);
      if (!cat) return;
      const val = input.value.trim();
      if (input.dataset.field === "name" && !val) { input.value = cat.name; toast("Category name can't be empty.", "error"); return; }
      cat[input.dataset.field] = input.dataset.field === "icon" ? (val || "📍") : val;
      markChanged();
      renderCatFilter(); renderPlaces(); renderEssentials();
    });
    catList.addEventListener("click", (e) => {
      const row = e.target.closest("[data-id]");
      if (!row) return;
      const cats = state.data.categories;
      const idx = cats.findIndex((c) => c.id === row.dataset.id);
      const move = e.target.closest("[data-move]");
      if (move) {
        const to = idx + Number(move.dataset.move);
        if (to < 0 || to >= cats.length) return;
        [cats[idx], cats[to]] = [cats[to], cats[idx]];
        markChanged(); renderCategories(); renderCatFilter();
        return;
      }
      if (e.target.closest("[data-delete-cat]")) deleteCategory(row.dataset.id);
    });
    $("#add-cat-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const cat = await createCategory($("#new-cat-name").value, $("#new-cat-icon").value);
      if (!cat) { toast("Enter a category name.", "error"); return; }
      $("#new-cat-name").value = ""; $("#new-cat-icon").value = "";
      renderAll();
      toast(`Added category “${cat.name}”`, "success");
    });

    // Backup
    $("#download-btn").addEventListener("click", downloadBackup);
    $("#import-input").addEventListener("change", (e) => { importBackup(e.target.files[0]); e.target.value = ""; });
    $("#discard-btn").addEventListener("click", async () => {
      const ok = await confirmDialog({ title: "Discard all unpublished changes?", body: "Reloads the latest published content. Unpublished edits and photos will be lost.", okText: "Discard", danger: true });
      if (!ok) return;
      clearDraft();
      await loadData();
      toast("Reloaded published content");
    });
    $("#site-title-input").addEventListener("change", (e) => { state.data.site.title = e.target.value.trim() || "Bansko Local Guide"; markChanged(); });
    $("#site-subtitle-input").addEventListener("change", (e) => { state.data.site.subtitle = e.target.value.trim(); markChanged(); });

    // Publish
    $("#publish-btn").addEventListener("click", publish);

    // Drawer
    $("#place-form").addEventListener("submit", savePlace);
    $$("[data-close-drawer]").forEach((b) => b.addEventListener("click", () => closeDrawer()));
    $("#drawer-backdrop").addEventListener("click", () => closeDrawer());
    $("#delete-place-btn").addEventListener("click", () => state.editing && deletePlace(state.editing.id));
    $("#f-essential").addEventListener("change", (e) => {
      $("#essential-fields").hidden = !e.target.checked;
      if (e.target.checked && !$("#f-ess-label").value) $("#f-ess-label").value = catOf($("#f-category").value).name;
    });
    $("#f-category").addEventListener("change", async (e) => {
      if (e.target.value === "__new__") {
        const prev = state.editing ? state.editing.original.category : "";
        const res = await confirmDialog({
          title: "New category",
          html: true,
          body: `<label class="field" style="margin:10px 0 0"><span>Name</span><input class="input" id="quick-cat-name" placeholder="e.g. Kids & Family"></label>
                 <label class="field" style="margin:0"><span>Icon (emoji)</span><input class="input" id="quick-cat-icon" placeholder="🎈" maxlength="4"></label>`,
          okText: "Create",
        });
        const cat = res ? await createCategory(res.querySelector("#quick-cat-name").value, res.querySelector("#quick-cat-icon").value) : null;
        fillCategorySelect(cat ? cat.id : prev);
        if (cat) { renderAll(); toast(`Category “${cat.name}” created`, "success"); }
      }
      if (state.editing && state.editing.image.mode !== "upload") renderPhotoPreview();
    });
    $("#maps-test").addEventListener("click", () => {
      const url = $("#f-maps").value.trim();
      if (!isHttpUrl(url)) { toast("Enter a valid https:// link first.", "error"); return; }
      window.open(url, "_blank", "noopener");
    });
    $("#maps-generate").addEventListener("click", () => {
      const name = $("#f-name").value.trim();
      if (!name) { toast("Enter the place name first.", "error"); return; }
      const area = $("#f-area").value;
      const town = /banya/i.test(area) ? "Banya" : /dobrinishte/i.test(area) ? "Dobrinishte" : "Bansko";
      $("#f-maps").value = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${town}, Bulgaria`).replace(/%20/g, "+")}`;
      toast("Search link generated — use “Test Link” to check it.");
    });

    // Photo manager
    const dz = $("#dropzone");
    dz.addEventListener("click", () => $("#photo-file").click());
    dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#photo-file").click(); } });
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("is-over"); }));
    dz.addEventListener("drop", (e) => handlePhotoFile(e.dataTransfer.files[0]));
    $("#drawer").addEventListener("dragover", (e) => e.preventDefault());
    $("#drawer").addEventListener("drop", (e) => { if (!e.target.closest("#dropzone")) { e.preventDefault(); handlePhotoFile(e.dataTransfer.files[0]); } });
    $("#photo-file").addEventListener("change", (e) => { handlePhotoFile(e.target.files[0]); e.target.value = ""; });
    $("#photo-camera").addEventListener("change", (e) => { handlePhotoFile(e.target.files[0]); e.target.value = ""; });
    $("#drawer").addEventListener("paste", (e) => {
      const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.type.startsWith("image/"));
      if (item) { e.preventDefault(); handlePhotoFile(item.getAsFile()); }
    });
    $("#photo-url-toggle").addEventListener("click", () => {
      const row = $("#photo-url-row");
      row.hidden = !row.hidden;
      if (!row.hidden) $("#photo-url").focus();
    });
    const applyUrl = () => {
      const url = $("#photo-url").value.trim();
      if (!isHttpUrl(url)) { toast("Enter a valid https:// image URL.", "error"); return; }
      state.editing.image = { mode: "url", url, path: state.editing.image.path };
      $("#photo-info").textContent = "External image — it won't be copied into the repo.";
      $("#photo-url-row").hidden = true;
      renderPhotoPreview();
    };
    $("#photo-url-apply").addEventListener("click", applyUrl);
    $("#photo-url").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyUrl(); } });
    $("#photo-remove").addEventListener("click", () => {
      state.editing.image = { mode: "none", path: state.editing.image.path };
      $("#photo-info").textContent = isLocalUpload(state.editing.original.image) ? "Photo will be removed (and deleted from the repo on Publish)." : "Photo removed.";
      renderPhotoPreview();
    });

    // Settings modal
    $("#settings-form").addEventListener("submit", submitSettings);
    $("#s-token-show").addEventListener("click", () => {
      const t = $("#s-token");
      t.type = t.type === "password" ? "text" : "password";
      $("#s-token-show").textContent = t.type === "password" ? "Show" : "Hide";
    });
    $("#s-forget").addEventListener("click", () => {
      forgetToken();
      state.settings.token = "";
      state.sync.update(state.settings);
      setConnection("local");
      $("#s-forget").hidden = true;
      $("#s-token").placeholder = "github_pat_…";
      const res = $("#conn-result");
      res.className = "conn-result busy"; res.textContent = "Token removed from this browser. You're now in Local Preview Mode."; res.hidden = false;
    });
    $$("[data-close-modal]").forEach((b) => b.addEventListener("click", () => closeModal(b.closest(".modal"))));
    $("#settings-modal").addEventListener("click", (e) => { if (e.target.id === "settings-modal") closeModal(e.currentTarget); });

    // Confirm modal
    $("#confirm-form").addEventListener("submit", (e) => { e.preventDefault(); confirmResolver && confirmResolver($("#confirm-body")); });
    $("#confirm-cancel").addEventListener("click", () => confirmResolver && confirmResolver(false));
    $("#confirm-modal").addEventListener("click", (e) => { if (e.target.id === "confirm-modal") confirmResolver && confirmResolver(false); });

    // Keyboard: Escape closes top-most layer; Ctrl/Cmd+S saves
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("#confirm-modal").hidden) { confirmResolver && confirmResolver(false); return; }
        if (!$("#settings-modal").hidden) { closeModal($("#settings-modal")); return; }
        if (state.editing) closeDrawer();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (state.editing) $("#place-form").requestSubmit();
        else publish();
      }
    });

    window.addEventListener("beforeunload", (e) => {
      if (state.changes > 0 && !state.skipUnloadWarning) { e.preventDefault(); e.returnValue = ""; }
    });
  }

  /* ======================================================================
     Boot
     ====================================================================== */
  function boot() {
    bindLogin();
    if (isLoggedIn()) showApp();
    else showLogin();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
