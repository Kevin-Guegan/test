/* Moteur d'analyse de la pige : regroupe les annonces en biens, compare aux ventes DVF,
   rattache le DPE ADEME, détecte les achats depuis 2022, calcule le score et l'argument d'appel. */
(function (root) {
  'use strict';
  const DAY = 86400000;
  const isNum = (x) => typeof x === 'number' && !Number.isNaN(x);
  const median = (a) => quantile(a, 0.5);
  function quantile(arr, q) {
    const a = arr.filter(isNum).slice().sort((x, y) => x - y);
    if (!a.length) return NaN;
    const pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return a[lo] + (a[hi] - a[lo]) * (pos - lo);
  }
  function hav(la1, lo1, la2, lo2) {
    const r = Math.PI / 180, dla = (la2 - la1) * r, dlo = (lo2 - lo1) * r;
    const a = Math.sin(dla / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dlo / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.sqrt(a));
  }
  const num = (v) => {
    if (v === null || v === undefined || v === '') return NaN;
    const n = Number(String(v).replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : NaN;
  };
  const parseDate = (s) => new Date(String(s).replace(' ', 'T').replace(/\.\d+$/, ''));

  /* ---------- Adresses (identique au rapprochement Python) ---------- */
  const ABBR = [[/\bav\b/g, 'avenue'], [/\bbd\b/g, 'boulevard'], [/\bimp\b/g, 'impasse'], [/\bpl\b/g, 'place'], [/\bche\b/g, 'chemin'], [/\brte\b/g, 'route'],
    [/\bst\b/g, 'saint'], [/\bste\b/g, 'sainte'], [/\bsq\b/g, 'square'], [/\ball\b/g, 'allee']];
  function norm(s) {
    s = String(s).normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase();
    s = s.replace(/56000|vannes|,/g, ' ').replace(/[^a-z0-9 ]/g, ' ');
    for (const [k, v] of ABBR) s = s.replace(k, v);
    s = s.replace(/\b(de|du|des|la|le|les|l|d)\b/g, ' ');
    return s.split(/\s+/).filter(Boolean).join(' ');
  }
  function splitAdr(s) {
    const m = s.match(/^(\d+)\s*(bis|ter|quater|[a-d])?\s+(.*)$/);
    return m ? [m[1], m[2] || '', m[3]] : ['', '', s];
  }

  /* ---------- DPE lu dans les annonces ---------- */
  function epClass(ep) {
    const t = [70, 110, 180, 250, 330, 420];
    for (let i = 0; i < t.length; i++) if (ep < t[i]) return 'ABCDEF'[i];
    return 'G';
  }
  function dpeFromDesc(t) {
    t = String(t || '');
    const ms = [...t.matchAll(/(?:classe|[ée]tiquette)\s*(?:[ée]nerg[ée]tique|[ée]nergie|dpe)?\s*:?\s*\(?([A-G])\b/gi), ...t.matchAll(/\bDPE\s*(?:class[ée]\s*)?:?\s*\(?([A-G])\b/g)];
    let letter = null;
    for (const m of ms) {
      const pre = t.slice(Math.max(0, m.index - 60), m.index);
      if (!/atteindre|passer|viser|objectif|pourr|gagner|vers une|apr[eè]s travaux/i.test(pre)) { letter = m[1].toUpperCase(); break; }
    }
    const m2 = t.match(/Consommation [ée]nergie primaire\s*:\s*([\d.,]+)/i);
    const ep = m2 ? num(m2[1]) : NaN;
    if (!letter && isNum(ep) && ep > 0) letter = epClass(ep);
    return { letter, ep };
  }

  /* ---------- Caractéristiques lues dans le texte ---------- */
  const NUMW = { une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8 };
  function feats(t, type) {
    t = String(t || '');
    const nums = [];
    for (const m of t.matchAll(/\b(\d{1,2}|une|deux|trois|quatre|cinq|six|sept|huit)\s+(?:belles?\s+|grandes?\s+|vraies?\s+|spacieuses?\s+|v[ée]ritables?\s+)?chambres?\b/gi)) {
      const pre = t.slice(Math.max(0, m.index - 12), m.index).toLowerCase();
      if (pre.includes('dont')) continue;
      const v = NUMW[m[1].toLowerCase()] || parseInt(m[1], 10);
      if (v >= 1 && v <= 9) nums.push(v);
    }
    return {
      chambres: nums.length ? Math.max(...nums) : NaN,
      plainPied: type === 'Maison' && /plain[- ]?pied|plein[- ]?pied|(?:chambre|suite)(?: parentale)?\s+(?:au|en)\s+(?:rez|rdc)|rez-de-chauss[ée]e\s*:[^.]{0,120}chambre|rdc\s*:[^.]{0,120}chambre/i.test(t),
      garage: /(?<!pas de )(?<!sans )(?<!possibilit[ée] de )(?<!possibilit[ée] d.)\bgarages?\b|\bbox\b/i.test(t),
      parking: /parking|stationnement|place de parc/i.test(t),
    };
  }


  /* ---------- Agences / conseillers cités dans les annonces ---------- */
  const BRANDS = ['SAFTI', 'IAD', 'Capifrance', 'Optimhome', 'Propriétés Privées', 'Century 21', 'Orpi', 'Laforêt', 'Guy Hoquet', 'Stéphane Plaza', 'Square Habitat', 'Nestenn',
    'BSK', 'Efficity', 'Sextant', 'Barnes', 'Sotheby', 'Engel & Völkers', 'Coldwell Banker', 'Kretz', 'Blot', 'Kairos Patrimoine', 'Agence Treize', 'Le Rouzic', 'Cimm', 'Megagence', 'Immo sur place', 'Lux Residence'];
  const normTxt = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');
  const STOP = /^(l'|la |le |les |de |du |des |une? |votre |notre |cette |immobili|agence$|vannes$)/i;
  function extractAgences(t) {
    t = String(t || '');
    const found = new Map();
    const add = (name) => {
      name = name.replace(/\s+/g, ' ').replace(/[\s,.;:()-]+$/, '').trim();
      if (name.length < 3 || name.length > 40 || STOP.test(name) || /^\d/.test(name)) return;
      const k = normTxt(name);
      if (![...found.keys()].some((x) => x.includes(k) || k.includes(x))) found.set(k, name);
    };
    const nt = normTxt(t);
    for (const b of BRANDS) if (new RegExp('\\b' + normTxt(b).replace(/[.*+?^${}()|[\]\\&]/g, '\\$&') + '\\b').test(nt)) add(b);
    for (const m of t.matchAll(/propos[ée]e? par\s+(?:l'agence\s+|votre agence\s+)?([A-ZÀ-Ý][\wÀ-ÿ'’&-]+(?: [A-ZÀ-Ý][\wÀ-ÿ'’&-]+){0,3})/g)) add(m[1]);
    for (const m of t.matchAll(/\b([A-ZÀ-Ý][\wÀ-ÿ'’&-]+(?: [A-ZÀ-Ý][\wÀ-ÿ'’&-]+){0,2}) Immobili[eè]re?\b/g)) add(m[1] + ' Immobilier');
    for (const m of t.matchAll(/\b[Aa]gence ([A-ZÀ-Ý][\wÀ-ÿ'’&-]+(?: [A-ZÀ-Ý][\wÀ-ÿ'’&-]+){0,2})/g)) add('Agence ' + m[1]);
    for (const m of t.matchAll(/(?:[Vv]otre (?:conseill[eè]re?|agent|contact)(?: [\wÀ-ÿ]+){0,3}\s*:?\s*)([A-ZÀ-Ý][a-zà-ÿ'’-]+ [A-ZÀ-Ý][A-Za-zÀ-ÿ'’-]+)/g)) add(m[1]);
    return [...found.values()].slice(0, 6);
  }
  const SITE = { 'leboncoin.fr': 'Leboncoin', 'logic-immo.com': 'Logic-Immo', 'ouestfrance-immo.com': 'Ouest-France Immo', 'seloger.com': 'SeLoger', 'bellesdemeures.com': 'Belles Demeures',
    'bienici.com': "Bien'ici", 'lux-residence.com': 'Lux-Résidence', 'immobilier.notaires.fr': 'Notaires.fr', 'immonot.com': 'Immonot', 'safti.fr': 'Safti', 'paruvendu.fr': 'ParuVendu',
    'pap.fr': 'PAP', 'green-acres.fr': 'Green-Acres', 'iadfrance.fr': 'IAD' };
  const siteOf = (u) => { const m = String(u || '').match(/https?:\/\/(?:www\.)?([^/]+)/); return m ? m[1] : ''; };

  const EFF = { Maison: { A: .12, B: .12, C: .03, D: -.02, E: -.10, F: -.12, G: -.16 }, Appartement: { A: .15, B: .15, C: .025, D: -.015, E: -.10, F: -.10, G: -.12 } };
  const DPE_PTS = { A: 5, B: 5, C: 3, D: 1, E: -2, F: -5, G: -8 };
  const ETAT_RANK = ['Vendu', 'Nos mandats', 'Accord avec propriétaire', 'Accord inter-agences', 'Exclu chez concurrent', 'Prospection en cours', 'Pas encore prospecté'];
  const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const fmtK = (x) => x < 1e6 ? `${Math.round(x / 1000).toLocaleString('fr-FR')} k€` : `${(x / 1e6).toFixed(2).replace('.', ',')} M€`;
  const fmtN = (x) => Math.round(x).toLocaleString('fr-FR');
  const pct = (x) => `${x >= 0 ? '+' : ''}${Math.round(x)} %`;
  const dfr = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  const moisAn = (d) => `${MOIS[d.getMonth()]} ${d.getFullYear()}`;

  function verdictOf(e) {
    if (!isNum(e)) return 'n/a';
    if (e <= -10) return 'Sous le marché';
    if (e <= 7) return 'Au prix';
    if (e <= 20) return 'Un peu cher';
    return 'Pas au prix';
  }

  /* ---------- Lecture des lignes du CSV ---------- */
  const COLS = { insee: 'Code Insee', parcelle: 'Numéro de parcelle', etat: 'État de prospection', type: 'Type de bien', adresse: 'Adresse', lat: 'GPS Latitude', lon: 'GPS Longitude',
    prix: 'Prix', surf: 'Surface habitable', terrain: 'Surface Terrain', piscine: 'Piscine', pieces: 'Nombre de pièces', date: 'Date de création', lien: "Lien de l'annonce", desc: "Description de l'annonce" };
  function checkColumns(fields) {
    const miss = Object.values(COLS).filter((c) => c !== COLS.insee && !fields.includes(c));
    return miss;
  }
  function readRows(rows) {
    const out = [];
    for (const r of rows) {
      const type = (r[COLS.type] || '').trim();
      if (type !== 'Maison' && type !== 'Appartement') continue;
      const prix = num(r[COLS.prix]);
      if (!(prix > 0)) continue;
      let surf = num(r[COLS.surf]);
      if (surf < 15) surf = NaN;
      out.push({ parcelle: (r[COLS.parcelle] || '').trim(), etat: (r[COLS.etat] || '').trim(), type, adresse: (r[COLS.adresse] || '').trim(),
        lat: num(r[COLS.lat]), lon: num(r[COLS.lon]), prix, surf, terrain: num(r[COLS.terrain]), piscine: String(r[COLS.piscine] || '').toLowerCase() === 'oui',
        pieces: num(r[COLS.pieces]), date: parseDate(r[COLS.date]), lien: (r[COLS.lien] || '').trim(), desc: r[COLS.desc] || '', site: siteOf(r[COLS.lien]) });
    }
    return out;
  }

  /* ---------- Analyse complète ---------- */
  function analyse(rows, DVF, DPE, LIENS, today) {
    today = today || new Date();
    const ann = readRows(rows);
    // 1. regroupement des annonces d'un même bien
    ann.sort((a, b) => (a.parcelle < b.parcelle ? -1 : a.parcelle > b.parcelle ? 1 : 0) || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
      ((isNum(a.surf) ? a.surf : Infinity) - (isNum(b.surf) ? b.surf : Infinity)));
    const groups = [];
    let last = null;
    for (const r of ann) {
      const key = r.parcelle + '|' + r.type;
      const thr = (s) => (r.type === 'Maison' ? Math.max(10, .2 * s) : Math.max(3, .05 * s));
      if (!last || key !== last.key || (isNum(r.surf) && isNum(last.surf) && Math.abs(r.surf - last.surf) > thr(last.surf))) groups.push([]);
      groups[groups.length - 1].push(r);
      last = { key, surf: isNum(r.surf) ? r.surf : (last && key === last.key ? last.surf : NaN) };
    }
    // textes regroupés par parcelle + type (DPE annonce, caractéristiques)
    const txt = new Map();
    for (const r of ann) {
      const k = r.parcelle + '|' + r.type;
      if (!txt.has(k)) txt.set(k, []);
      txt.get(k).push(r.desc);
    }
    // index DVF / DPE
    const dvfOne = DVF;
    const comps = DVF.filter((x) => x.c === 1 && isNum(x.pm));
    const recent = comps.filter((x) => x.d >= '2025-01-01');
    const dpeIdx = new Map();
    for (const x of DPE) { const k = x.t + '|' + x.k; if (!dpeIdx.has(k)) dpeIdx.set(k, []); dpeIdx.get(k).push(x); }
    const byParcel = new Map();
    for (const x of dvfOne) { if (!byParcel.has(x.p)) byParcel.set(x.p, []); byParcel.get(x.p).push(x); }
    const dead = new Set(LIENS.dead || []), alive = new Set(LIENS.alive || []);

    const biens = groups.map((g) => {
      g.sort((a, b) => a.date - b.date);
      const cur = g[g.length - 1];
      const etats = new Set(g.map((x) => x.etat));
      const etat = ETAT_RANK.find((e) => etats.has(e)) || cur.etat || 'Pas encore prospecté';
      const surfs = g.map((x) => x.surf).filter(isNum);
      const texts = (txt.get(cur.parcelle + '|' + cur.type) || []).join(' ');
      const b = {
        parcelle: cur.parcelle, type: cur.type, adresse: cur.adresse, lat: cur.lat, lon: cur.lon,
        prix: Math.min(...g.map((x) => x.prix)), prixMax: Math.max(...g.map((x) => x.prix)), prixPremier: g[0].prix, prixDernier: cur.prix,
        surf: surfs.length ? median(surfs) : NaN, terrain: Math.max(...g.map((x) => (isNum(x.terrain) ? x.terrain : -Infinity))),
        piscine: g.some((x) => x.piscine), pieces: Math.max(...g.map((x) => (isNum(x.pieces) ? x.pieces : -Infinity))),
        premiere: g[0].date, derniere: cur.date, nbAnnonces: g.length, nbSites: new Set(g.map((x) => x.site)).size, etat, etats: [...etats],
        particulier: g.some((x) => x.site === 'pap.fr' || /particulier|sans frais d.agence|pas d.agence/i.test(x.desc)),
        travaux: g.some((x) => /travaux|rénover|renover|à rafraîchir|a rafraichir|rafraîchissement|à moderniser|potentiel/i.test(x.desc)),
        vueMer: g.some((x) => /vue mer|vue sur le golfe|vue golfe|pieds dans l.eau|bord de mer|front de mer|vue sur la mer|accès direct/i.test(x.desc)),
        annonces: g.map((x) => ({ date: x.date, site: x.site, url: x.lien, prix: x.prix })), texte: texts,
      };
      if (!isFinite(b.terrain)) b.terrain = NaN;
      if (!isFinite(b.pieces)) b.pieces = NaN;
      b.key = (b.parcelle + '-' + b.type[0] + (b.type === 'Appartement' ? '-' + Math.round(isNum(b.surf) ? b.surf : 0) : '')).replace(/[^A-Za-z0-9-]/g, '');
      b.jours = Math.floor((today - b.premiere) / DAY);
      b.baisse = b.prixDernier < b.prixPremier ? (b.prixPremier - b.prixDernier) / b.prixPremier * 100 : 0;

      // 2. comparables DVF
      const s = isNum(b.surf) ? b.surf : 140;
      const pool = comps.filter((x) => x.t === b.type[0]).map((x) => ({ x, dist: hav(b.lat, b.lon, x.la, x.lo) }));
      let cc = [], rad = null;
      for (const [r, tol] of [[500, .35], [800, .4], [1200, .45], [2000, .5], [Infinity, .5]]) {
        cc = pool.filter((o) => o.dist <= r && o.x.s >= s * (1 - tol) && o.x.s <= s * (1 + tol));
        if (b.type === 'Maison' && b.terrain > 1 && cc.length >= 15) {
          const ct = cc.filter((o) => isNum(o.x.te) && o.x.te >= b.terrain * .4 && o.x.te <= b.terrain * 2.5);
          if (ct.length >= 8) cc = ct;
        }
        rad = r;
        if (cc.length >= 8) break;
      }
      const pm = cc.map((o) => o.x.pm);
      b.dvfPm2 = median(pm); b.dvfQ1 = quantile(pm, .25); b.dvfQ3 = quantile(pm, .75); b.dvfN = cc.length; b.dvfRayon = rad;
      b.annoncePm2 = b.prix / b.surf;

      // 3. DPE
      const lets = [], eps = [];
      for (const t of (txt.get(cur.parcelle + '|' + cur.type) || [])) { const r = dpeFromDesc(t); if (r.letter) lets.push(r.letter); if (isNum(r.ep)) eps.push(r.ep); }
      if (lets.length) { const cnt = {}; lets.forEach((l) => { cnt[l] = (cnt[l] || 0) + 1; }); const mx = Math.max(...Object.values(cnt)); b.dpeAnnonce = Object.keys(cnt).filter((l) => cnt[l] === mx).sort()[0]; } else b.dpeAnnonce = null;
      const epA = eps.length ? Math.max(...eps) : NaN;
      const [n0, s0, r0] = splitAdr(norm(b.adresse));
      // même rue + même numéro, tous suffixes
      // même rue + même numéro, tous suffixes
      let c = DPE_BY_NUM(dpeIdx, b.type[0], n0, r0);
      if (s0 && c.some((x) => x.suf === s0)) c = c.filter((x) => x.suf === s0);
      b.dpeAdeme = null; b.matchDpe = null;
      if (c.length) {
        let pick = null;
        if (isNum(epA)) { const e = c.filter((x) => isNum(x.ep) && Math.abs(x.ep - epA) <= 2).sort((a, z) => (a.d < z.d ? -1 : 1)); if (e.length) { pick = e[e.length - 1]; b.matchDpe = 'exact'; } }
        if (!pick && isNum(b.surf)) {
          const e = c.filter((x) => isNum(x.s) && Math.abs(x.s - b.surf) / b.surf <= .15).map((x) => ({ x, ds: Math.abs(x.s - b.surf) / b.surf }))
            .sort((a, z) => a.ds - z.ds || (a.x.d > z.x.d ? -1 : a.x.d < z.x.d ? 1 : 0));
          if (e.length) { pick = e[0].x; b.matchDpe = 'adresse'; }
        }
        if (!pick && !isNum(b.surf) && b.type === 'Maison' && new Set(c.map((x) => Math.round(x.s))).size === 1) { pick = c.slice().sort((a, z) => (a.d < z.d ? -1 : 1)).pop(); b.matchDpe = 'adresse'; }
        if (pick) { b.dpeAdeme = pick.e; b.gesAdeme = pick.g; b.epAdeme = pick.ep; b.dateDpe = pick.d; b.numDpe = pick.n; b.construction = pick.a; }
      }
      b.dpe = b.dpeAdeme || b.dpeAnnonce || null;
      b.sourceDpe = b.dpeAdeme ? (b.matchDpe === 'exact' ? 'ADEME (conso identique à l\'annonce)' : 'ADEME (adresse + surface)') : (b.dpeAnnonce ? 'Annonce' : '');
      b.dpeIncoherent = !!(b.dpeAdeme && b.dpeAnnonce && b.dpeAdeme !== b.dpeAnnonce);
      b.passoire = b.dpe === 'F' || b.dpe === 'G';
      b.effetDpe = b.dpe ? (EFF[b.type][b.dpe] || 0) * 100 : 0;

      // 4. estimation, verdict
      const mult = (1 + b.effetDpe / 100) * (b.piscine ? 1.04 : 1) * 1.05;
      b.estim = b.dvfPm2 * b.surf * mult; b.estimBas = b.dvfQ1 * b.surf * mult; b.estimHaut = b.dvfQ3 * b.surf * mult;
      b.ecart = (b.prix / b.estim - 1) * 100;
      b.verdict = verdictOf(b.ecart);
      b.liquidite = recent.filter((x) => x.t === b.type[0] && x.v * 1.05 >= b.prix * .85 && x.v * 1.05 <= b.prix * 1.15).length;

      // 5. caractéristiques
      const f = feats(texts, b.type);
      b.chambres = isNum(f.chambres) ? f.chambres : (b.pieces > 1 ? b.pieces - 1 : NaN);
      b.chambresEstimees = !isNum(f.chambres) && isNum(b.chambres);
      b.plainPied = f.plainPied; b.garage = f.garage; b.parking = f.parking;
      b.agences = extractAgences(texts); b.texteNorm = normTxt(texts);

      // 6. achat depuis 2022
      b.achat = null;
      const sales = (byParcel.get(b.parcelle) || []).filter((x) => x.t === b.type[0] && x.v > 0 && isNum(b.surf) && isNum(x.s) && Math.abs(x.s - b.surf) <= b.surf * (b.type === 'Maison' ? .15 : .05));
      if (sales.length) {
        const x = sales.sort((a, z) => (a.d < z.d ? -1 : 1))[sales.length - 1];
        const pv = (b.prix / x.v - 1) * 100;
        const dx = new Date(x.d + 'T00:00:00');
        let cat;
        if (dx >= new Date(b.premiere - 60 * DAY)) cat = 'Vendu (acte DVF)';
        else if (b.type === 'Appartement') cat = 'À vérifier (copro)';
        else if (pv <= 2) cat = 'Revend sans plus-value';
        else if (pv <= 10) cat = 'Plus-value modérée';
        else cat = 'Plus-value forte';
        b.achat = { date: dx, prix: x.v, pv, cat };
      }

      // 7. fiabilité
      let pts = 0;
      pts += b.dvfN >= 20 ? 2 : (b.dvfN >= 12 ? 1 : 0);
      pts += b.dvfRayon === 500 ? 2 : (b.dvfRayon === 800 ? 1 : 0);
      pts += b.dpe ? 1 : 0;
      pts -= b.vueMer ? 2 : 0;
      pts -= b.prix > 1.2e6 ? 2 : (b.prix > 900e3 ? 1 : 0);
      pts -= isNum(b.surf) ? 0 : 1;
      pts -= (b.dvfQ3 - b.dvfQ1) / b.dvfPm2 > .45 ? 1 : 0;
      b.fiabilite = pts >= 4 ? 'Haute' : (pts >= 2 ? 'Moyenne' : 'Faible');

      // 8. statut pige
      b.statut = ['Vendu', 'Nos mandats', 'Accord avec propriétaire'].includes(etat) ? 'Déjà traité' : (etat === 'Exclu chez concurrent' ? 'Exclu concurrent' : 'À piger');
      if (b.achat && b.achat.cat === 'Vendu (acte DVF)') b.statut = 'Déjà traité';
      b.monMandat = ['Nos mandats', 'Accord avec propriétaire'].includes(etat);

      // 9. liens
      const L = b.annonces.map((a) => ({ ...a, label: SITE[a.site] || a.site, st: dead.has(a.url) ? 'morte' : (alive.has(a.url) ? 'en ligne' : '?') }));
      b.liensMorts = L.filter((a) => a.st === 'morte').length;
      b.liens = L.filter((a) => a.st !== 'morte').sort((a, z) => ((a.st !== 'en ligne') - (z.st !== 'en ligne')) || (z.date - a.date));

      // 10. ventes proches (2025-2026)
      b.ventesProches = recent.filter((x) => x.t === b.type[0] && x.s >= s * .75 && x.s <= s * 1.25)
        .map((x) => ({ ...x, dist: hav(b.lat, b.lon, x.la, x.lo) })).filter((x) => x.dist <= 1000)
        .sort((a, z) => (a.d < z.d ? 1 : -1)).slice(0, 6);
      return b;
    });

    // score
    const lmax = quantile(biens.map((b) => b.liquidite), .95) || 1;
    for (const b of biens) {
      let s = 0;
      const e = isNum(b.ecart) ? b.ecart : 15;
      s += 40 * Math.min(Math.max((25 - e) / 35, 0), 1);
      s += 20 * Math.min(b.liquidite / lmax, 1);
      const j = b.jours;
      s += 15 * (j <= 45 ? 1 : Math.max(0, 1 - (j - 45) / 180));
      s += Math.min((b.baisse >= 2 ? 8 : 0) + (b.nbSites >= 3 ? 4 : 0) + (b.particulier ? 3 : 0), 15);
      let p = 0;
      if (isNum(b.surf) && b.surf >= 70 && b.surf <= 170) p += 2;
      if (b.type === 'Maison') {
        if (b.terrain >= 250 && b.terrain <= 1200) p += 1;
        if (b.chambres >= 3) p += 2;
        if (b.plainPied) p += 3;
        if (b.garage) p += 1;
      } else { p += 2; if (b.garage || b.parking) p += 1; }
      p += b.dpe ? DPE_PTS[b.dpe] || 0 : 0;
      s += Math.min(Math.max(p, -8), 10);
      b.score = Math.round(Math.max(s, 0));
      b.argument = argument(b, today);
    }
    biens.sort((a, z) => z.score - a.score);
    const dates = ann.map((r) => r.date).filter((d) => !isNaN(d));
    return { biens, nbAnnonces: ann.length, exportDate: dates.length ? new Date(Math.max(...dates)) : null };
  }

  // index DPE par type + numéro + rue (tous suffixes)
  function DPE_BY_NUM(idx, t, n, rue) {
    if (!idx._byNum) {
      idx._byNum = new Map();
      for (const [k, arr] of idx) {
        if (k === '_byNum') continue;
        const [tt, nn, ss, rr] = k.split('|');
        const kk = tt + '|' + nn + '|' + rr;
        if (!idx._byNum.has(kk)) idx._byNum.set(kk, []);
        for (const x of arr) idx._byNum.get(kk).push({ ...x, suf: ss });
      }
    }
    return idx._byNum.get(t + '|' + n + '|' + rue) || [];
  }

  function argument(b, today) {
    const a = [];
    const e = b.ecart, j = b.jours, fiable = b.fiabilite !== 'Faible';
    if (b.achat && b.achat.cat === 'Vendu (acte DVF)') return `Vente actée chez le notaire le ${dfr(b.achat.date)} à ${fmtK(b.achat.prix)} : retirer de la pige.`;
    if (b.achat && b.achat.cat === 'Revend sans plus-value') a.push(`Acheté ${fmtK(b.achat.prix)} en ${moisAn(b.achat.date)}, remis en vente sans plus-value : vendeur probablement contraint et pressé. Angle : vendre vite au bon prix, pas de promesse de surprix.`);
    else if (b.achat && b.achat.cat === 'Plus-value forte') a.push(`Acheté ${fmtK(b.achat.prix)} en ${moisAn(b.achat.date)}, demande ${pct(b.achat.pv)} alors que le marché vannetais a reculé d'environ 2 % depuis. Angle : avis de valeur chiffré.`);
    if (b.dpeIncoherent) a.push(`DPE annoncé ${b.dpeAnnonce} mais ${b.dpeAdeme} à l'ADEME : risque au compromis, argument de sérieux face à l'agence en place.`);
    if (b.passoire) a.push(`DPE ${b.dpe} : les acheteurs à crédit se raréfient. Angle : chiffrage des travaux ou cible investisseurs/marchands.`);
    else if (b.dpe === 'A' || b.dpe === 'B') a.push(`DPE ${b.dpe} : vaut 12 à 16 % de plus que la moyenne à Vannes, atout à mettre en avant.`);
    if (b.vueMer && e > 7) a.push('Bien atypique (vue mer/prestige) : ne pas attaquer sur le prix, parler diffusion et clientèle.');
    else if (b.verdict === 'Pas au prix' && fiable) {
      if (j > 120) a.push(`En ligne depuis ${j} jours à ${pct(e)} au-dessus des ventes du secteur (${fmtN(b.annoncePm2)} €/m² contre ${fmtN(b.dvfPm2 * 1.05)} €/m²). Angle : avis de valeur DVF et plan de baisse.`);
      else a.push(`Prix ${pct(e)} au-dessus du marché : risque de stagner. Angle : avis de valeur avant que l'annonce ne s'use.`);
    } else if (b.verdict === 'Un peu cher' && fiable) a.push(`Légèrement au-dessus du marché (${pct(e)}) : une baisse de 5 à 10 % le rendrait très vendable.`);
    else if (b.verdict === 'Sous le marché' && e <= -15) {
      if (j <= 60) a.push(`Prix nettement sous le marché (${pct(e)}) : soit travaux ou défaut, soit vraie affaire qui partira très vite. Lire l'annonce puis appeler tout de suite.`);
      else a.push(`Prix nettement sous le marché (${pct(e)}) mais en ligne depuis ${j} jours : il y a sûrement un défaut (travaux, nuisance, surface erronée). Angle : comprendre ce qui bloque.`);
    } else if (b.verdict === 'Au prix' || b.verdict === 'Sous le marché') {
      if (j <= 60) a.push(`Bien placé (${pct(e)} vs marché) et récent : va partir vite, appeler maintenant (mandat simple ou co-exclusivité).`);
      else if (j > 150) a.push(`Prix cohérent (${pct(e)}) mais toujours en ligne après ${j} jours : problème de présentation, de diffusion ou défaut caché. Angle : photos, visite virtuelle, diffusion.`);
      else a.push(`Prix cohérent (${pct(e)} vs marché) : vendable rapidement avec une bonne diffusion.`);
    }
    if (b.baisse >= 2) a.push(`Déjà baissé de ${Math.round(b.baisse)} % : vendeur ouvert à la discussion.`);
    if (b.nbSites >= 3) a.push(`Diffusé sur ${b.nbSites} sites, plusieurs agences probables : place à prendre.`);
    if (b.etat === 'Exclu chez concurrent') {
      const fin = new Date(b.premiere.getTime() + 90 * DAY);
      a.push(fin < today ? `Exclusivité concurrente probablement échue depuis le ${dfr(fin)} (3 mois habituels) : rappeler maintenant.` : `Sous exclusivité concurrente : rappeler vers le ${dfr(fin)} (fin des 3 mois habituels).`);
    }
    if (b.particulier) a.push('Vendu par un particulier.');
    return a.length ? a.slice(0, 3).join(' ') : "Pas d'angle particulier.";
  }

  const api = { normTxt, extractAgences, analyse, checkColumns, norm, splitAdr, fmtK, fmtN, pct, dfr, moisAn, isNum };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PigeEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
