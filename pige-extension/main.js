/* Pige Vannes dans cadastre.com : lit les annonces et « Ma prospection » que l'application charge,
   calcule le score de la Pige, et pose une pastille sur la carte (et sur les fiches si possible). */
(function () {
  'use strict';
  if (window.__pigeExt) return;
  window.__pigeExt = true;

  const ANN = 'announces.cadastre.com';
  const st = {
    favs: [], ads: new Map(), auth: null, biens: [], byAd: new Map(), listOrder: [],
    seuil: +(localStorage.getItem('pige.seuil') || 80), open: localStorage.getItem('pige.open') !== '0',
    fiches: localStorage.getItem('pige.fiches') !== '0',
    data: null, map: null, overlay: null, pending: new Set(), fetching: false, sel: null, err: '',
  };
  const log = (...a) => console.debug('[Pige]', ...a);

  /* ---------- 1. Écoute des réponses de l'application (XHR et fetch) ---------- */
  // Les annonces lues par l'extension (search/ids) n'ont pas forcément la même forme que celles de la liste :
  // on accepte les deux écritures des champs et les dates en millisecondes.
  const iso = (v) => (v == null || v === '' ? null : typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v).toISOString() : String(v));
  function normAd(a) {
    if (!a || typeof a !== 'object') return null;
    if (a.announce && typeof a.announce === 'object') a = { ...a.announce, ...a, announce: undefined };
    const pick = (...k) => { for (const x of k) if (a[x] != null) return a[x]; return null; };
    const id = pick('id', 'announceId', 'announce_id');
    if (!id || typeof id === 'number') return null;
    const hist = pick('price_history', 'priceHistory');
    const prov = pick('providers');
    return { ...a, id,
      price: Number(pick('price')) || null,
      precise_area: pick('precise_area', 'preciseArea', 'area'), precise_land_area: pick('precise_land_area', 'preciseLandArea', 'land_area', 'landArea'),
      number_of_rooms: pick('number_of_rooms', 'numberOfRooms', 'rooms'), ad_type: pick('ad_type', 'adType', 'type'),
      publication_date: iso(pick('publication_date', 'publicationDate', 'order_date', 'orderDate', 'creation')),
      price_history: Array.isArray(hist) ? hist.map((h) => ({ price: Number(h.price), date: iso(h.date) })) : [],
      providers: Array.isArray(prov) ? prov.map((x) => ({ ...x, url: x.url, expired: !!x.expired, publication_date: iso(x.publication_date ?? x.publicationDate) })) : [],
      energy_rating: pick('energy_rating', 'energyRating'), kwhep_m2_an: pick('kwhep_m2_an', 'kwhepM2An'),
      seller_type: pick('seller_type', 'sellerType'), has_swimming_pool: pick('has_swimming_pool', 'hasSwimmingPool'),
      parking_count: pick('parking_count', 'parkingCount'), is_rent: pick('is_rent', 'isRent'), description: pick('description') || '' };
  }
  function addAds(items, fromApp) {
    let n = 0;
    for (const raw of items) {
      const a = normAd(raw); if (!a) continue;
      if (fromApp || !st.ads.has(a.id)) { st.ads.set(a.id, a); n++; }
    }
    return n;
  }
  const sample = (a) => { if (!a || typeof a !== 'object') return a; const o = {}; for (const [k, v] of Object.entries(a)) o[k] = k === 'description' ? String(v || '').slice(0, 40) : k === 'photos' ? (v || []).length : v; return o; };

  function onData(url, body) {
    let d;
    try { d = typeof body === 'string' ? JSON.parse(body) : body; } catch (e) { return; }
    if (!d) return;
    const path = url.split('?')[0];
    if (url.includes(ANN + '/api/v2/search')) {
      const items = Array.isArray(d) ? d : (Array.isArray(d.content) ? d.content : []);
      if (items.length && !path.endsWith('/ids')) st.sampleApp = items[0];
      addAds(items, !path.endsWith('/ids'));
      if (!path.endsWith('/ids')) {
        const page = /[?&]page=(\d+)/.exec(url);
        if (!page || page[1] === '0') st.listOrder = [];
        for (const a of items) if (a && a.id) st.listOrder.push(a.id);
      }
      schedule();
    } else if (/^https:\/\/api\.cadastre\.com\/favorites\/?$/.test(path) && Array.isArray(d.favorites)) {
      st.favs = d.favorites;
      schedule(); fetchMissing();
    }
  }
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send, XH = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (m, u) { this.__pigeUrl = String(u); return XO.apply(this, arguments); };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (/^authorization$/i.test(k) && this.__pigeUrl && this.__pigeUrl.includes(ANN) && v) { const had = st.auth; st.auth = v; if (!had) fetchMissing(); }
    return XH.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const u = this.__pigeUrl || '';
    if (u.includes(ANN + '/api/v2/search') || u.includes('api.cadastre.com/favorites')) {
      this.addEventListener('load', () => {
        try {
          if (this.status !== 200) return;
          let b = this.response;
          if (b instanceof ArrayBuffer) b = new TextDecoder().decode(b);
          else if (b instanceof Blob) { b.text().then((t) => onData(u, t)); return; }
          else if (this.responseType === '' || this.responseType === 'text') b = this.responseText;
          onData(u, b);
        } catch (e) { log(e); }
      });
    }
    return XS.apply(this, arguments);
  };
  const F = window.fetch;
  window.fetch = function (input, init) {
    const u = typeof input === 'string' ? input : (input && input.url) || '';
    const p = F.apply(this, arguments);
    if (u.includes(ANN + '/api/v2/search') || u.includes('api.cadastre.com/favorites')) {
      try {
        const h = init && init.headers;
        const a = h && (h instanceof Headers ? h.get('authorization') : h.Authorization || h.authorization);
        if (a && u.includes(ANN)) st.auth = a;
      } catch (e) { /* rien */ }
      p.then((r) => { if (r.ok) r.clone().text().then((t) => onData(u, t)); }).catch(() => {});
    }
    return p;
  };

  /* ---------- 2. Annonces des biens localisés pas encore chargées par l'application ---------- */
  async function fetchMissing() {
    if (st.fetching || !st.auth || !st.favs.length) return;
    const ids = st.favs.filter((f) => !f.announceOutdated && f.announceId && String(f.parcelNumber || '').startsWith('56260') && !st.ads.has(f.announceId) && !st.pending.has(f.announceId)).map((f) => f.announceId);
    if (!ids.length) return;
    st.fetching = true;
    try {
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        batch.forEach((x) => st.pending.add(x));
        const r = await F.call(window, `https://${ANN}/api/v2/search/ids`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: st.auth }, body: JSON.stringify({ ids: batch }),
        });
        if (!r.ok) { st.err = `cadastre.com a refusé la lecture des annonces (${r.status}).`; break; }
        const d = await r.json();
        const items = Array.isArray(d) ? d : (d && Array.isArray(d.content) ? d.content : (d && typeof d === 'object' ? Object.values(d).find(Array.isArray) || [] : []));
        if (!st.sampleIds) st.sampleIds = items.length ? items[0] : { vide: true, forme: Array.isArray(d) ? 'liste' : Object.keys(d || {}).join(',') };
        st.idsRecus = (st.idsRecus || 0) + addAds(items, false);
        schedule();
        await new Promise((res) => setTimeout(res, 400));
      }
    } catch (e) { st.err = 'Lecture des annonces interrompue.'; log(e); }
    st.fetching = false;
    render();
  }

  /* ---------- 3. Données DVF / DPE fournies par l'extension ---------- */
  async function loadData() {
    const baseOf = () => (document.documentElement && document.documentElement.dataset.pigeBase) || '';
    for (let i = 0; i < 200 && !baseOf(); i++) await new Promise((r) => setTimeout(r, 50));
    const base = baseOf();
    if (!base) { st.err = 'Données DVF introuvables : rechargez la page.'; return; }
    const [dvf, dpe] = await Promise.all(['data/dvf.json', 'data/dpe.json'].map((p) => F.call(window, base + p).then((r) => r.json())));
    st.data = { dvf, dpe };
    schedule();
  }

  /* ---------- 4. Calcul des scores ---------- */
  let timer = null;
  function schedule() { clearTimeout(timer); timer = setTimeout(compute, 300); }
  function compute() {
    if (!st.data || !window.PigeEngine || !window.PigeAdapter) return;
    const { rows, byUrl } = window.PigeAdapter.build(st.favs, st.ads);
    if (!rows.length) { st.biens = []; st.byAd = new Map(); render(); return; }
    const res = window.PigeEngine.analyse(rows, st.data.dvf, st.data.dpe, {}, new Date());
    st.nan = res.biens.filter((b) => !Number.isFinite(b.score)).length;
    res.biens = res.biens.filter((b) => Number.isFinite(b.score));
    st.byAd = new Map();
    for (const b of res.biens) {
      b.ids = [...new Set(b.annonces.map((a) => byUrl.get(a.url)).filter(Boolean))];
      for (const id of b.ids) st.byAd.set(id, b);
    }
    st.biens = res.biens;
    render(); drawMap(); scanFiches();
  }
  const lvl = (b) => (b.etat === 'Vendu' ? 'sold' : b.score >= st.seuil ? 'hot' : b.score >= 55 ? 'mid' : 'low');
  const hot = (b) => b.score >= st.seuil && b.etat !== 'Vendu' && !(b.achat && b.achat.cat === 'Vendu (acte DVF)');

  /* ---------- 5. Carte Google Maps ---------- */
  function hookMaps() {
    const g = window.google && window.google.maps;
    if (!g || !g.Map || g.__pigeHooked) return !!(g && g.__pigeHooked);
    g.__pigeHooked = true;
    const Orig = g.Map;
    function capture(m) { if (m && m instanceof Orig && st.map !== m) { st.map = m; attachOverlay(); render(); } }
    class PigeMap extends Orig { constructor(...a) { super(...a); capture(this); } }
    try { g.Map = PigeMap; } catch (e) { /* lecture seule */ }
    // Toute lecture ou écriture d'une propriété d'une carte (zoom, centre, limites) ou d'un objet posé dessus passe par là.
    const MVC = g.MVCObject && g.MVCObject.prototype;
    if (MVC) {
      for (const k of ['get', 'set', 'setValues', 'notify']) {
        const f = MVC[k]; if (typeof f !== 'function') continue;
        MVC[k] = function (key, val) {
          if (!st.map) { if (this instanceof Orig) capture(this); else if (val instanceof Orig) capture(val); else if (val && typeof val === 'object' && val.map instanceof Orig) capture(val.map); }
          return f.apply(this, arguments);
        };
      }
    }
    for (const k of ['getBounds', 'getZoom', 'getCenter', 'setOptions', 'panTo', 'setCenter', 'setZoom', 'fitBounds', 'getProjection', 'getDiv']) {
      const f = Orig.prototype[k]; if (typeof f !== 'function') continue;
      Orig.prototype[k] = function () { if (!st.map) capture(this); return f.apply(this, arguments); };
    }
    for (const k of ['Marker', 'Polygon', 'Polyline', 'Circle', 'Rectangle', 'GroundOverlay']) {
      const C = g[k]; if (!C || !C.prototype || !C.prototype.setMap) continue;
      const sm = C.prototype.setMap;
      C.prototype.setMap = function (m) { capture(m); return sm.apply(this, arguments); };
    }
    return true;
  }
  const hookTimer = setInterval(() => { if (hookMaps()) clearInterval(hookTimer); }, 50);

  function attachOverlay() {
    const g = window.google.maps;
    if (st.overlay) st.overlay.setMap(null);
    class Pastilles extends g.OverlayView {
      onAdd() {
        this.div = document.createElement('div');
        this.div.className = 'pige-layer';
        this.getPanes().floatPane.appendChild(this.div);
        g.OverlayView.preventMapHitsAndGesturesFrom(this.div);
        this.div.addEventListener('click', (e) => {
          const el = e.target.closest('[data-pige]'); if (!el) return;
          e.stopPropagation(); select(el.dataset.pige, true);
        });
      }
      draw() { drawMap(); }
      onRemove() { if (this.div) this.div.remove(); }
    }
    st.overlay = new Pastilles();
    st.overlay.setMap(st.map);
  }
  function drawMap() {
    const o = st.overlay; if (!o || !o.div) return;
    const proj = o.getProjection(); if (!proj) return;
    const g = window.google.maps;
    const L = st.biens.filter((b) => Number.isFinite(b.lat) && Number.isFinite(b.lon)).sort((a, z) => a.score - z.score); // les meilleurs dessinés par-dessus
    o.div.innerHTML = L.map((b) => {
      const p = proj.fromLatLngToDivPixel(new g.LatLng(b.lat, b.lon));
      return `<button type="button" class="pige-pin ${lvl(b)}${st.sel === b.key ? ' sel' : ''}" data-pige="${esc(b.key)}" style="left:${Math.round(p.x)}px;top:${Math.round(p.y)}px;z-index:${b.score}" title="Score Pige ${b.score} · ${esc(b.adresse)}">${b.score}</button>`;
    }).join('');
  }

  /* ---------- 6. Pastilles sur les fiches de la liste ----------
     La liste est dessinée par Flutter dans un canvas. On active l'arbre d'accessibilité de Flutter,
     qui recrée chaque texte et chaque bouton en élément invisible positionné : on y retrouve l'adresse
     de chaque fiche, son bouton « Notes » et son étiquette d'état, et on pose la pastille dans le vide entre les deux. */
  function enableSemantics() {
    const ph = document.querySelector('flt-semantics-placeholder');
    if (ph) { ph.click(); ph.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); }
  }
  const normA = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const ETATS = /^(pas encore|prospection|en prospection|exclu|nos mandats|vendu|accord|estimation|a prospecter|a vendre|en cours)/;
  function labelOf(n) {
    const a = n.getAttribute('aria-label');
    if (a) return a;
    let t = '';
    for (const c of n.childNodes) if (c.nodeType === 3 || (c.nodeType === 1 && c.tagName !== 'FLT-SEMANTICS' && !c.querySelector('flt-semantics'))) t += c.textContent;
    return t;
  }
  let ficheLayer = null;
  st.diagFiches = {};
  function scanFiches() {
    if (!st.fiches) { if (ficheLayer) ficheLayer.innerHTML = ''; return; }
    if (!ficheLayer) { ficheLayer = document.createElement('div'); ficheLayer.className = 'pige-fiches'; document.body.appendChild(ficheLayer); }
    const host = document.querySelector('flt-semantics-host');
    const els = host ? host.querySelectorAll('*') : [];
    if (!els.length) { st.diagFiches = { noeuds: 0 }; ficheLayer.innerHTML = ''; if (!scanFiches.tries || scanFiches.tries++ < 20) { scanFiches.tries = scanFiches.tries || 1; enableSemantics(); } return; }
    const items = [];
    for (const n of els) {
      const t = normA(labelOf(n)); if (!t) continue;
      const r = n.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
      items.push({ t, r });
    }
    const notes = items.filter((x) => x.t === 'notes');
    const etats = items.filter((x) => ETATS.test(x.t) && x.t.length < 40);
    const biens = st.biens.map((b) => ({ b, k: normA(b.adresse.replace(/\s*\d{5}.*$/, '')).slice(0, 22) })).filter((x) => x.k.length >= 8);
    const out = [], used = new Set();
    let trouves = 0;
    for (const it of items) {
      if (it.r.bottom < 0 || it.r.top > innerHeight) continue;
      const m = biens.find((x) => it.t.includes(x.k)); if (!m) continue;
      trouves++;
      // le bouton « Notes » de la même fiche : à droite de l'adresse, à moins de 300 px en hauteur
      let best = null;
      for (const n of notes) { const dy = Math.abs(n.r.top - it.r.top); if (n.r.left > it.r.left && dy < 300 && (!best || dy < Math.abs(best.r.top - it.r.top))) best = n; }
      const id = m.b.key + '@' + (best ? Math.round(best.r.top) : Math.round(it.r.top));
      if (used.has(id)) continue; used.add(id);
      let x, y, cls = '';
      if (best) {
        const et = etats.filter((e) => e.r.bottom <= best.r.top && best.r.top - e.r.bottom < 320 && Math.abs((e.r.left + e.r.width / 2) - (best.r.left + best.r.width / 2)) < 160)
          .sort((a, z) => z.r.bottom - a.r.bottom)[0];
        x = best.r.left + best.r.width / 2;
        y = et ? (et.r.bottom + best.r.top) / 2 : best.r.top - 70;
        cls = ' gap';
      } else { x = it.r.left - 30; y = it.r.top + it.r.height / 2; }
      const b = m.b, E = window.PigeEngine;
      const hotCls = b.score >= st.seuil ? ' hot' : b.score >= 55 ? ' mid' : ' low';
      const sub = E.isNum(b.ecart) ? `${E.pct(b.ecart)} · ${b.verdict}` : '';
      out.push(`<button type="button" class="pige-card${cls}${hotCls}" data-pige="${esc(b.key)}" style="left:${Math.round(x)}px;top:${Math.round(y)}px" title="${esc(b.argument)}"><b>${b.score >= st.seuil ? '★ ' : ''}${b.score}</b><small>${esc(sub)}</small></button>`);
    }
    st.diagFiches = { noeuds: items.length, notes: notes.length, etats: etats.length, adressesTrouvees: trouves, exemplesTextes: items.slice(0, 25).map((x) => x.t.slice(0, 40)) };
    ficheLayer.innerHTML = out.join('');
  }
  setInterval(() => { if (st.fiches) scanFiches(); }, 400);
  let raf = 0;
  const soon = () => { if (st.fiches && !raf) raf = requestAnimationFrame(() => { raf = 0; scanFiches(); }); };
  addEventListener('wheel', () => { soon(); setTimeout(soon, 120); setTimeout(soon, 300); }, { passive: true, capture: true });
  addEventListener('pointerup', () => setTimeout(soon, 150), true);
  addEventListener('resize', soon);
  document.addEventListener('click', (e) => { const el = e.target.closest && e.target.closest('.pige-fiches [data-pige]'); if (el) { e.stopPropagation(); select(el.dataset.pige, false); } }, true);

  /* ---------- 7. Panneau ---------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let panel = null;
  function select(key, fromMap) {
    st.sel = key; st.open = true; localStorage.setItem('pige.open', '1');
    render(); drawMap();
    const b = st.biens.find((x) => x.key === key);
    if (b && !fromMap && st.map && Number.isFinite(b.lat)) { st.map.panTo({ lat: b.lat, lng: b.lon }); if (st.map.getZoom() < 18) st.map.setZoom(18); }
  }
  function detail(b) {
    const E = window.PigeEngine;
    const ecart = E.isNum(b.ecart) ? E.pct(b.ecart) : 'n/d';
    const fourchette = E.isNum(b.estimBas) ? `${E.fmtK(b.estimBas)} – ${E.fmtK(b.estimHaut)}` : 'n/d';
    const liens = b.ids.map((id, i) => `<a href="https://www.cadastre.com/annonces/${encodeURIComponent(id)}" target="_blank" rel="noopener">Voir l'annonce${b.ids.length > 1 ? ' ' + (i + 1) : ''}</a>`).join(' · ');
    return `<div class="pige-det">
      <div class="pige-kv"><span>Prix vs marché</span><b>${ecart} · ${esc(b.verdict)}</b></div>
      <div class="pige-kv"><span>Estimation DVF</span><b>${E.isNum(b.estim) ? E.fmtK(b.estim) : 'n/d'} <small>(${fourchette})</small></b></div>
      <div class="pige-kv"><span>Fiabilité</span><b>${esc(b.fiabilite)} · ${b.dvfN} ventes à ${b.dvfRayon === Infinity ? 'plus de 2 km' : b.dvfRayon + ' m'}</b></div>
      <div class="pige-kv"><span>En ligne</span><b>${b.jours} j${b.baisse >= 2 ? ` · baisse ${Math.round(b.baisse)} %` : ''} · ${b.nbSites} site${b.nbSites > 1 ? 's' : ''}</b></div>
      <div class="pige-kv"><span>État</span><b>${esc(b.etat)}</b></div>
      <p class="pige-arg">${esc(b.argument)}</p><div>${liens}</div></div>`;
  }
  function row(b, extra) {
    return `<button type="button" class="pige-row${st.sel === b.key ? ' sel' : ''}" data-k="${esc(b.key)}">
      <span class="pige-sc ${b.score >= st.seuil ? 'hot' : b.score >= 55 ? 'mid' : ''}">${b.score}</span>
      <span class="pige-ad"><b>${esc(b.adresse.replace(/\s*\d{5}\s*Vannes$/i, ''))}</b><small>${esc(b.type)} · ${window.PigeEngine.fmtK(b.prix)}${Number.isFinite(b.surf) ? ` · ${Math.round(b.surf)} m²` : ''}${extra || ''}</small></span></button>
      ${st.sel === b.key ? detail(b) : ''}`;
  }
  function render() {
    if (!document.body) return;
    if (!panel) {
      panel = document.createElement('aside');
      panel.className = 'pige-panel';
      document.body.appendChild(panel);
      panel.addEventListener('click', (e) => {
        const r = e.target.closest('.pige-row');
        if (r) { select(st.sel === r.dataset.k ? null : r.dataset.k, false); return; }
        if (e.target.closest('.pige-diag')) { copyDiag(); return; }
        if (e.target.closest('.pige-toggle')) { st.open = !st.open; localStorage.setItem('pige.open', st.open ? '1' : '0'); render(); }
      });
      panel.addEventListener('change', (e) => {
        if (e.target.id === 'pige-seuil') { st.seuil = Math.max(0, Math.min(100, +e.target.value || 80)); localStorage.setItem('pige.seuil', st.seuil); render(); drawMap(); scanFiches(); }
        if (e.target.id === 'pige-fiches') { st.fiches = e.target.checked; localStorage.setItem('pige.fiches', st.fiches ? '1' : '0'); if (st.fiches) enableSemantics(); scanFiches(); }
      });
    }
    const H = st.biens.filter(hot).sort((a, z) => z.score - a.score);
    const inList = [];
    for (const id of st.listOrder) { const b = st.byAd.get(id); if (b && !inList.includes(b)) inList.push(b); }
    const nLoc = st.favs.filter((f) => !f.announceOutdated && String(f.parcelNumber || '').startsWith('56260')).length;
    const status = !st.data ? 'Chargement des ventes DVF…' : !st.favs.length ? 'Ouvrez la carte ou la liste des annonces pour lancer l\'analyse.'
      : `${st.biens.length} biens localisés notés sur ${nLoc}${st.fetching ? ' · lecture des annonces…' : ''}${st.map ? '' : ' · carte pas encore détectée'}`;
    if (!st.open) { panel.innerHTML = `<button type="button" class="pige-toggle pige-mini">Pige <b>${H.length}</b></button>`; return; }
    panel.innerHTML = `<header><b>Pige Vannes</b><button type="button" class="pige-toggle" aria-label="Réduire">–</button></header>
      <div class="pige-st">${esc(status)}${st.err ? `<br><span class="pige-err">${esc(st.err)}</span>` : ''}</div>
      <div class="pige-opts"><label>Vert (★) à partir de <input id="pige-seuil" type="number" min="0" max="100" value="${st.seuil}"></label>
      <label><input id="pige-fiches" type="checkbox"${st.fiches ? ' checked' : ''}> Pastilles sur les fiches de la liste</label></div>
      ${inList.length ? `<h4>Dans la liste affichée (${inList.length})</h4>${inList.map((b) => row(b)).join('')}` : ''}
      <h4>Tous les biens ≥ ${st.seuil} (${H.length})</h4>
      ${H.length ? H.map((b) => row(b)).join('') : '<div class="pige-st">Aucun bien à ce score pour l\'instant.</div>'}
      <div class="pige-foot"><button type="button" class="pige-diag">Copier le diagnostic</button> <span class="pige-diag-ok"></span><br>Score de la Pige : prix vs ventes DVF voisines, ventes récentes à ce prix, ancienneté, baisse, DPE, atouts. Biens localisés de Vannes seulement.</div>`;
  }

  function copyDiag() {
    const sc = st.biens.map((b) => b.score).sort((a, z) => z - a);
    const g = window.google && window.google.maps;
    const d = {
      version: '0.4.0', favoris: st.favs.length, annonces: st.ads.size, biens: st.biens.length, sansScore: st.nan || 0,
      top: sc.slice(0, 15), auMoins80: sc.filter((x) => x >= 80).length, auMoins60: sc.filter((x) => x >= 60).length,
      exemple: st.biens.slice(0, 3).map((b) => ({ score: b.score, prix: b.prix, surf: b.surf, ecart: b.ecart, jours: b.jours, liq: b.liquidite, baisse: b.baisse, sites: b.nbSites, dpe: b.dpe })),
      connexion: !!st.auth, idsRecus: st.idsRecus || 0, erreur: st.err, carte: !!st.map, mapsVersion: g && g.version, mapsCles: g ? Object.keys(g).slice(0, 40) : null,
      fiches: st.diagFiches, annonceListe: sample(st.sampleApp), annonceIds: sample(st.sampleIds),
    };
    const t = JSON.stringify(d, null, 1);
    const ok = panel.querySelector('.pige-diag-ok');
    navigator.clipboard.writeText(t).then(() => { ok.textContent = 'Copié : collez-le à Claude.'; }, () => { console.log(t); ok.textContent = 'Copie refusée : voir la console (F12).'; });
  }

  /* ---------- démarrage ---------- */
  loadData().catch((e) => { st.err = 'Données DVF illisibles.'; log(e); render(); });
  const boot = setInterval(() => { if (document.body) { clearInterval(boot); render(); if (st.fiches) setTimeout(enableSemantics, 4000); } }, 200);
})();
