// The Best Things: pairwise "which is better?" ranking.
// Personal rankings live in localStorage; every vote is also sent,
// anonymously, to /api/vote for the shared ranking.

const STORE_KEY = "tbt.v1";
const K = 32; // personal Elo K-factor
const START = 1500;
const PAGE = 100;

const $ = (id) => document.getElementById(id);

let nouns = []; // [{id, w, c}] in frequency order
let byId = new Map();
let state = load();
let pair = null;
let lastPairKey = "";

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.r) return s;
  } catch {}
  return { r: {}, votes: 0 }; // r: id -> [rating, wins, losses]
}
function save() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

// ---------- pair selection ----------
// Start with the most common nouns and widen the pool as you vote, so the
// first choices are familiar. Mix new items in with refining close calls.
function poolSize() {
  return Math.min(nouns.length, 150 + state.votes * 15);
}
const rand = (n) => Math.floor(Math.random() * n);

function pickPair() {
  const pool = poolSize();
  const seen = Object.keys(state.r).map(Number).filter((id) => byId.has(id));
  const unseen = () => {
    for (let i = 0; i < 50; i++) {
      const n = nouns[rand(pool)];
      if (!state.r[n.id]) return n.id;
    }
    return nouns[rand(nouns.length)].id;
  };
  let a, b;
  for (let tries = 0; tries < 20; tries++) {
    if (seen.length < 8 || Math.random() < 0.45) {
      a = unseen();
      b = seen.length && Math.random() < 0.6 ? seen[rand(seen.length)] : nouns[rand(pool)].id;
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
  $("left").textContent = byId.get(pair[0]).w;
  $("right").textContent = byId.get(pair[1]).w;
  $("explain").href = explainUrl(byId.get(pair[0]).w, byId.get(pair[1]).w);
  $("count").textContent = state.votes ? `${state.votes} vote${state.votes === 1 ? "" : "s"}` : "";
}

function vote(side) {
  if (!pair) return;
  const winner = pair[side];
  const loser = pair[1 - side];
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
  const btn = $(side === 0 ? "left" : "right");
  btn.classList.add("picked");
  setTimeout(() => btn.classList.remove("picked"), 150);
  showPair();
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
    .filter(([id]) => byId.has(Number(id)))
    .sort((a, b) => b[1][0] - a[1][0]);
  const list = $("mine-list");
  list.replaceChildren();
  items.forEach(([id, [r, w, l]], i) => {
    const word = byId.get(Number(id)).w;
    if (q && !word.toLowerCase().includes(q)) return;
    list.append(row(i + 1, word, `${w}–${l}`));
  });
  $("mine-empty").hidden = items.length > 0;
}

let all = null;
let allShown = PAGE;
async function loadAll() {
  $("all-sub").textContent = "Loading the overall ranking…";
  try {
    const res = await fetch("/api/rankings");
    all = await res.json();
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
    if (!n || (q && !n.w.toLowerCase().includes(q))) return;
    total++;
    if (shown >= allShown) return;
    shown++;
    list.append(row(i + 1, n.w, `${w}–${l}`));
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
  history.replaceState(null, "", name === "vote" ? location.pathname : `#${name}`);
}

async function init() {
  const list = await (await fetch("nouns.json")).json();
  // Tangible things (food, animals, objects, places...) come first so early
  // matchups are fun; abstract nouns join as the pool widens.
  const TANGIBLE = new Set(["artifact", "food", "animal", "plant", "object", "body", "substance",
    "location", "australiana", "event", "phenomenon"]);
  nouns = [...list.filter((n) => TANGIBLE.has(n.c)), ...list.filter((n) => !TANGIBLE.has(n.c))];
  byId = new Map(nouns.map((n) => [n.id, n]));

  document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  $("left").addEventListener("click", () => vote(0));
  $("right").addEventListener("click", () => vote(1));
  $("skip").addEventListener("click", showPair);
  document.addEventListener("keydown", (e) => {
    if (!$("vote").classList.contains("active") || e.target.tagName === "INPUT") return;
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
      .map(([id, [r, w, l]], i) => `${i + 1}\t${byId.get(Number(id))?.w}\t${w}\t${l}\t${r}`);
    const blob = new Blob(["rank\tthing\twins\tlosses\trating\n" + lines.join("\n")], { type: "text/tab-separated-values" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "my-best-things.tsv";
    a.click();
  });

  showPair();
  flush();
  const tab = location.hash.slice(1);
  if (tab === "mine" || tab === "all") setTab(tab);
}
init();
