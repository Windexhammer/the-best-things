// The Best Things: pairwise "which is better?" ranking.
// Personal rankings live in localStorage; every vote is also sent,
// anonymously, to /api/vote for the shared ranking.

const STORE_KEY = "tbt.v1";
const K = 32; // personal Elo K-factor
const START = 1500;
const PAGE = 100;

const $ = (id) => document.getElementById(id);

let allNouns = []; // [{id, w, c, f, p}], most common first
let nouns = []; // allNouns minus pruned words
let cumWeight = []; // running total of pick weights over nouns
let byId = new Map();
let serverPruned = new Set();
let state = load();
let pair = null;
let lastPairKey = "";

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.r) return s;
  } catch {}
  return { r: {}, votes: 0, pruned: [] }; // r: id -> [rating, wins, losses]
}
// A word is hidden once it's pruned for everyone, or you voted to prune it.
const isHidden = (id) => serverPruned.has(id) || (state.pruned || []).includes(id);
function refreshPool() {
  nouns = allNouns.filter((n) => !isHidden(n.id));
  let total = 0;
  cumWeight = nouns.map((n) => (total += weight(n)));
}
// The word to show: plural where it reads naturally ("bridges"). Votes and
// rankings are keyed by id, so this is display only.
const label = (n) => (n ? n.p || n.w : "?");
const labelOf = (id) => label(byId.get(id));
function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

// ---------- pair selection ----------
// Words are drawn in proportion to (frequency ^ 0.8) of how often they appear
// in Australian web text. Common words come up far more often, but obscure
// ones still turn up: a word 100 times as common is about 40 times as likely.
const FREQ_POWER = 0.8;
const weight = (n) => (n.f || 0.03) ** FREQ_POWER;
const rand = (n) => Math.floor(Math.random() * n);
function weightedNoun() {
  const x = Math.random() * cumWeight[cumWeight.length - 1];
  let lo = 0;
  let hi = cumWeight.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumWeight[mid] > x) hi = mid;
    else lo = mid + 1;
  }
  return nouns[lo];
}
// Mix new words in with refining close calls between words you've rated.

function pickPair() {
  const seen = Object.keys(state.r).map(Number).filter((id) => byId.has(id) && !isHidden(id));
  const unseen = () => {
    for (let i = 0; i < 50; i++) {
      const n = weightedNoun();
      if (!state.r[n.id]) return n.id;
    }
    return nouns[rand(nouns.length)].id;
  };
  let a, b;
  for (let tries = 0; tries < 20; tries++) {
    if (seen.length < 8 || Math.random() < 0.45) {
      a = unseen();
      b = seen.length && Math.random() < 0.6 ? seen[rand(seen.length)] : weightedNoun().id;
    } else {
      // Pick an item with few games, then an opponent with a close rating.
      const sample = Array.from({ length: 12 }, () => seen[rand(seen.length)]);
      a = sample.reduce((x, y) => (games(x) <= games(y) ? x : y));
      const ra = rating(a);
      const opp = Array.from({ length: 25 }, () => seen[rand(seen.length)]).filter((x) => x !== a);
      b = opp.length ? opp.reduce((x, y) => (Math.abs(rating(x) - ra) <= Math.abs(rating(y) - ra) ? x : y)) : unseen();
    }
    const key = [a, b].sort().join("-");
    if (a !== b && key !== lastPairKey) {
      lastPairKey = key;
      return Math.random() < 0.5 ? [a, b] : [b, a];
    }
  }
  return [nouns[0].id, nouns[1].id];
}
const rating = (id) => (state.r[id] ? state.r[id][0] : START);
const games = (id) => (state.r[id] ? state.r[id][1] + state.r[id][2] : 0);

// ---------- voting ----------
// Opens Google's AI Mode (udm=50) with a question about the current pair.
function explainUrl(a, b) {
  const q =
    `Explain what "${a}" and "${b}" mean when used as nouns in an Australian context. ` +
    `Then give the pros and cons of each, to help me decide which is better: "${a}" or "${b}".`;
  return "https://www.google.com/search?udm=50&q=" + encodeURIComponent(q);
}

function showPair() {
  pair = pickPair();
  const [a, b] = pair.map(labelOf);
  $("left").textContent = a;
  $("right").textContent = b;
  $("explain").href = explainUrl(a, b);
  $("prune-left").textContent = a;
  $("prune-right").textContent = b;
  $("count").textContent = state.votes ? `${state.votes} vote${state.votes === 1 ? "" : "s"}` : "";
}

// Updates your personal ratings and queues the vote for the shared ranking.
function recordVote(winner, loser) {
  const rw = rating(winner);
  const rl = rating(loser);
  const delta = K * (1 - 1 / (1 + 10 ** ((rl - rw) / 400)));
  const w = state.r[winner] || [START, 0, 0];
  const l = state.r[loser] || [START, 0, 0];
  state.r[winner] = [Math.round((rw + delta) * 10) / 10, w[1] + 1, w[2]];
  state.r[loser] = [Math.round((rl - delta) * 10) / 10, l[1], l[2] + 1];
  state.votes++;
  save();
  send(winner, loser);
}

function flash(id) {
  const btn = $(id);
  btn.classList.add("picked");
  setTimeout(() => btn.classList.remove("picked"), 150);
}

function vote(side) {
  if (!pair) return;
  recordVote(pair[side], pair[1 - side]);
  flash(side === 0 ? "left" : "right");
  showPair();
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 4000);
}

async function prune(side) {
  if (!pair) return;
  const id = pair[side];
  const word = labelOf(id);
  state.pruned = [...new Set([...(state.pruned || []), id])];
  save();
  refreshPool();
  showPair();
  toast(`Thanks. "${word}" got your prune vote and you won't see it again.`);
  try {
    const res = await fetch("/api/prune", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (data.pruned) toast(`"${word}" has now been pruned for everyone.`);
  } catch {}
}


// Votes are queued so a flaky connection doesn't lose them.
const QUEUE_KEY = "tbt.queue";
let sending = false;
function send(winner, loser) {
  const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
  q.push([winner, loser]);
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-200)));
  flush();
}
async function flush() {
  if (sending) return;
  sending = true;
  try {
    let q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
    while (q.length) {
      const [winner, loser] = q[0];
      const res = await fetch("/api/vote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ winner, loser }),
      });
      if (res.status === 429 || res.status >= 500) break; // try again later
      q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
      q.shift(); // sent, or rejected as invalid: drop it either way
      localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
    }
  } catch {
    // offline; retry on next vote or in a minute
  } finally {
    sending = false;
  }
}
setInterval(flush, 60000);

// ---------- lists ----------
function row(pos, word, meta) {
  const li = document.createElement("li");
  li.innerHTML = `<span class="pos"></span><span class="w"></span><span class="meta"></span>`;
  li.children[0].textContent = pos;
  li.children[1].textContent = word;
  li.children[2].textContent = meta;
  return li;
}

function renderMine() {
  const q = $("mine-search").value.trim().toLowerCase();
  const items = Object.entries(state.r)
    .filter(([id]) => byId.has(Number(id)) && !isHidden(Number(id)))
    .sort((a, b) => b[1][0] - a[1][0]);
  const list = $("mine-list");
  list.replaceChildren();
  items.forEach(([id, [r, w, l]], i) => {
    const n = byId.get(Number(id));
    if (q && !matches(n, q)) return;
    list.append(row(i + 1, label(n), `${w}–${l}`));
  });
  $("mine-empty").hidden = items.length > 0;
}

const matches = (n, q) => n.w.toLowerCase().includes(q) || (n.p || "").toLowerCase().includes(q);

let all = null;
let allShown = PAGE;
async function loadAll() {
  $("all-sub").textContent = "Loading the overall ranking…";
  try {
    const res = await fetch("/api/rankings");
    all = await res.json();
    serverPruned = new Set(all.pruned || []);
    refreshPool();
    const when = new Date(all.updated).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
    $("all-sub").textContent =
      `The overall order from ${all.votes.toLocaleString("en-AU")} anonymous votes. Updated ${when}, refreshes every few minutes.`;
  } catch {
    $("all-sub").textContent = "Couldn't load the overall ranking. Try again shortly.";
    all = { items: [] };
  }
  renderAll();
}
function renderAll() {
  if (!all) return;
  const q = $("all-search").value.trim().toLowerCase();
  const list = $("all-list");
  list.replaceChildren();
  let shown = 0;
  let total = 0;
  all.items.forEach(([id, r, w, l], i) => {
    const n = byId.get(id);
    if (!n || (q && !matches(n, q))) return;
    total++;
    if (shown >= allShown) return;
    shown++;
    list.append(row(i + 1, label(n), `${w}–${l}`));
  });
  $("all-empty").hidden = all.items.length > 0;
  $("all-more").hidden = total <= shown;
}

// ---------- wiring ----------
function setTab(name) {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === name));
  if (name === "mine") renderMine();
  if (name === "all") loadAll();
  if (name === "daily") loadDaily();
  history.replaceState(null, "", name === "vote" ? location.pathname : `#${name}`);
}

async function init() {
  allNouns = await (await fetch("nouns.json")).json();
  byId = new Map(allNouns.map((n) => [n.id, n]));
  refreshPool();

  document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  $("left").addEventListener("click", () => vote(0));
  $("right").addEventListener("click", () => vote(1));
  $("skip").addEventListener("click", showPair);
  $("prune-left").addEventListener("click", () => prune(0));
  $("prune-right").addEventListener("click", () => prune(1));
  $("d-left").addEventListener("click", () => dailyChoose(0));
  $("d-right").addEventListener("click", () => dailyChoose(1));
  $("share-copy").addEventListener("click", copyShare);
  $("daily-redo").addEventListener("click", () => {
    daily = newDaily(daily.day, daily.ids);
    saveDaily();
    renderDaily();
  });
  $("day-prev").addEventListener("click", () => showDay(shiftDay(viewDay, -1)));
  $("day-next").addEventListener("click", () => showDay(shiftDay(viewDay, 1)));
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA"].includes(e.target.tagName)) return;
    if ($("daily").classList.contains("active") && !$("daily-play").hidden) {
      if (e.key === "ArrowLeft") dailyChoose(0);
      else if (e.key === "ArrowRight") dailyChoose(1);
      return;
    }
    if (!$("vote").classList.contains("active")) return;
    if (e.key === "ArrowLeft") vote(0);
    else if (e.key === "ArrowRight") vote(1);
    else if (e.key === " ") { e.preventDefault(); showPair(); }
  });
  $("mine-search").addEventListener("input", renderMine);
  $("all-search").addEventListener("input", () => { allShown = PAGE; renderAll(); });
  $("all-more").addEventListener("click", () => { allShown += PAGE; renderAll(); });
  $("reset").addEventListener("click", () => {
    if (!confirm("Clear your personal list on this device? Votes already sent to the shared ranking stay.")) return;
    state = { r: {}, votes: 0 };
    save();
    renderMine();
    showPair();
  });
  $("export").addEventListener("click", () => {
    const lines = Object.entries(state.r)
      .sort((a, b) => b[1][0] - a[1][0])
      .map(([id, [r, w, l]], i) => `${i + 1}\t${labelOf(Number(id))}\t${w}\t${l}\t${r}`);
    const blob = new Blob(["rank\tthing\twins\tlosses\trating\n" + lines.join("\n")], { type: "text/tab-separated-values" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "my-best-things.tsv";
    a.click();
  });

  showPair();
  flush();
  // Learn which words are pruned for everyone (cached on the server).
  fetch("/api/rankings").then((r) => r.json()).then((d) => {
    serverPruned = new Set(d.pruned || []);
    refreshPool();
  }).catch(() => {});
  const tab = location.hash.slice(1);
  if (["mine", "all", "daily"].includes(tab)) setTab(tab);
}

// ---------- daily mode ----------
// Ten words a day (Sydney date). You rank them by binary insertion: each new
// word is compared against the middle of your sorted list until its place is
// certain, so you always end with a strict order in about 20-25 picks.
const DAILY_KEY = "tbt.daily";
let daily = null; // {day, ids, sorted, pending, lo, hi, side, steps, submitted}
let today = null;
let firstDay = null;
let viewDay = null;
let dayCache = {};

function newDaily(day, ids) {
  const shuffled = [...ids].sort(() => Math.random() - 0.5);
  return { day, ids, sorted: [shuffled[0]], pending: shuffled.slice(1), lo: 0, hi: 1, side: 0, steps: 0, submitted: false };
}
function saveDaily() {
  localStorage.setItem(DAILY_KEY, JSON.stringify(daily));
}
function prettyDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-AU", {
    weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
}
function shiftDay(day, delta) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

async function fetchDay(day) {
  const res = await fetch("/api/daily" + (day ? `?day=${day}` : ""));
  return res.json();
}

async function loadDaily() {
  $("daily-msg").hidden = true;
  let info;
  try {
    info = await fetchDay();
  } catch {
    $("daily-play").hidden = true;
    $("daily-msg").textContent = "Couldn't load today's words. Try again shortly.";
    $("daily-msg").hidden = false;
    return;
  }
  today = info.today;
  firstDay = info.first;
  dayCache[today] = info;
  try { daily = JSON.parse(localStorage.getItem(DAILY_KEY)); } catch { daily = null; }
  if (!daily || daily.day !== today) {
    daily = newDaily(today, info.words);
    saveDaily();
  }
  renderDaily();
  showDay(viewDay || today);
}

const isDone = () => daily && daily.pending.length === 0;

function remainingEstimate() {
  let n = daily.sorted.length;
  let left = Math.max(1, Math.ceil(Math.log2(daily.hi - daily.lo + 1)));
  for (let i = 1; i < daily.pending.length; i++) left += Math.ceil(Math.log2(n + i + 1));
  return left;
}

function renderDaily() {
  $("daily-title").textContent = `Today's ten`;
  if (isDone()) {
    $("daily-play").hidden = true;
    $("daily-done").hidden = false;
    $("daily-done-title").textContent = prettyDay(daily.day);
    $("share-text").value = shareText();
    $("share-copy").textContent = "Copy to share";
    if (!daily.submitted) submitDaily();
    return;
  }
  $("daily-play").hidden = false;
  $("daily-done").hidden = true;
  const x = daily.pending[0];
  const y = daily.sorted[Math.floor((daily.lo + daily.hi) / 2)];
  const pairNow = daily.side ? [y, x] : [x, y];
  $("d-left").textContent = labelOf(pairNow[0]);
  $("d-right").textContent = labelOf(pairNow[1]);
  $("d-explain").href = explainUrl(labelOf(pairNow[0]), labelOf(pairNow[1]));
  $("d-progress").textContent = `${daily.steps} done, about ${remainingEstimate()} to go`;
}

function dailyChoose(side) {
  if (!daily || isDone()) return;
  const x = daily.pending[0];
  const mid = Math.floor((daily.lo + daily.hi) / 2);
  const y = daily.sorted[mid];
  const pairNow = daily.side ? [y, x] : [x, y];
  const winner = pairNow[side];
  recordVote(winner, winner === x ? y : x);
  flash(side === 0 ? "d-left" : "d-right");
  if (winner === x) daily.hi = mid; // x goes above y
  else daily.lo = mid + 1;
  if (daily.lo >= daily.hi) {
    daily.sorted.splice(daily.lo, 0, x);
    daily.pending.shift();
    daily.lo = 0;
    daily.hi = daily.sorted.length;
  }
  daily.side = Math.random() < 0.5 ? 0 : 1;
  daily.steps++;
  saveDaily();
  renderDaily();
}

function shareText() {
  const lines = daily.sorted.map((id, i) => `${i + 1}. ${labelOf(id)}`);
  return `The Best Things · Daily ${prettyDay(daily.day)}\n${lines.join("\n")}\n${location.origin}/#daily`;
}

async function copyShare() {
  const text = $("share-text").value;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    $("share-text").select();
    document.execCommand("copy");
  }
  $("share-copy").textContent = "Copied!";
}

async function submitDaily() {
  try {
    const res = await fetch("/api/daily", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ day: daily.day, order: daily.sorted }),
    });
    if (res.ok || res.status === 400) {
      daily.submitted = true;
      saveDaily();
      delete dayCache[daily.day];
      if (viewDay === daily.day) showDay(daily.day);
    }
  } catch {}
}

async function showDay(day) {
  viewDay = day;
  $("day-label").textContent = day === today ? "Today" : prettyDay(day);
  $("day-prev").disabled = !firstDay || day <= firstDay;
  $("day-next").disabled = !today || day >= today;
  const list = $("day-list");
  list.replaceChildren();
  if (day === today && !isDone()) {
    $("day-sub").textContent = "Finish today's ranking to see how everyone else ranked it.";
    return;
  }
  $("day-sub").textContent = "Loading…";
  let info = dayCache[day];
  if (!info) {
    try {
      info = await fetchDay(day);
      dayCache[day] = info;
    } catch {
      $("day-sub").textContent = "Couldn't load that day.";
      return;
    }
  }
  if (viewDay !== day) return;
  if (!info.words) {
    $("day-sub").textContent = "There was no daily game that day.";
    return;
  }
  const n = info.words.length;
  const subs = info.submissions || 0;
  if (!subs) {
    $("day-sub").textContent = "Nobody has finished this day's ranking yet.";
    return;
  }
  $("day-sub").textContent =
    `${subs.toLocaleString("en-AU")} ${subs === 1 ? "person" : "people"} ranked these ten. Ordered by average position (1 = best).`;
  const points = new Map(info.ranking);
  [...info.words]
    .sort((a, b) => (points.get(b) || 0) - (points.get(a) || 0))
    .forEach((id, i) => {
      const avg = n + 1 - (points.get(id) || 0) / subs;
      list.append(row(i + 1, labelOf(id), `avg ${avg.toFixed(1)}`));
    });
}
init();
