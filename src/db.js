// Petits utilitaires autour de la base D1.

export const now = () => Date.now();

export async function logEvent(env, kind, detail) {
  await env.DB.prepare("INSERT INTO events (at, kind, detail) VALUES (?, ?, ?)")
    .bind(now(), kind, String(detail).slice(0, 2000))
    .run();
}

export async function getSetting(env, key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}

export async function setSetting(env, key, value) {
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  )
    .bind(key, value)
    .run();
}

export async function recordSend(env, kind) {
  await env.DB.prepare("INSERT INTO sends (kind, at) VALUES (?, ?)").bind(kind, now()).run();
}

export async function sendsLastHour(env) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM sends WHERE at > ?")
    .bind(now() - 3600 * 1000)
    .first();
  return row ? row.n : 0;
}
