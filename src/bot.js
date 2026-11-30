// Logique du bot : commentaire -> réponse publique -> DM avec bouton -> relance.

import { logEvent, now, recordSend, sendsLastHour, getSetting } from "./db.js";
import { replyToComment, privateReply, sendMessage, refreshTokenIfNeeded } from "./instagram.js";

const DAY = 24 * 3600 * 1000;
const PRIVATE_REPLY_WINDOW = 7 * DAY; // règle Instagram : DM dans les 7 jours suivant le commentaire
const MESSAGING_WINDOW = 24 * 3600 * 1000 - 30 * 60 * 1000; // 24 h, avec 30 min de marge

export function normalize(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

// Le mot-clé doit apparaître comme un mot entier ("guide", "GUIDE !", "le guide stp").
export function matchesKeyword(text, keyword) {
  const t = normalize(text);
  const k = normalize(keyword);
  if (!k) return false;
  const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u").test(t);
}

export async function findRule(env, mediaId, text) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM rules WHERE active = 1 ORDER BY (media_id IS NOT NULL AND media_id != '') DESC, id ASC"
  ).all();
  return (
    results.find(
      (r) => (!r.media_id || r.media_id === mediaId) && matchesKeyword(text, r.keyword)
    ) || null
  );
}

function pick(variants) {
  const list = String(variants || "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list[Math.floor(Math.random() * list.length)] : "";
}

async function publicUrl(env) {
  const base = env.PUBLIC_URL || (await getSetting(env, "origin")) || "";
  return base.replace(/\/$/, "");
}

// Point d'entrée : un nouveau commentaire reçu par le webhook (ou simulé).
export async function handleComment(env, { commentId, fromId, username, mediaId, text, ownId }) {
  if (!commentId || !fromId) return { status: "ignored", reason: "payload incomplet" };
  if (ownId && fromId === ownId) return { status: "ignored", reason: "commentaire du compte lui-même" };

  const rule = await findRule(env, mediaId, text);
  if (!rule) return { status: "ignored", reason: "aucun mot-clé" };

  await env.DB.prepare(
    `INSERT INTO contacts (ig_user_id, username, first_seen_at) VALUES (?, ?, ?)
     ON CONFLICT(ig_user_id) DO UPDATE SET username = COALESCE(excluded.username, contacts.username)`
  )
    .bind(fromId, username || null, now())
    .run();

  // Instagram renvoie parfois le même webhook : on ne traite chaque commentaire qu'une fois.
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO comments (comment_id, ig_user_id, username, media_id, text, rule_id, received_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')`
  )
    .bind(commentId, fromId, username || null, mediaId || null, text || "", rule.id, now())
    .run();
  if (!inserted.meta.changes) return { status: "ignored", reason: "déjà traité" };

  // Un seul DM par personne et par post : évite le spam si elle commente plusieurs fois.
  const already = await env.DB.prepare(
    "SELECT 1 FROM comments WHERE ig_user_id = ? AND media_id IS ? AND dm_at IS NOT NULL LIMIT 1"
  )
    .bind(fromId, mediaId || null)
    .first();
  if (already) {
    await setStatus(env, commentId, "duplicate");
    return { status: "duplicate" };
  }

  const limit = Number(env.RATE_LIMIT_PER_HOUR || 700);
  if ((await sendsLastHour(env)) >= limit) {
    await logEvent(env, "file", `Limite horaire atteinte, commentaire ${commentId} mis en file d'attente`);
    return { status: "queued" };
  }

  return processComment(env, commentId);
}

async function setStatus(env, commentId, status, error = null) {
  await env.DB.prepare("UPDATE comments SET status = ?, error = ? WHERE comment_id = ?")
    .bind(status, error, commentId)
    .run();
}

export async function processComment(env, commentId) {
  const c = await env.DB.prepare("SELECT * FROM comments WHERE comment_id = ?").bind(commentId).first();
  if (!c || c.status !== "queued") return { status: c?.status || "absent" };
  const rule = await env.DB.prepare("SELECT * FROM rules WHERE id = ?").bind(c.rule_id).first();
  if (!rule) {
    await setStatus(env, commentId, "error", "règle supprimée");
    return { status: "error" };
  }
  if (now() - c.received_at > PRIVATE_REPLY_WINDOW) {
    await setStatus(env, commentId, "expired", "plus de 7 jours");
    return { status: "expired" };
  }

  // 1. Réponse publique (non bloquante si elle échoue).
  const reply = pick(rule.public_replies);
  if (reply && !c.public_reply_at) {
    try {
      await replyToComment(env, commentId, reply);
      await recordSend(env, "public_reply");
      await env.DB.prepare("UPDATE comments SET public_reply_at = ? WHERE comment_id = ?")
        .bind(now(), commentId)
        .run();
    } catch (err) {
      await logEvent(env, "erreur", `Réponse publique ${commentId} : ${err.message}`);
    }
  }

  // 2. DM avec un bouton vers un lien suivi (pour compter les clics).
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const trackedUrl = `${await publicUrl(env)}/r/${token}`;
  try {
    await privateReply(env, commentId, rule.dm_text, rule.button_label, trackedUrl);
    await recordSend(env, "private_reply");
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO links (token, comment_id, ig_user_id, rule_id, url, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(token, commentId, c.ig_user_id, rule.id, rule.link, now()),
      env.DB.prepare("UPDATE comments SET status = 'done', dm_at = ?, error = NULL WHERE comment_id = ?").bind(
        now(),
        commentId
      ),
    ]);
    await logEvent(env, "dm", `DM envoyé à @${c.username || c.ig_user_id} (mot-clé « ${rule.keyword} »)`);
    return { status: "done", token };
  } catch (err) {
    await setStatus(env, commentId, "error", err.message);
    await logEvent(env, "erreur", `DM ${commentId} : ${err.message}`);
    return { status: "error", error: err.message };
  }
}

// La personne nous a écrit : la fenêtre de 24 h est ouverte (permet la relance).
export async function handleIncomingMessage(env, { fromId, isEcho, text, mid }) {
  if (!fromId || isEcho) return;
  // Demande de suppression des données (annoncée sur /data-deletion).
  if (normalize(text) === "supprimer") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM links WHERE ig_user_id = ?").bind(fromId),
      env.DB.prepare("DELETE FROM comments WHERE ig_user_id = ?").bind(fromId),
      env.DB.prepare("DELETE FROM contacts WHERE ig_user_id = ?").bind(fromId),
    ]);
    await logEvent(env, "suppression", `Données supprimées pour ${fromId}`);
    return;
  }
  await env.DB.prepare(
    `INSERT INTO contacts (ig_user_id, first_seen_at, last_user_message_at) VALUES (?, ?, ?)
     ON CONFLICT(ig_user_id) DO UPDATE SET last_user_message_at = excluded.last_user_message_at`
  )
    .bind(fromId, now(), now())
    .run();

  // Mot-clé envoyé en DM : on répond avec le même message et le même bouton.
  // (Autorisé par Instagram : la personne a écrit en premier, fenêtre de 24 h ouverte.)
  if (!text) return;
  const rule = await findRule(env, null, text);
  if (!rule) return;
  const id = `dm_${mid || crypto.randomUUID()}`;
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO comments (comment_id, ig_user_id, media_id, text, rule_id, received_at, status)
     VALUES (?, ?, 'DM', ?, ?, ?, 'queued')`
  )
    .bind(id, fromId, text, rule.id, now())
    .run();
  if (!inserted.meta.changes) return; // webhook en double
  if ((await sendsLastHour(env)) >= Number(env.RATE_LIMIT_PER_HOUR || 700)) {
    await setStatus(env, id, "error", "limite horaire atteinte");
    return;
  }
  const token = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  try {
    await sendMessage(env, fromId, rule.dm_text, rule.button_label, `${await publicUrl(env)}/r/${token}`);
    await recordSend(env, "dm_reply");
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO links (token, comment_id, ig_user_id, rule_id, url, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(token, id, fromId, rule.id, rule.link, now()),
      env.DB.prepare("UPDATE comments SET status = 'done', dm_at = ? WHERE comment_id = ?").bind(now(), id),
    ]);
    await logEvent(env, "dm", `Réponse au DM « ${text} » (mot-clé « ${rule.keyword} »)`);
  } catch (err) {
    await setStatus(env, id, "error", err.message);
    await logEvent(env, "erreur", `Réponse au DM : ${err.message}`);
  }
}

// Clic sur le bouton : on compte puis on redirige vers le vrai lien.
export async function handleClick(env, token) {
  const link = await env.DB.prepare("SELECT url FROM links WHERE token = ?").bind(token).first();
  if (!link) return null;
  await env.DB.prepare(
    "UPDATE links SET clicks = clicks + 1, clicked_at = COALESCE(clicked_at, ?) WHERE token = ?"
  )
    .bind(now(), token)
    .run();
  return link.url;
}

// Tâche planifiée : file d'attente, relances, jeton, ménage.
export async function runScheduled(env) {
  const limit = Number(env.RATE_LIMIT_PER_HOUR || 700);

  // 1. File d'attente (commentaires reçus pendant un pic).
  const { results: queued } = await env.DB.prepare(
    "SELECT comment_id FROM comments WHERE status = 'queued' ORDER BY received_at ASC LIMIT 100"
  ).all();
  for (const q of queued) {
    if ((await sendsLastHour(env)) >= limit) break;
    await processComment(env, q.comment_id);
  }

  // 2. Relances : lien pas ouvert, règle avec relance, et fenêtre de 24 h ouverte
  //    (Instagram n'autorise un 2e message que si la personne a écrit entre-temps).
  const delay = Number(env.FOLLOWUP_DELAY_HOURS || 4) * 3600 * 1000;
  const { results: due } = await env.DB.prepare(
    `SELECT l.token, l.ig_user_id, r.followup_text, r.button_label, c.username
       FROM links l
       JOIN rules r ON r.id = l.rule_id
       JOIN contacts c ON c.ig_user_id = l.ig_user_id
      WHERE l.clicked_at IS NULL AND l.followup_at IS NULL
        AND l.created_at < ?
        AND r.followup_text IS NOT NULL AND r.followup_text != ''
        AND c.last_user_message_at IS NOT NULL AND c.last_user_message_at > ?
      LIMIT 100`
  )
    .bind(now() - delay, now() - MESSAGING_WINDOW)
    .all();
  const base = await publicUrl(env);
  for (const f of due) {
    if ((await sendsLastHour(env)) >= limit) break;
    try {
      await sendMessage(env, f.ig_user_id, f.followup_text, f.button_label, `${base}/r/${f.token}`);
      await recordSend(env, "followup");
      await logEvent(env, "relance", `Relance envoyée à @${f.username || f.ig_user_id}`);
    } catch (err) {
      await logEvent(env, "erreur", `Relance ${f.ig_user_id} : ${err.message}`);
    }
    // Marquée dans tous les cas : jamais plus d'une relance par personne.
    await env.DB.prepare("UPDATE links SET followup_at = ? WHERE token = ?").bind(now(), f.token).run();
  }

  // 3. Commentaires bloqués depuis plus de 7 jours.
  await env.DB.prepare(
    "UPDATE comments SET status = 'expired', error = 'plus de 7 jours' WHERE status = 'queued' AND received_at < ?"
  )
    .bind(now() - PRIVATE_REPLY_WINDOW)
    .run();

  // 4. Jeton Instagram + ménage.
  await refreshTokenIfNeeded(env);
  await env.DB.prepare("DELETE FROM sends WHERE at < ?").bind(now() - 2 * DAY).run();
  await env.DB.prepare("DELETE FROM events WHERE at < ?").bind(now() - 30 * DAY).run();
}
