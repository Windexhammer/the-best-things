import { json, rateLimit, firstPairVoteToday, VALID_IDS, K } from "./_lib.js";

// POST /api/vote  {"winner": 12, "loser": 345}
export async function onRequestPost({ request, env }) {
  // Only accept real JSON requests. This forces browsers to do a CORS
  // preflight, which fails, so other websites can't make visitors vote.
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return json({ error: "expected application/json" }, { status: 415 });
  }
  if (Number(request.headers.get("content-length") || 0) > 1024) {
    return json({ error: "too big" }, { status: 413 });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad json" }, { status: 400 });
  }
  const winner = Number(body.winner);
  const loser = Number(body.loser);
  if (!Number.isInteger(winner) || !Number.isInteger(loser) || winner === loser ||
      !VALID_IDS.has(winner) || !VALID_IDS.has(loser)) {
    return json({ error: "bad ids" }, { status: 400 });
  }

  const limit = await rateLimit(env, request);
  if (!limit.ok) {
    return json({ error: "slow down" }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
  }

  const lo = Math.min(winner, loser);
  const hi = Math.max(winner, loser);
  if (!(await firstPairVoteToday(env, request, lo, hi))) {
    return json({ ok: true, counted: false });
  }

  const { results } = await env.DB.prepare(
    "SELECT id, rating FROM items WHERE id IN (?1, ?2)"
  ).bind(winner, loser).all();
  const r = Object.fromEntries(results.map((x) => [x.id, x.rating]));
  const rw = r[winner] ?? 1500;
  const rl = r[loser] ?? 1500;
  const expected = 1 / (1 + 10 ** ((rl - rw) / 400));
  const delta = K * (1 - expected);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO items (id, rating, wins, losses) VALUES (?1, 1500 + ?2, 1, 0)
       ON CONFLICT(id) DO UPDATE SET rating = rating + ?2, wins = wins + 1`
    ).bind(winner, delta),
    env.DB.prepare(
      `INSERT INTO items (id, rating, wins, losses) VALUES (?1, 1500 - ?2, 0, 1)
       ON CONFLICT(id) DO UPDATE SET rating = rating - ?2, losses = losses + 1`
    ).bind(loser, delta),
    env.DB.prepare(
      `INSERT INTO pairs (lo, hi, lo_wins, hi_wins) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(lo, hi) DO UPDATE SET lo_wins = lo_wins + ?3, hi_wins = hi_wins + ?4`
    ).bind(lo, hi, winner === lo ? 1 : 0, winner === hi ? 1 : 0),
  ]);
  return json({ ok: true });
}
