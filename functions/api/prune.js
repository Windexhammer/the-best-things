import { json, badRequest, rateLimit, firstTime, VALID_IDS, PRUNE_MIN, PRUNE_RATIO } from "./_lib.js";

// POST /api/prune {"id": 123}: a vote to remove a rubbish word.
// Each IP gets one prune vote per word per year.
export async function onRequestPost({ request, env }) {
  const bad = badRequest(request);
  if (bad) return bad;
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad json" }, { status: 400 });
  }
  const id = Number(body.id);
  if (!Number.isInteger(id) || !VALID_IDS.has(id)) return json({ error: "bad id" }, { status: 400 });

  const limit = await rateLimit(env, request);
  if (!limit.ok) {
    return json({ error: "slow down" }, { status: 429, headers: { "retry-after": String(limit.retryAfter) } });
  }
  if (!(await firstTime(env, request, `x|${id}`, 365 * 86400))) {
    return json({ ok: true, counted: false });
  }

  const row = await env.DB.prepare(
    `INSERT INTO items (id, prunes) VALUES (?1, 1)
     ON CONFLICT(id) DO UPDATE SET prunes = prunes + 1
     RETURNING prunes, wins, losses, pruned`
  ).bind(id).first();
  let pruned = row.pruned === 1;
  if (!pruned && row.prunes >= PRUNE_MIN && row.prunes * PRUNE_RATIO >= row.wins + row.losses) {
    await env.DB.prepare("UPDATE items SET pruned = 1 WHERE id = ?1").bind(id).run();
    pruned = true;
  }
  return json({ ok: true, counted: true, pruned });
}
