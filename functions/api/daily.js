import { json, badRequest, rateLimit, firstTime, sydneyDay, NOUNS } from "./_lib.js";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SIZE = 10;
const COMMON = 3000; // 6 words from the 3,000 most common nouns, 4 from the rest

function seededRandom(text) {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

async function pickWords(env, day) {
  const { results } = await env.DB.prepare("SELECT id FROM items WHERE pruned = 1").all();
  const pruned = new Set(results.map((r) => r.id));
  const rand = seededRandom("the-best-things|" + day);
  const ids = NOUNS.map((n) => n.id).filter((id) => !pruned.has(id));
  const common = ids.slice(0, COMMON);
  const rest = ids.slice(COMMON);
  const chosen = new Set();
  const take = (arr, n) => {
    while (n > 0 && arr.length) {
      const id = arr[Math.floor(rand() * arr.length)];
      if (!chosen.has(id)) { chosen.add(id); n--; }
    }
  };
  take(common, 6);
  take(rest, SIZE - chosen.size);
  return [...chosen];
}

// The day's words. Created the first time anyone asks for today.
async function getDay(env, day, create) {
  const row = await env.DB.prepare("SELECT ids, submissions FROM days WHERE day = ?1").bind(day).first();
  if (row) return { ids: JSON.parse(row.ids), submissions: row.submissions };
  if (!create) return null;
  const ids = await pickWords(env, day);
  await env.DB.prepare("INSERT OR IGNORE INTO days (day, ids) VALUES (?1, ?2)").bind(day, JSON.stringify(ids)).run();
  const again = await env.DB.prepare("SELECT ids, submissions FROM days WHERE day = ?1").bind(day).first();
  return { ids: JSON.parse(again.ids), submissions: again.submissions };
}

// GET /api/daily?day=YYYY-MM-DD (default: today in Sydney)
// -> {day, today, first, words: [ids], submissions, ranking: [[id, points]]}
export async function onRequestGet({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const today = sydneyDay();
  const day = url.searchParams.get("day") || today;
  if (!DAY_RE.test(day) || day > today) return json({ error: "bad day" }, { status: 400 });

  // Past days are cached at the edge; today is live so new results show at once.
  const cache = caches.default;
  const cacheKey = new Request(new URL(`/api/daily?day=${day}&today=${today}`, request.url).toString());
  if (day !== today) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const info = await getDay(env, day, day === today);
  const first = (await env.DB.prepare("SELECT MIN(day) AS d FROM days").first())?.d || today;
  if (!info) return json({ day, today, first, words: null }, { status: 404 });
  const { results } = await env.DB.prepare(
    "SELECT id, points FROM day_scores WHERE day = ?1 ORDER BY points DESC"
  ).bind(day).all();
  const ttl = day === today ? 0 : 3600;
  const res = json(
    { day, today, first, words: info.ids, submissions: info.submissions,
      ranking: results.map((r) => [r.id, r.points]) },
    { headers: { "cache-control": `public, max-age=${ttl}` } }
  );
  if (day !== today) waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

// POST /api/daily {"day": "YYYY-MM-DD", "order": [10 ids, best first]}
// Borda count: 1st gets 10 points, 10th gets 1. One submission per IP per day.
export async function onRequestPost({ request, env }) {
  const bad = badRequest(request);
  if (bad) return bad;
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad json" }, { status: 400 });
  }
  const today = sydneyDay();
  const yesterday = sydneyDay(new Date(Date.now() - 86400000));
  const day = String(body.day || "");
  if (day !== today && day !== yesterday) return json({ error: "that day is closed" }, { status: 400 });
  const info = await getDay(env, day, false);
  const order = Array.isArray(body.order) ? body.order.map(Number) : [];
  if (!info || order.length !== info.ids.length ||
      new Set(order).size !== order.length || !order.every((id) => info.ids.includes(id))) {
    return json({ error: "bad order" }, { status: 400 });
  }

  const limit = await rateLimit(env, request);
  if (!limit.ok) {
    return json({ error: "slow down" }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
  }
  if (!(await firstTime(env, request, `s|${day}`, 2 * 86400))) {
    return json({ ok: true, counted: false });
  }

  const n = order.length;
  await env.DB.batch([
    ...order.map((id, i) =>
      env.DB.prepare(
        `INSERT INTO day_scores (day, id, points) VALUES (?1, ?2, ?3)
         ON CONFLICT(day, id) DO UPDATE SET points = points + ?3`
      ).bind(day, id, n - i)
    ),
    env.DB.prepare("UPDATE days SET submissions = submissions + 1 WHERE day = ?1").bind(day),
  ]);
  return json({ ok: true, counted: true });
}
