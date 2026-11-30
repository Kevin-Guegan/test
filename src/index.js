// Mon ManyChat : point d'entrée du Worker Cloudflare.
//   GET  /webhook          vérification par Meta
//   POST /webhook          commentaires et messages Instagram
//   GET  /r/:token         lien suivi (compte le clic puis redirige)
//   /dashboard             tableau de bord (mot de passe)
//   GET  /privacy          page de confidentialité (exigée par Meta)
//   GET  /data-deletion    instructions de suppression des données

import { handleComment, handleIncomingMessage, handleClick, runScheduled } from "./bot.js";
import { logEvent, setSetting, getSetting } from "./db.js";
import { handleDashboard } from "./dashboard.js";
import { privacyPage, deletionPage } from "./pages.js";

async function verifySignature(env, raw, header) {
  if (!env.IG_APP_SECRET) return String(env.DRY_RUN).toLowerCase() === "true";
  if (!header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.IG_APP_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const expected = header.slice(7);
  if (expected.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function processWebhook(env, payload) {
  for (const entry of payload.entry || []) {
    const ownId = entry.id ? String(entry.id) : undefined;

    for (const change of entry.changes || []) {
      if (change.field !== "comments" && change.field !== "live_comments") continue;
      const v = change.value || {};
      const res = await handleComment(env, {
        commentId: v.id,
        fromId: v.from?.id ? String(v.from.id) : undefined,
        username: v.from?.username,
        mediaId: v.media?.id ? String(v.media.id) : undefined,
        text: v.text,
        ownId,
      });
      if (res.status !== "ignored") await logEvent(env, "commentaire", `@${v.from?.username} « ${v.text} » → ${res.status}`);
    }

    for (const m of entry.messaging || []) {
      await handleIncomingMessage(env, {
        fromId: m.sender?.id ? String(m.sender.id) : undefined,
        text: m.message?.text,
        mid: m.message?.mid,
        isEcho: Boolean(m.message?.is_echo) || (ownId && String(m.sender?.id) === ownId),
      });
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // Mémorise l'adresse publique pour construire les liens suivis.
    if (!env.PUBLIC_URL && url.protocol === "https:") {
      ctx.waitUntil(
        getSetting(env, "origin").then((o) => (o !== url.origin ? setSetting(env, "origin", url.origin) : null))
      );
    }

    if (path === "/webhook" && request.method === "GET") {
      const ok =
        url.searchParams.get("hub.mode") === "subscribe" &&
        env.WEBHOOK_VERIFY_TOKEN &&
        url.searchParams.get("hub.verify_token") === env.WEBHOOK_VERIFY_TOKEN;
      return ok
        ? new Response(url.searchParams.get("hub.challenge") || "", { status: 200 })
        : new Response("Forbidden", { status: 403 });
    }

    if (path === "/webhook" && request.method === "POST") {
      const raw = await request.text();
      if (!(await verifySignature(env, raw, request.headers.get("X-Hub-Signature-256")))) {
        ctx.waitUntil(logEvent(env, "erreur", "Webhook refusé : signature invalide (vérifie IG_APP_SECRET)"));
        return new Response("Bad signature", { status: 401 });
      }
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        return new Response("Bad JSON", { status: 400 });
      }
      const fields = (payload.entry || []).flatMap((e) => [
        ...(e.changes || []).map((c) => c.field),
        ...(e.messaging || []).map(() => "messaging"),
      ]);
      ctx.waitUntil(logEvent(env, "webhook", `Reçu de Meta : ${fields.join(", ") || "vide"}`));
      // Meta attend une réponse rapide : on traite en arrière-plan.
      ctx.waitUntil(processWebhook(env, payload).catch((e) => logEvent(env, "erreur", `Webhook : ${e.message}`)));
      return new Response("EVENT_RECEIVED", { status: 200 });
    }

    const click = path.match(/^\/r\/([a-f0-9]{16})$/);
    if (click && request.method === "GET") {
      const target = await handleClick(env, click[1]);
      return target ? Response.redirect(target, 302) : new Response("Lien introuvable", { status: 404 });
    }

    if (path === "/privacy") return privacyPage(env);
    if (path === "/data-deletion") return deletionPage(env);
    if (path === "/dashboard" || path.startsWith("/dashboard/")) return handleDashboard(request, env, path);
    if (path === "/") return Response.redirect(`${url.origin}/dashboard`, 302);

    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env).catch((e) => logEvent(env, "erreur", `Cron : ${e.message}`)));
  },
};
