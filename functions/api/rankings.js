import { json } from "./_lib.js";

// GET /api/rankings -> {"updated", "votes", "items": [[id, rating, wins, losses], ...], "pruned": [ids]}
// Cached at the edge for a few minutes so page views cost almost no D1 reads.
const TTL = 300;

export async function onRequestGet({ request, env, waitUntil }) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/rankings", request.url).toString());
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const { results } = await env.DB.prepare(
    "SELECT id, rating, wins, losses, pruned FROM items WHERE pruned = 1 OR wins + losses > 0 ORDER BY rating DESC"
  ).all();
  const totals = await env.DB.prepare("SELECT COALESCE(SUM(wins), 0) AS votes FROM items").first();
  const res = json(
    {
      updated: new Date().toISOString(),
      votes: totals.votes,
      items: results.filter((x) => !x.pruned).map((x) => [x.id, Math.round(x.rating * 10) / 10, x.wins, x.losses]),
      pruned: results.filter((x) => x.pruned).map((x) => x.id),
    },
    { headers: { "cache-control": `public, max-age=${TTL}` } }
  );
  waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
