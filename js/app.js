/* ==========================================================================
   Bansko Local Guide — Public app
   Loads data/places.json (cache-busted) and renders essentials, filters, cards.
   ========================================================================== */
(() => {
  "use strict";

  const DATA_URL = "data/places.json";
  const FAV_KEY = "blg:favorites";

  const $ = (sel, root = document) => root.querySelector(sel);

  const state = {
    data: null,
    catMap: new Map(),
    activeCat: "all",
    query: "",
    savedOnly: false,
    favorites: loadFavorites(),
  };

  /* ---------------- Utilities ---------------- */
  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function safeUrl(url) {
    const u = String(url || "").trim();
    return /^(https?:)?\/\//i.test(u) ? u : "";
  }
  function telHref(phone) {
    const p = String(phone || "").replace(/[^\d+]/g, "");
    return p ? `tel:${p}` : "";
  }
  function resolveImage(path) {
    const p = String(path || "").trim();
    if (!p) return "";
    if (/^(https?:|data:|blob:)/i.test(p)) return p;
    return p.replace(/^\/+/, "");
  }
  function normalize(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  function mix(hex, amount) {
    // mix a hex color with white (amount 0..1)
    const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex || "");
    if (!m) return "#F3E8DA";
    const c = m.slice(1).map((h) => Math.round(parseInt(h, 16) + (255 - parseInt(h, 16)) * amount));
    return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }
  function loadFavorites() {
    try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || "[]")); }
    catch { return new Set(); }
  }
  function saveFavorites() {
    try { localStorage.setItem(FAV_KEY, JSON.stringify([...state.favorites])); } catch { /* private mode */ }
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }
  function toast(msg, type = "") {
    const stack = $("#toast-stack");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 240); }, 2200);
  }

  /* ---------------- Scroll reveal ---------------- */
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const revealObserver = ("IntersectionObserver" in window && !reduceMotion)
    ? new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            revealObserver.unobserve(entry.target);
          }
        });
      }, { rootMargin: "0px 0px -6% 0px", threshold: 0.08 })
    : null;

  function observeReveals(root = document) {
    root.querySelectorAll(".reveal:not(.is-visible)").forEach((el) => {
      if (revealObserver) revealObserver.observe(el);
      else el.classList.add("is-visible");
    });
  }

  /* ---------------- Rendering helpers ---------------- */
  function categoryOf(place) {
    return state.catMap.get(place.category) || { id: place.category, name: "Other", icon: "📍", color: "#D97757", note: "" };
  }

  function placeholderHtml(cat) {
    return `<div class="placeholder" style="--ph-a:${esc(cat.color || "#D97757")};--ph-b:${mix(cat.color, 0.72)}">
      <span class="placeholder-icon" aria-hidden="true">${esc(cat.icon || "📍")}</span>
    </div>`;
  }

  function actionButtons(place) {
    const btns = [];
    const tel = telHref(place.phone);
    const maps = safeUrl(place.mapsUrl);
    const web = safeUrl(place.website);
    const count = [tel, maps, web].filter(Boolean).length;
    if (tel) {
      btns.push(`<a class="btn btn-primary" href="${esc(tel)}">📞 Call</a>`);
      if (!maps && !web) btns.push(`<button type="button" class="btn btn-soft" data-copy="${esc(place.phone)}">Copy</button>`);
    }
    if (maps) {
      const label = count > 1 ? "Maps ↗" : "Open in Google Maps ↗";
      btns.push(`<a class="btn ${tel ? "btn-soft" : "btn-primary"}" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    }
    if (web) btns.push(`<a class="btn btn-soft" href="${esc(web)}" target="_blank" rel="noopener noreferrer">Website ↗</a>`);
    return btns.join("");
  }

  /* ---------------- Essentials ---------------- */
  function renderEssentials() {
    const grid = $("#essentials-grid");
    const list = state.data.places
      .filter((p) => p.essential)
      .sort((a, b) => (a.essentialOrder || 99) - (b.essentialOrder || 99))
      .slice(0, 4);

    if (!list.length) {
      grid.closest("section").hidden = true;
      return;
    }
    grid.closest("section").hidden = false;

    grid.innerHTML = list.map((p, i) => {
      const cat = categoryOf(p);
      const tel = telHref(p.phone);
      const maps = safeUrl(p.mapsUrl);
      const label = p.essentialLabel || cat.name;
      const title = p.essentialTitle || p.name;
      let actions = "";
      if (tel) {
        actions = `<a class="btn btn-primary" href="${esc(tel)}">Call</a>
                   <button type="button" class="btn btn-soft" data-copy="${esc(p.phone)}">Copy</button>`;
      } else if (maps) {
        actions = `<a class="btn btn-soft" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>`;
      }
      return `<article class="essential-card reveal ${tel ? "is-call" : ""}" style="--d:${i * 70}ms">
        <div>
          <div class="essential-icon" aria-hidden="true">${esc(cat.icon || "📍")}</div>
          <div class="essential-label">${esc(label)}</div>
          <div class="essential-title">${esc(title)}</div>
        </div>
        <div class="essential-actions">${actions}</div>
      </article>`;
    }).join("");
    observeReveals(grid);
  }

  /* ---------------- Filtering ---------------- */
  function matchesQuery(p, q) {
    if (!q) return true;
    const cat = categoryOf(p);
    const hay = normalize([p.name, p.description, p.area, cat.name, p.essentialLabel].join(" "));
    return q.split(/\s+/).every((term) => hay.includes(term));
  }

  function baseFiltered() {
    const q = normalize(state.query.trim());
    return state.data.places.filter((p) => {
      if (state.savedOnly && !state.favorites.has(p.id)) return false;
      return matchesQuery(p, q);
    });
  }

  function renderPills(base) {
    const pills = $("#category-pills");
    const counts = new Map();
    base.forEach((p) => counts.set(p.category, (counts.get(p.category) || 0) + 1));
    const items = [{ id: "all", name: "All", icon: "", count: base.length }]
      .concat(state.data.categories.map((c) => ({ ...c, count: counts.get(c.id) || 0 })));

    pills.innerHTML = items.map((c) => `
      <button type="button" class="pill ${state.activeCat === c.id ? "is-active" : ""}" data-cat="${esc(c.id)}" aria-pressed="${state.activeCat === c.id}">
        ${c.icon ? `<span aria-hidden="true">${esc(c.icon)}</span>` : ""}${esc(c.name)}
        <span class="pill-count">${c.count}</span>
      </button>`).join("");
  }

  function renderCards({ animate = true } = {}) {
    const grid = $("#cards-grid");
    const base = baseFiltered();
    renderPills(base);

    const list = state.activeCat === "all" ? base : base.filter((p) => p.category === state.activeCat);

    $("#visible-count").textContent = list.length;
    $("#saved-flag").hidden = !state.savedOnly;
    $("#saved-count").textContent = [...state.favorites].filter((id) => state.data.places.some((p) => p.id === id)).length;

    const note = $("#cat-note");
    const activeCat = state.catMap.get(state.activeCat);
    if (activeCat && activeCat.note) {
      note.innerHTML = `<span aria-hidden="true">${esc(activeCat.icon || "ℹ️")}</span><span>${esc(activeCat.note)}</span>`;
      note.hidden = false;
    } else {
      note.hidden = true;
    }

    const paint = () => {
      if (!list.length) {
        grid.innerHTML = state.savedOnly && !state.favorites.size
          ? `<div class="state-card"><div class="emoji">☆</div><h3>No saved places yet</h3><p>Tap the star on any place to build your personal shortlist. It's stored only on this device.</p><button type="button" class="btn btn-soft" data-action="show-all">Browse all places</button></div>`
          : `<div class="state-card"><div class="emoji">🔍</div><h3>No matching places</h3><p>Try another keyword or clear the active filters.</p><button type="button" class="btn btn-soft" data-action="reset">Clear filters</button></div>`;
        return;
      }
      grid.innerHTML = list.map((p, i) => cardHtml(p, i)).join("");
      grid.querySelectorAll("img").forEach((im) => {
        if (im.complete && im.naturalWidth > 0) im.classList.add("is-loaded");
      });
      observeReveals(grid);
    };

    if (animate && !reduceMotion) {
      grid.classList.add("is-switching");
      setTimeout(() => { paint(); requestAnimationFrame(() => grid.classList.remove("is-switching")); }, 160);
    } else {
      paint();
    }
  }

  function cardHtml(p, i) {
    const cat = categoryOf(p);
    const img = resolveImage(p.image);
    const fav = state.favorites.has(p.id);
    return `<article class="place-card reveal" style="--d:${(i % 6) * 70}ms" data-id="${esc(p.id)}">
      <div class="place-media">
        ${img
          ? `<img src="${esc(img)}" alt="${esc(p.name)}" loading="lazy" decoding="async">`
          : placeholderHtml(cat)}
        <button type="button" class="fav-btn" data-fav="${esc(p.id)}" aria-pressed="${fav}" aria-label="${fav ? "Remove from saved" : "Save place"}">${fav ? "★" : "☆"}</button>
        ${p.area ? `<span class="area-badge">${esc(p.area)}</span>` : ""}
      </div>
      <div class="place-body">
        <span class="place-cat">${esc(cat.icon || "")} ${esc(cat.name)}</span>
        <h3 class="place-name">${esc(p.name)}</h3>
        ${p.description ? `<p class="place-desc">${esc(p.description)}</p>` : ""}
        <div class="place-actions">${actionButtons(p)}</div>
      </div>
    </article>`;
  }

  /* ---------------- Events ---------------- */
  function bindEvents() {
    const input = $("#search-input");
    const wrap = $("#search-wrap");
    let t;
    input.addEventListener("input", () => {
      wrap.classList.toggle("has-value", !!input.value);
      clearTimeout(t);
      t = setTimeout(() => { state.query = input.value; renderCards({ animate: false }); }, 90);
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") clearSearch(); });
    $("#search-clear").addEventListener("click", () => { clearSearch(); input.focus(); });

    $("#category-pills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cat]");
      if (!btn || btn.dataset.cat === state.activeCat) return;
      state.activeCat = btn.dataset.cat;
      renderCards();
      const pills = $("#category-pills");
      const active = pills.querySelector(".pill.is-active");
      if (active && pills.scrollWidth > pills.clientWidth) {
        const left = active.offsetLeft - (pills.clientWidth - active.offsetWidth) / 2;
        pills.scrollTo({ left, behavior: reduceMotion ? "auto" : "smooth" });
      }
    });

    $("#saved-toggle").addEventListener("click", (e) => {
      state.savedOnly = !state.savedOnly;
      e.currentTarget.setAttribute("aria-pressed", String(state.savedOnly));
      renderCards();
    });

    // Delegated card actions
    $("#cards-grid").addEventListener("click", (e) => {
      const favBtn = e.target.closest("[data-fav]");
      if (favBtn) {
        const id = favBtn.dataset.fav;
        const on = !state.favorites.has(id);
        on ? state.favorites.add(id) : state.favorites.delete(id);
        saveFavorites();
        favBtn.setAttribute("aria-pressed", String(on));
        favBtn.setAttribute("aria-label", on ? "Remove from saved" : "Save place");
        favBtn.textContent = on ? "★" : "☆";
        favBtn.classList.remove("pop"); void favBtn.offsetWidth; favBtn.classList.add("pop");
        const toggle = $("#saved-toggle");
        toggle.classList.remove("bump"); void toggle.offsetWidth; toggle.classList.add("bump");
        $("#saved-count").textContent = [...state.favorites].filter((fid) => state.data.places.some((p) => p.id === fid)).length;
        if (state.savedOnly && !on) renderCards();
        return;
      }
      const copyBtn = e.target.closest("[data-copy]");
      if (copyBtn) {
        copyText(copyBtn.dataset.copy).then((ok) => {
          const orig = copyBtn.textContent;
          copyBtn.textContent = ok ? "Copied ✓" : "Failed";
          toast(ok ? `Copied ${copyBtn.dataset.copy}` : "Couldn't copy — long-press the number instead", ok ? "success" : "error");
          setTimeout(() => { copyBtn.textContent = orig; }, 1600);
        });
        return;
      }
      const action = e.target.closest("[data-action]");
      if (action) {
        if (action.dataset.action === "reset") resetFilters();
        if (action.dataset.action === "show-all") {
          state.savedOnly = false;
          $("#saved-toggle").setAttribute("aria-pressed", "false");
          renderCards();
        }
      }
    });

    // Image load / error (capture phase — these events don't bubble)
    const grid = $("#cards-grid");
    grid.addEventListener("load", (e) => {
      if (e.target.tagName === "IMG") e.target.classList.add("is-loaded");
    }, true);
    grid.addEventListener("error", (e) => {
      const img = e.target;
      if (img.tagName !== "IMG") return;
      const card = img.closest(".place-card");
      const place = card && state.data.places.find((p) => p.id === card.dataset.id);
      img.insertAdjacentHTML("afterend", placeholderHtml(place ? categoryOf(place) : {}));
      img.remove();
    }, true);

    $("#essentials-grid").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-copy]");
      if (!btn) return;
      const ok = await copyText(btn.dataset.copy);
      const orig = btn.textContent;
      btn.textContent = ok ? "Copied ✓" : "Failed";
      toast(ok ? `Copied ${btn.dataset.copy}` : "Couldn't copy — long-press the number instead", ok ? "success" : "error");
      setTimeout(() => { btn.textContent = orig; }, 1600);
    });

    const header = $("#site-header");
    const onScroll = () => header.classList.toggle("is-scrolled", window.scrollY > 8);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    const sig = $("#dev-sig");
    let sigTimer;
    sig.addEventListener("click", () => {
      clearTimeout(sigTimer);
      sig.textContent = "// crafted_by: ertug";
      sigTimer = setTimeout(() => { sig.textContent = ">_ ertug"; }, 2800);
    });
  }

  function clearSearch() {
    const input = $("#search-input");
    input.value = "";
    $("#search-wrap").classList.remove("has-value");
    state.query = "";
    renderCards({ animate: false });
  }

  function resetFilters() {
    state.activeCat = "all";
    state.savedOnly = false;
    $("#saved-toggle").setAttribute("aria-pressed", "false");
    clearSearch();
  }

  /* ---------------- Boot ---------------- */
  async function init() {
    bindEvents();
    observeReveals();
    try {
      const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      data.categories = Array.isArray(data.categories) ? data.categories : [];
      data.places = Array.isArray(data.places) ? data.places : [];
      state.data = data;
      state.catMap = new Map(data.categories.map((c) => [c.id, c]));

      if (data.site) {
        if (data.site.title) $("#site-title").textContent = data.site.title;
        if (data.site.subtitle) $("#site-subtitle").textContent = data.site.subtitle;
      }
      if (data.updatedAt) {
        const d = new Date(data.updatedAt);
        if (!isNaN(d)) $("#updated-at").textContent = `Updated ${d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
      }

      renderEssentials();
      renderCards({ animate: false });
    } catch (err) {
      console.warn("Could not load places.json:", err);
      $("#essentials-grid").closest("section").hidden = true;
      $("#cards-grid").innerHTML = `<div class="state-card"><div class="emoji">⛰️</div><h3>Couldn't load the guide</h3><p>Please check your connection and try again.</p><button type="button" class="btn btn-primary" onclick="location.reload()">Retry</button></div>`;
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
