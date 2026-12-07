/* Traduit les données de cadastre.com (annonces + biens localisés de « Ma prospection »)
   en lignes au format de l'export CSV de prospection, pour réutiliser tel quel le moteur de la Pige. */
(function (root) {
  'use strict';
  const ETAT = {
    UNPROSPECTED: 'Pas encore prospecté', PROSPECTING: 'Prospection en cours', NOT_FOR_SALE: 'Prospection en cours',
    EXCLUSIVE: 'Exclu chez concurrent', MANDATED: 'Nos mandats', INTER: 'Accord inter-agences',
    SEARCH: 'Accord avec propriétaire', SOLD: 'Vendu',
  };
  const TYPE = { HOUSE: 'Maison', APPT: 'Appartement', APARTMENT: 'Appartement' };
  const INSEE = '56260'; // les ventes DVF de la Pige ne couvrent que Vannes

  // Le moteur lit le DPE et « particulier » dans le texte : on les y ajoute depuis les champs de l'annonce.
  function texte(ad) {
    let t = ad.description || '';
    if (ad.energy_rating && /^[A-G]$/.test(ad.energy_rating)) t += `\nClasse énergie : ${ad.energy_rating}`;
    if (ad.kwhep_m2_an > 0) t += `\nConsommation énergie primaire : ${ad.kwhep_m2_an}`;
    if (ad.seller_type && !/AGENCY|PROMOTER|PRO/i.test(ad.seller_type)) t += '\nVendu par un particulier.';
    if (ad.parking_count > 0 && !/parking|garage|stationnement/i.test(t)) t += '\nParking.';
    return t;
  }

  // Une ligne par site qui diffuse l'annonce (comme l'export), plus une ligne au premier prix s'il a baissé.
  function rows(fav, ad) {
    const base = {
      'Code Insee': INSEE, 'Numéro de parcelle': fav.parcelNumber, 'État de prospection': ETAT[fav.state] || 'Pas encore prospecté',
      'Type de bien': TYPE[fav.type] || TYPE[ad.ad_type] || '', Adresse: fav.address || '',
      'GPS Latitude': fav.latitude, 'GPS Longitude': fav.longitude,
      'Surface habitable': ad.precise_area || ad.area || fav.livingSurface, 'Surface Terrain': ad.precise_land_area || ad.land_area || fav.fieldSurface,
      Piscine: ad.has_swimming_pool || fav.pool ? 'Oui' : 'Non', 'Nombre de pièces': ad.number_of_rooms || fav.roomNumber,
      "Description de l'annonce": texte(ad),
    };
    const prov = (ad.providers || []).filter((p) => p.url && !p.expired);
    const list = prov.length ? prov : [{ url: `https://www.cadastre.com/annonces/${ad.id}`, publication_date: ad.publication_date }];
    const out = list.map((p) => ({ ...base, Prix: ad.price, 'Date de création': p.publication_date || ad.publication_date, "Lien de l'annonce": p.url, _ad: ad.id }));
    const h = (ad.price_history || []).filter((x) => x && x.price > 0 && x.date).sort((a, z) => String(a.date).localeCompare(String(z.date)));
    if (h.length > 1 && h[0].price !== ad.price) {
      const first = list.reduce((a, p) => (String(p.publication_date) < String(a.publication_date) ? p : a), list[0]);
      out.push({ ...base, Prix: h[0].price, 'Date de création': h[0].date, "Lien de l'annonce": first.url, _ad: ad.id });
    }
    return out;
  }

  // favs : biens de « Ma prospection » ; ads : Map id -> annonce. Renvoie les lignes et l'index lien -> annonce.
  function build(favs, ads) {
    const all = [], byUrl = new Map();
    for (const f of favs) {
      if (!f || f.announceOutdated || !f.announceId || !String(f.parcelNumber || '').startsWith(INSEE)) continue;
      const ad = ads.get(f.announceId);
      if (!ad || ad.is_rent) continue;
      for (const r of rows(f, ad)) { all.push(r); byUrl.set(r["Lien de l'annonce"], ad.id); }
    }
    return { rows: all, byUrl };
  }

  const api = { build, rows, ETAT, INSEE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PigeAdapter = api;
})(typeof window !== 'undefined' ? window : globalThis);
