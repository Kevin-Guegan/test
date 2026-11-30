// Test complet en mode essai, contre `wrangler dev` (http://localhost:8787 par défaut).
// Simule exactement ce qu'Instagram envoie : webhook signé, commentaire, message, clic.
// Usage : npm run dev   (dans un terminal)   puis   npm run test:essai

import { createHmac } from "node:crypto";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const SECRET = process.env.IG_APP_SECRET || "essai-app-secret";
const VERIFY = process.env.WEBHOOK_VERIFY_TOKEN || "essai-verify-token";
const PASS = process.env.DASHBOARD_PASSWORD || "essai";
const auth = { Authorization: "Basic " + Buffer.from("moi:" + PASS).toString("base64") };

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? "✔" : "✘"} ${label}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function webhook(payload, secret = SECRET) {
  const body = JSON.stringify(payload);
  const sig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
  return fetch(`${BASE}/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sig },
    body,
  });
}

const comment = (id, user, text, media = "media_1") => ({
  object: "instagram",
  entry: [{ id: "mon_compte", time: Date.now(), changes: [{ field: "comments", value: { id, text, from: { id: user.id, username: user.name }, media: { id: media, media_product_type: "REELS" } } }] }],
});

const dashboard = async () => (await fetch(`${BASE}/dashboard`, { headers: auth })).text();

// 1. Vérification du webhook par Meta
let r = await fetch(`${BASE}/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=12345`);
check(r.status === 200 && (await r.text()) === "12345", "Meta peut vérifier le webhook");
r = await fetch(`${BASE}/webhook?hub.mode=subscribe&hub.verify_token=mauvais&hub.challenge=1`);
check(r.status === 403, "Mauvais jeton de vérification refusé");

// 2. Signature
r = await webhook(comment("c0", { id: "u0", name: "pirate" }, "GUIDE"), "faux-secret");
check(r.status === 401, "Webhook avec fausse signature refusé");

// 3. Créer un mot-clé
r = await fetch(`${BASE}/dashboard/rules`, {
  method: "POST",
  headers: auth,
  redirect: "manual",
  body: new URLSearchParams({
    keyword: "GUIDE",
    public_replies: "C'est envoyé en DM 📩|Regarde tes messages 😉",
    dm_text: "Hello ! Voici ton guide 👇",
    button_label: "Ouvrir le guide",
    link: "https://exemple.com/guide",
    followup_text: "Tu as pu l'ouvrir ? 👇",
  }),
});
check(r.status === 303, "Mot-clé GUIDE créé depuis le tableau de bord");

// 4. Commentaire avec le mot-clé
await webhook(comment("c1", { id: "u1", name: "marie" }, "Je veux le guide stp !"));
await sleep(800);
let page = await dashboard();
check(page.includes("@marie") && page.includes("envoyé"), "Commentaire « guide » → réponse publique + DM");
check(page.includes("/replies") && page.includes("/messages"), "Journal du mode essai : réponse et DM prêts, rien n'est parti");

// 5. Doublon de webhook et 2e commentaire de la même personne
await webhook(comment("c1", { id: "u1", name: "marie" }, "Je veux le guide stp !"));
await webhook(comment("c2", { id: "u1", name: "marie" }, "GUIDE"));
await sleep(800);
page = await dashboard();
check(page.includes("doublon") && (page.match(/<b>1<\/b><span>DM envoyés/) !== null), "Un seul DM par personne et par post");

// 6. Commentaire sans mot-clé, et commentaire du compte lui-même
await webhook(comment("c3", { id: "u2", name: "paul" }, "trop bien ce reel"));
await webhook(comment("c4", { id: "mon_compte", name: "moi" }, "GUIDE"));
await sleep(800);
page = await dashboard();
check(!page.includes("@paul") && !page.includes("@moi"), "Ignore les commentaires sans mot-clé et ceux du compte");

// 7. Clic sur le bouton
const token = page.match(/\/messages[^<]*?\/r\/([a-f0-9]{16})/)?.[1];
check(Boolean(token), "Le DM contient un lien suivi");
if (token) {
  r = await fetch(`${BASE}/r/${token}`, { redirect: "manual" });
  check(r.status === 302 && r.headers.get("location") === "https://exemple.com/guide", "Le bouton ouvre bien le lien");
  page = await dashboard();
  check(/<b>1<\/b><span>liens ouverts \(100 %\)/.test(page), "Le clic est compté dans le tableau de bord");
}
r = await fetch(`${BASE}/r/0000000000000000`, { redirect: "manual" });
check(r.status === 404, "Lien inconnu → 404 (pas de redirection ouverte)");

// 8. Pages exigées par Meta
check((await fetch(`${BASE}/privacy`)).status === 200, "Page de confidentialité en ligne");
check((await fetch(`${BASE}/data-deletion`)).status === 200, "Page de suppression des données en ligne");
check((await fetch(`${BASE}/dashboard`)).status === 401, "Tableau de bord protégé par mot de passe");

// 9. Relance : la personne écrit (fenêtre 24 h), le lien n'est pas ouvert
await webhook(comment("c5", { id: "u3", name: "lea" }, "guide"));
await webhook({ object: "instagram", entry: [{ id: "mon_compte", messaging: [{ sender: { id: "u3" }, recipient: { id: "mon_compte" }, timestamp: Date.now(), message: { mid: "m1", text: "merci !" } }] }] });
await sleep(800);
// 9b. Mot-clé envoyé en DM
await webhook({ object: "instagram", entry: [{ id: "mon_compte", messaging: [{ sender: { id: "u4" }, recipient: { id: "mon_compte" }, timestamp: Date.now(), message: { mid: "m2", text: "Guide" } }] }] });
await sleep(800);
page = await dashboard();
check(page.includes("Réponse au DM « Guide »"), "Mot-clé en DM → réponse avec le bouton");

// Nécessite `wrangler dev --test-scheduled --var FOLLOWUP_DELAY_HOURS:0` (fait par npm run dev:test)
r = await fetch(`${BASE}/__scheduled?cron=*/10+*+*+*+*`);
if (r.ok) {
  await sleep(1500);
  page = await dashboard();
  check(page.includes("Relance envoyée à @lea"), "Relance envoyée à qui a écrit mais pas cliqué");
  check(!page.includes("Relance envoyée à @marie"), "Pas de relance pour qui a déjà cliqué");
} else {
  console.log("(relance non testée : lance `npm run dev:test` pour l'inclure)");
}

console.log(failures ? `\n${failures} test(s) en échec` : "\nTout fonctionne en mode essai ✅");
process.exit(failures ? 1 : 0);
