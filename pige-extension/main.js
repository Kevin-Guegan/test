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
    fiches: localStorage.getItem('pige.fiches') === '1',
    data: null, map: null, overlay: null, pending: new Set(), fetching: false, sel: null, err: '',
  };
  const log = (...a) => console.debug('[Pige]', ...a);

  /* ---------- 1. Écoute des réponses de l'application (XHR et fetch) ---------- */
  function onData(url, body) {
    let d;
    try { d = typeof body === 'string' ? JSON.parse(body) : body; } catch (e) { return; }
    if (!d) return;
    const path = url.split('?')[0];
    if (url.includes(ANN + '/api/v2/search')) {
      const items = Array.isArray(d) ? d : (Array.isArray(d.content) ? d.content : []);
      for (const a of items) if (a && a.id) st.ads.set(a.id, a);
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
        const items = Array.isArray(d) ? d : (d && Array.isArray(d.content) ? d.content : []);
        for (const a of items) if (a && a.id) st.ads.set(a.id, a);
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
    st.byAd = new Map();
    for (const b of res.biens) {
      b.ids = [...new Set(b.annonces.map((a) => byUrl.get(a.url)).filter(Boolean))];
      for (const id of b.ids) st.byAd.set(id, b);
    }
    st.biens = res.biens;
    render(); drawMap(); scanFiches();
  }
  const hot = (b) => b.score >= st.seuil && b.etat !== 'Vendu' && !(b.achat && b.achat.cat === 'Vendu (acte DVF)');

  /* ---------- 5. Carte Google Maps ---------- */
  function hookMaps() {
    const g = window.google && window.google.maps;
    if (!g || !g.Map || g.__pigeHooked) return !!(g && g.__pigeHooked);
    g.__pigeHooked = true;
    const Orig = g.Map;
    function capture(m) { if (m && m instanceof Orig && st.map !== m) { st.map = m; attachOverlay(); } }
    class PigeMap extends Orig { constructor(...a) { super(...a); capture(this); } }
    try { g.Map = PigeMap; } catch (e) { /* lecture seule */ }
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
    const L = st.biens.filter((b) => hot(b) && Number.isFinite(b.lat) && Number.isFinite(b.lon));
    o.div.innerHTML = L.map((b) => {
      const p = proj.fromLatLngToDivPixel(new g.LatLng(b.lat, b.lon));
      return `<button type="button" class="pige-pin${st.sel === b.key ? ' sel' : ''}" data-pige="${esc(b.key)}" style="left:${Math.round(p.x)}px;top:${Math.round(p.y)}px" title="Score Pige ${b.score} · ${esc(b.adresse)}">${b.score}</button>`;
    }).join('');
  }

  /* ---------- 6. Pastilles sur les fiches (optionnel) ----------
     La liste est dessinée par Flutter dans un canvas : rien à quoi s'accrocher, sauf si on active
     l'arbre d'accessibilité de Flutter, qui recrée chaque texte en élément invisible positionné. */
  function enableSemantics() {
    const ph = document.querySelector('flt-semantics-placeholder');
    if (ph) ph.click();
  }
  const normA = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  let ficheLayer = null;
  function scanFiches() {
    if (!st.fiches) { if (ficheLayer) ficheLayer.innerHTML = ''; return; }
    if (!ficheLayer) { ficheLayer = document.createElement('div'); ficheLayer.className = 'pige-fiches'; document.body.appendChild(ficheLayer); }
    const H = st.biens.filter(hot);
    if (!H.length) { ficheLayer.innerHTML = ''; return; }
    const keys = H.map((b) => ({ b, k: normA(b.adresse.replace(/\s*\d{5}.*$/, '')).slice(0, 22) })).filter((x) => x.k.length >= 8);
    const nodes = document.querySelectorAll('flt-semantics, flt-semantics span, flt-semantics [aria-label]');
    const out = [], seen = new Set();
    for (const n of nodes) {
      const t = normA((n.getAttribute && n.getAttribute('aria-label')) || (n.childElementCount ? '' : n.textContent));
      if (t.length < 8) continue;
      for (const { b, k } of keys) {
        if (!t.includes(k)) continue;
        const r = n.getBoundingClientRect();
        if (r.width < 4 || r.bottom < 0 || r.top > innerHeight) continue;
        const id = b.key + '@' + Math.round(r.top / 40);
        if (seen.has(id)) continue; seen.add(id);
        out.push(`<button type="button" class="pige-pin fiche" data-pige="${esc(b.key)}" style="left:${Math.round(r.left - 30)}px;top:${Math.round(r.top + r.height / 2)}px">${b.score}</button>`);
      }
    }
    ficheLayer.innerHTML = out.join('');
  }
  setInterval(() => { if (st.fiches) scanFiches(); }, 700);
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
      <p class="pige-arg">${esc(b.argument)}</p>${liens}</div>`;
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
        if (e.target.closest('.pige-toggle')) { st.open = !st.open; localStorage.setItem('pige.open', st.open ? '1' : '0'); render(); }
      });
      panel.addEventListener('change', (e) => {
        if (e.target.id === 'pige-seuil') { st.seuil = Math.max(0, Math.min(100, +e.target.value || 80)); localStorage.setItem('pige.seuil', st.seuil); render(); drawMap(); scanFiches(); }
        if (e.target.id === 'pige-fiches') { st.fiches = e.target.checked; localStorage.setItem('pige.fiches', st.fiches ? '1' : '0'); if (st.fiches) enableSemantics(); scanFiches(); }
      });
    }
    const H = st.biens.filter(hot).sort((a, z) => z.score - a.score);
    const inList = [];
    for (const id of st.listOrder) { const b = st.byAd.get(id); if (b && hot(b) && !inList.includes(b)) inList.push(b); }
    const nLoc = st.favs.filter((f) => !f.announceOutdated && String(f.parcelNumber || '').startsWith('56260')).length;
    const status = !st.data ? 'Chargement des ventes DVF…' : !st.favs.length ? 'Ouvrez la carte ou la liste des annonces pour lancer l\'analyse.'
      : `${st.biens.length} biens localisés notés sur ${nLoc}${st.fetching ? ' · lecture des annonces…' : ''}${st.map ? '' : ' · carte pas encore détectée'}`;
    if (!st.open) { panel.innerHTML = `<button type="button" class="pige-toggle pige-mini">Pige <b>${H.length}</b></button>`; return; }
    panel.innerHTML = `<header><b>Pige Vannes</b><button type="button" class="pige-toggle" aria-label="Réduire">–</button></header>
      <div class="pige-st">${esc(status)}${st.err ? `<br><span class="pige-err">${esc(st.err)}</span>` : ''}</div>
      <div class="pige-opts"><label>Pastille à partir de <input id="pige-seuil" type="number" min="0" max="100" value="${st.seuil}"></label>
      <label><input id="pige-fiches" type="checkbox"${st.fiches ? ' checked' : ''}> Pastilles sur les fiches (essai)</label></div>
      ${inList.length ? `<h4>Dans la liste affichée (${inList.length})</h4>${inList.map((b) => row(b)).join('')}` : ''}
      <h4>Tous les biens ≥ ${st.seuil} (${H.length})</h4>
      ${H.length ? H.map((b) => row(b)).join('') : '<div class="pige-st">Aucun bien à ce score pour l\'instant.</div>'}
      <div class="pige-foot">Score de la Pige : prix vs ventes DVF voisines, ventes récentes à ce prix, ancienneté, baisse, DPE, atouts. Biens localisés de Vannes seulement.</div>`;
  }

  /* ---------- démarrage ---------- */
  loadData().catch((e) => { st.err = 'Données DVF illisibles.'; log(e); render(); });
  const boot = setInterval(() => { if (document.body) { clearInterval(boot); render(); if (st.fiches) setTimeout(enableSemantics, 4000); } }, 200);
})();
