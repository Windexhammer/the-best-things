import nouns from "../../public/nouns.json";

export const VALID_IDS = new Set(nouns.map((n) => n.id));
export const NOUNS = nouns;
export const K = 24; // Elo K-factor for the shared ranking

// A word is pruned once it has at least PRUNE_MIN prune votes and at least
// one prune vote for every PRUNE_RATIO times it has been voted on.
export const PRUNE_MIN = 5;
export const PRUNE_RATIO = 3;

// Reject anything that isn't a small JSON body. Requiring application/json
// forces a CORS preflight, which fails, so other sites can't vote for visitors.
export function badRequest(request) {
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return json({ error: "expected application/json" }, { status: 415 });
  }
  if (Number(request.headers.get("content-length") || 0) > 1024) {
    return json({ error: "too big" }, { status: 413 });
  }
  return null;
}

// "Today" for the daily game is the date in Sydney.
export function sydneyDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(date);
}

export function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json; charset=utf-8", ...(init.headers || {}) },
  });
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Limits per IP. The IP is never stored: only a salted hash per time bucket.
export const LIMITS = [
  { name: "m", seconds: 60, max: 40 },
  { name: "d", seconds: 86400, max: 3000 },
];

// IPv6 users often get a whole /64 and can rotate addresses inside it, so
// rate limits apply to the /64 prefix rather than the single address.
export function clientKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  if (!ip.includes(":")) return ip;
  let parts = ip.split("::");
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(":") : [];
  const full = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
  return full.slice(0, 4).map((h) => h.toLowerCase().replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

async function bump(env, request, name, seconds) {
  const ip = clientKey(request);
  const salt = env.RATE_SALT || "the-best-things";
  const now = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(now / seconds);
  const key = name.split("|")[0] + ":" + (await sha256(`${salt}|${ip}|${name}|${bucket}`)).slice(0, 32);
  const row = await env.DB.prepare(
    `INSERT INTO rate (key, n, expires) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET n = n + 1 RETURNING n`
  ).bind(key, (bucket + 1) * seconds).first();
  return { n: row.n, retryAfter: (bucket + 1) * seconds - now };
}

// True the first time this IP votes on this pair today; repeats are ignored
// so nobody can pump one matchup.
// True the first time this IP does `what` within the window.
export async function firstTime(env, request, what, seconds) {
  const { n } = await bump(env, request, what, seconds);
  return n === 1;
}

export async function firstPairVoteToday(env, request, lo, hi) {
  const { n } = await bump(env, request, `p|${lo}|${hi}`, 86400);
  return n === 1;
}

export async function rateLimit(env, request) {
  const now = Math.floor(Date.now() / 1000);
  for (const lim of LIMITS) {
    const { n, retryAfter } = await bump(env, request, lim.name, lim.seconds);
    if (n > lim.max) return { ok: false, retryAfter };
  }
  // Occasionally sweep expired rows so the table stays small.
  if (Math.random() < 0.01) {
    await env.DB.prepare("DELETE FROM rate WHERE expires < ?1").bind(now).run();
  }
  return { ok: true };
}
