// Appels à l'API officielle Instagram (Instagram API with Instagram Login).
// En mode essai (DRY_RUN = "true"), rien ne part : on journalise ce qui aurait été envoyé.

import { logEvent, getSetting, setSetting } from "./db.js";

const isDryRun = (env) => String(env.DRY_RUN).toLowerCase() === "true";

export async function getAccessToken(env) {
  return (await getSetting(env, "access_token")) || env.IG_ACCESS_TOKEN || "";
}

async function graph(env, method, path, { params = {}, body } = {}) {
  const version = env.GRAPH_VERSION || "v23.0";
  // Connexion unifiée (recommandée par Meta) : graph.facebook.com.
  // Ancienne connexion Instagram : graph.instagram.com.
  const host = env.GRAPH_HOST || "graph.facebook.com";
  const url = new URL(`https://${host}/${version}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  if (isDryRun(env)) {
    await logEvent(env, "essai", `${method} /${path} ${JSON.stringify(body ?? params)}`);
    return { ok: true, dryRun: true, data: { id: `essai_${crypto.randomUUID().slice(0, 8)}` } };
  }

  const token = await getAccessToken(env);
  if (!token) throw new Error("IG_ACCESS_TOKEN manquant");
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Instagram ${method} /${path} : ${msg}`);
  }
  return { ok: true, data };
}

// Lecture simple du profil pour vérifier le jeton (fonctionne aussi en mode essai).
export async function checkConnection(env) {
  const token = await getAccessToken(env);
  if (!token) return { ok: false, message: "IG_ACCESS_TOKEN manquant" };
  const host = env.GRAPH_HOST || "graph.facebook.com";
  const version = env.GRAPH_VERSION || "v23.0";
  const id = env.IG_USER_ID || "me";
  const url = new URL(`https://${host}/${version}/${id}`);
  url.searchParams.set("fields", "id,username,name");
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, message: data?.error?.message || `HTTP ${res.status}` };
  return { ok: true, message: `Connecté à @${data.username || data.name || data.id}` };
}

// Réponse publique sous le commentaire.
export function replyToComment(env, commentId, message) {
  return graph(env, "POST", `${commentId}/replies`, { params: { message } });
}

// Avec la connexion unifiée, les DM partent de l'ID du compte Instagram pro.
const messagesPath = (env) => `${env.IG_USER_ID || "me"}/messages`;

function buttonMessage(text, buttonLabel, url) {
  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "button",
        text: text.slice(0, 640),
        buttons: [{ type: "web_url", url, title: buttonLabel.slice(0, 20) }],
      },
    },
  };
}

async function sendWithFallback(env, recipient, text, buttonLabel, url) {
  try {
    return await graph(env, "POST", messagesPath(env), {
      body: { recipient, message: buttonMessage(text, buttonLabel, url) },
    });
  } catch (err) {
    // Si le modèle à bouton est refusé, on envoie le lien en texte simple.
    await logEvent(env, "fallback", `Bouton refusé (${err.message}), envoi en texte`);
    return graph(env, "POST", messagesPath(env), {
      body: { recipient, message: { text: `${text}\n\n${url}`.slice(0, 1000) } },
    });
  }
}

// Message privé en réponse à un commentaire (1 seul autorisé, dans les 7 jours).
export function privateReply(env, commentId, text, buttonLabel, url) {
  return sendWithFallback(env, { comment_id: commentId }, text, buttonLabel, url);
}

// Message classique (uniquement si la personne a écrit dans les dernières 24 h).
export function sendMessage(env, igUserId, text, buttonLabel, url) {
  return sendWithFallback(env, { id: igUserId }, text, buttonLabel, url);
}

// Le jeton longue durée expire au bout de 60 jours : on le renouvelle chaque semaine.
// (Inutile avec la connexion unifiée : le jeton utilisateur système n'expire jamais.)
export async function refreshTokenIfNeeded(env) {
  if (isDryRun(env)) return;
  if ((env.GRAPH_HOST || "graph.facebook.com") !== "graph.instagram.com") return;
  const last = Number((await getSetting(env, "token_refreshed_at")) || 0);
  const week = 7 * 24 * 3600 * 1000;
  if (Date.now() - last < week) return;
  const token = await getAccessToken(env);
  if (!token) return;
  const url = new URL("https://graph.instagram.com/refresh_access_token");
  url.searchParams.set("grant_type", "ig_refresh_token");
  url.searchParams.set("access_token", token);
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.access_token) {
    await setSetting(env, "access_token", data.access_token);
    await setSetting(env, "token_refreshed_at", String(Date.now()));
    await logEvent(env, "token", "Jeton Instagram renouvelé");
  } else {
    await logEvent(env, "erreur", `Renouvellement du jeton échoué : ${data?.error?.message || res.status}`);
  }
}
