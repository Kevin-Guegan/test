// Tableau de bord : statistiques, règles (mots-clés), derniers commentaires, journal.
// Protégé par mot de passe (DASHBOARD_PASSWORD), identifiant au choix.

import { layout, esc } from "./pages.js";
import { handleComment, processComment } from "./bot.js";
import { now, logEvent } from "./db.js";
import { checkConnection } from "./instagram.js";

const html = (s, status = 200) => new Response(s, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
const fmt = (ms) =>
  ms ? new Date(ms).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" }) : "";

function authorized(request, env) {
  const h = request.headers.get("Authorization") || "";
  if (!h.startsWith("Basic ")) return false;
  try {
    const [, pass] = atob(h.slice(6)).split(/:(.*)/s);
    return pass === env.DASHBOARD_PASSWORD;
  } catch {
    return false;
  }
}

export async function handleDashboard(request, env, path) {
  if (!env.DASHBOARD_PASSWORD) {
    return html(layout("Tableau de bord", "<h1>Tableau de bord</h1><p>Définis d'abord le secret DASHBOARD_PASSWORD.</p>"), 503);
  }
  if (!authorized(request, env)) {
    return new Response("Mot de passe requis", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Mon ManyChat", charset="UTF-8"' },
    });
  }

  if (request.method === "POST") {
    // Bloque les formulaires envoyés depuis un autre site.
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });
    const form = await request.formData().catch(() => new FormData());
    const back = Response.redirect(new URL("/dashboard", request.url).toString(), 303);

    if (path === "/dashboard/rules") {
      const link = String(form.get("link") || "").trim();
      if (!/^https?:\/\//i.test(link)) return html(layout("Erreur", "<p>Le lien doit commencer par https://</p>"), 400);
      await env.DB.prepare(
        `INSERT INTO rules (keyword, media_id, public_replies, dm_text, button_label, link, followup_text, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
        .bind(
          String(form.get("keyword") || "").trim(),
          String(form.get("media_id") || "").trim() || null,
          String(form.get("public_replies") || "").trim(),
          String(form.get("dm_text") || "").trim(),
          String(form.get("button_label") || "Ouvrir le lien").trim(),
          link,
          String(form.get("followup_text") || "").trim() || null,
          now()
        )
        .run();
      return back;
    }
    if (path === "/dashboard/rules/toggle") {
      await env.DB.prepare("UPDATE rules SET active = 1 - active WHERE id = ?").bind(Number(form.get("id"))).run();
      return back;
    }
    if (path === "/dashboard/rules/delete") {
      await env.DB.prepare("DELETE FROM rules WHERE id = ?").bind(Number(form.get("id"))).run();
      return back;
    }
    if (path === "/dashboard/retry") {
      await env.DB.prepare("UPDATE comments SET status = 'queued', error = NULL WHERE comment_id = ? AND status = 'error'")
        .bind(String(form.get("comment_id")))
        .run();
      await processComment(env, String(form.get("comment_id")));
      return back;
    }
    if (path === "/dashboard/check") {
      const r = await checkConnection(env);
      await logEvent(env, r.ok ? "connexion" : "erreur", r.ok ? r.message : `Connexion Instagram : ${r.message}`);
      return back;
    }
    if (path === "/dashboard/simulate") {
      if (String(env.DRY_RUN).toLowerCase() !== "true") {
        return html(layout("Erreur", "<p>La simulation n'est disponible qu'en mode essai.</p>"), 400);
      }
      const id = `essai_${crypto.randomUUID().slice(0, 8)}`;
      await handleComment(env, {
        commentId: id,
        fromId: `essai_user_${String(form.get("username") || "testeur")}`,
        username: String(form.get("username") || "testeur"),
        mediaId: String(form.get("media_id") || "").trim() || "essai_media",
        text: String(form.get("text") || ""),
      });
      return back;
    }
    return new Response("Not found", { status: 404 });
  }

  return html(await renderDashboard(env));
}

async function renderDashboard(env) {
  const DB = env.DB;
  const one = async (sql, ...b) => (await DB.prepare(sql).bind(...b).first())?.n ?? 0;
  const [comments, dms, clicked, followups, queued, errors] = await Promise.all([
    one("SELECT COUNT(*) AS n FROM comments"),
    one("SELECT COUNT(*) AS n FROM comments WHERE dm_at IS NOT NULL"),
    one("SELECT COUNT(*) AS n FROM links WHERE clicked_at IS NOT NULL"),
    one("SELECT COUNT(*) AS n FROM links WHERE followup_at IS NOT NULL"),
    one("SELECT COUNT(*) AS n FROM comments WHERE status = 'queued'"),
    one("SELECT COUNT(*) AS n FROM comments WHERE status = 'error'"),
  ]);
  const rate = dms ? Math.round((clicked / dms) * 100) : 0;

  const { results: rules } = await DB.prepare(
    `SELECT r.*, (SELECT COUNT(*) FROM comments c WHERE c.rule_id = r.id) AS n_comments,
            (SELECT COUNT(*) FROM links l WHERE l.rule_id = r.id AND l.clicked_at IS NOT NULL) AS n_clicks
       FROM rules r ORDER BY r.id DESC`
  ).all();
  const { results: recent } = await DB.prepare(
    `SELECT c.*, r.keyword, l.clicks FROM comments c
       LEFT JOIN rules r ON r.id = c.rule_id LEFT JOIN links l ON l.comment_id = c.comment_id
      ORDER BY c.received_at DESC LIMIT 50`
  ).all();
  const { results: events } = await DB.prepare("SELECT * FROM events ORDER BY id DESC LIMIT 40").all();

  const dry = String(env.DRY_RUN).toLowerCase() === "true";
  const statusLabel = {
    done: '<span class="ok">envoyé</span>',
    queued: "en file",
    duplicate: '<span class="muted">doublon</span>',
    expired: '<span class="muted">expiré</span>',
    error: '<span class="err">erreur</span>',
  };

  return layout(
    "Mon ManyChat",
    `<h1>Mon ManyChat</h1>
${
  dry
    ? `<div class="banner"><b>Mode essai</b> : rien n'est envoyé à Instagram. Passe <code>DRY_RUN = "false"</code> dans wrangler.toml quand tout est prêt.</div>`
    : ""
}
<div class="grid">
  <div class="card stat"><b>${comments}</b><span>commentaires détectés</span></div>
  <div class="card stat"><b>${dms}</b><span>DM envoyés</span></div>
  <div class="card stat"><b>${clicked}</b><span>liens ouverts (${rate} %)</span></div>
  <div class="card stat"><b>${followups}</b><span>relances</span></div>
  <div class="card stat"><b>${queued}</b><span>en file d'attente</span></div>
  <div class="card stat"><b>${errors}</b><span>erreurs</span></div>
</div>

<form method="post" action="/dashboard/check"><button>Vérifier la connexion Instagram</button></form>

<h2>Mots-clés</h2>
<div class="card scroll"><table><tr><th>Mot-clé</th><th>Post</th><th>DM</th><th>Lien</th><th>Comment.</th><th>Clics</th><th></th></tr>
${
  rules
    .map(
      (r) => `<tr><td><b>${esc(r.keyword)}</b>${r.active ? "" : ' <span class="muted">(en pause)</span>'}</td>
<td class="muted">${esc(r.media_id || "tous")}</td><td>${esc(r.dm_text)}<br><span class="muted">[${esc(r.button_label)}]${
        r.followup_text ? " · relance" : ""
      }</span></td>
<td><a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.link)}</a></td><td>${r.n_comments}</td><td>${r.n_clicks}</td>
<td><form class="inline" method="post" action="/dashboard/rules/toggle"><input type="hidden" name="id" value="${r.id}"><button class="link" style="color:inherit">${
        r.active ? "pause" : "activer"
      }</button></form>
 · <form class="inline" method="post" action="/dashboard/rules/delete" onsubmit="return confirm('Supprimer ce mot-clé ?')"><input type="hidden" name="id" value="${r.id}"><button class="link">supprimer</button></form></td></tr>`
    )
    .join("") || '<tr><td colspan="7" class="muted">Aucun mot-clé pour l\'instant.</td></tr>'
}</table></div>

<details class="card"><summary><b>Ajouter un mot-clé</b></summary>
<form method="post" action="/dashboard/rules">
<label>Mot-clé (ex. GUIDE)</label><input name="keyword" required maxlength="50">
<label>ID du post/reel (vide = tous)</label><input name="media_id">
<label>Réponses publiques (plusieurs variantes séparées par |)</label>
<input name="public_replies" value="C'est envoyé en DM 📩|Regarde tes messages 😉|Je viens de t'envoyer le lien en privé !">
<label>Texte du DM</label><textarea name="dm_text" rows="3" required>Hello ! Comme promis, voici ton lien 👇</textarea>
<label>Texte du bouton (20 caractères max)</label><input name="button_label" value="Ouvrir le lien" maxlength="20" required>
<label>Lien</label><input name="link" type="url" placeholder="https://..." required>
<label>Relance si le lien n'est pas ouvert (vide = pas de relance)</label>
<textarea name="followup_text" rows="2">Tu as pu jeter un œil ? Le lien est toujours là 👇</textarea>
<button>Ajouter</button></form></details>

${
  dry
    ? `<details class="card"><summary><b>Simuler un commentaire (mode essai)</b></summary>
<form method="post" action="/dashboard/simulate">
<label>Pseudo</label><input name="username" value="testeur">
<label>Commentaire</label><input name="text" value="GUIDE" required>
<label>ID du post (optionnel)</label><input name="media_id">
<button>Simuler</button></form></details>`
    : ""
}

<h2>Derniers commentaires</h2>
<div class="card scroll"><table><tr><th>Date</th><th>Compte</th><th>Commentaire</th><th>Mot-clé</th><th>Statut</th><th>Clics</th></tr>
${
  recent
    .map(
      (c) => `<tr><td>${fmt(c.received_at)}</td><td>@${esc(c.username || c.ig_user_id)}</td><td>${esc(c.text)}</td>
<td>${esc(c.keyword || "")}</td><td>${statusLabel[c.status] || esc(c.status)}${
        c.error ? `<br><span class="muted">${esc(c.error)}</span>` : ""
      }${
        c.status === "error"
          ? `<form class="inline" method="post" action="/dashboard/retry"><input type="hidden" name="comment_id" value="${esc(c.comment_id)}"> <button class="link" style="color:inherit">réessayer</button></form>`
          : ""
      }</td><td>${c.clicks ?? ""}</td></tr>`
    )
    .join("") || '<tr><td colspan="6" class="muted">Rien pour l\'instant.</td></tr>'
}</table></div>

<h2>Journal</h2>
<div class="card scroll"><table>${
      events
        .map((e) => `<tr><td style="white-space:nowrap">${fmt(e.at)}</td><td>${esc(e.kind)}</td><td>${esc(e.detail)}</td></tr>`)
        .join("") || '<tr><td class="muted">Vide.</td></tr>'
    }</table></div>`
  );
}
