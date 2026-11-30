// Pages publiques demandées par Meta pour passer l'appli en « Live ».

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function layout(title, body) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
:root{--bg:#fafafa;--card:#fff;--ink:#1a1a1a;--muted:#666;--line:#e5e5e5;--accent:#6b4eff;--warn:#fff4d6;--ok:#1a7f4b;--err:#b42318}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--card:#1d1d1d;--ink:#eee;--muted:#9a9a9a;--line:#333;--warn:#3a3016}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px}h1{font-size:24px;margin:0 0 16px}h2{font-size:17px;margin:28px 0 10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.stat b{display:block;font-size:26px}.stat span{color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
.scroll{overflow-x:auto}.muted{color:var(--muted)}.banner{background:var(--warn);padding:10px 14px;border-radius:8px;margin-bottom:16px}
input,textarea{width:100%;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit}
label{display:block;font-size:13px;margin:8px 0 4px;color:var(--muted)}
button{background:var(--accent);color:#fff;border:0;border-radius:6px;padding:8px 14px;font:inherit;cursor:pointer;margin-top:10px}
button.link{background:none;color:var(--err);padding:0;margin:0}.ok{color:var(--ok)}.err{color:var(--err)}
form.inline{display:inline}
</style></head><body><main>${body}</main></body></html>`;
}

const html = (s) => new Response(s, { headers: { "Content-Type": "text/html; charset=utf-8" } });

export function privacyPage(env) {
  const name = esc(env.OWNER_NAME || "Le propriétaire du compte");
  const email = esc(env.CONTACT_EMAIL || "");
  return html(
    layout(
      "Politique de confidentialité",
      `<h1>Politique de confidentialité</h1><div class="card">
<p>Ce service est un outil de réponse automatique aux commentaires Instagram, exploité par ${name}.</p>
<p><b>Données collectées :</b> identifiant et nom d'utilisateur Instagram, texte du commentaire, date des messages échangés et clics sur les liens envoyés.</p>
<p><b>Utilisation :</b> uniquement pour envoyer le lien demandé en commentaire, éviter les doublons et mesurer les clics. Aucune donnée n'est vendue ni partagée avec des tiers.</p>
<p><b>Hébergement :</b> Cloudflare (base de données D1). Les journaux techniques sont effacés au bout de 30 jours.</p>
<p><b>Suppression :</b> voir la page <a href="/data-deletion">suppression des données</a>${email ? ` ou écrire à <a href="mailto:${email}">${email}</a>` : ""}.</p>
</div>`
    )
  );
}

export function deletionPage(env) {
  const email = esc(env.CONTACT_EMAIL || "");
  return html(
    layout(
      "Suppression des données",
      `<h1>Suppression de vos données</h1><div class="card">
<p>Pour supprimer toutes les données vous concernant, envoyez un message privé au compte Instagram avec le mot « SUPPRIMER »${
        email ? `, ou écrivez à <a href="mailto:${email}">${email}</a>` : ""
      } en indiquant votre nom d'utilisateur Instagram.</p>
<p>La suppression est effectuée sous 30 jours.</p></div>`
    )
  );
}
