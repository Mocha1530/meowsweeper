import { DiscordSDK } from "@discord/embedded-app-sdk";
import { LEVELS, neighbours } from "../src/game.js";

const $ = (id) => document.getElementById(id);
const keys = Object.keys(LEVELS);
let session,
  levelIndex = 0,
  board = "fastest",
  game;
try {
  levelIndex = Math.max(0, keys.indexOf(localStorage.getItem("level")));
} catch {}

async function api(path, body) {
  const res = await fetch(`/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(session && { Authorization: `Bearer ${session}` }),
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok)
    throw new Error((await res.json().catch(() => ({}))).error || res.status);
  return res.json();
}

const icon = (name) => `<svg class="i ${name}"><use href="#${name}"/></svg>`;
const seconds = (ms) => `${(ms / 1000).toFixed(2)}s`;

function show(screen) {
  for (const s of document.querySelectorAll("main")) s.hidden = s.id !== screen;
}

function setLevel(step) {
  levelIndex = (levelIndex + step + keys.length) % keys.length;
  try {
    localStorage.setItem("level", keys[levelIndex]);
  } catch {}
  const l = LEVELS[keys[levelIndex]];
  for (const el of document.querySelectorAll(".level-name"))
    el.textContent = l.name;
  for (const el of document.querySelectorAll(".level-info"))
    el.textContent = `${l.cols} × ${l.rows}, ${l.mines} mines`;
  if (!$("times").hidden) loadScores();
}

async function loadScores() {
  const level = keys[levelIndex],
    mode = board;
  $("fastest").classList.toggle("on", mode === "fastest");
  $("wins").classList.toggle("on", mode === "wins");
  $("scores").replaceChildren();
  $("empty").textContent = "Loading…";
  try {
    const data = await api(`leaderboard?level=${level}`);
    if (level !== keys[levelIndex] || mode !== board) return;
    $("empty").textContent = data[mode].length
      ? ""
      : "No clears yet. Be the first.";
    $("scores").replaceChildren(
      ...data[mode].map((row, i) => {
        const li = document.createElement("li");
        for (const text of [
          i + 1,
          row.name,
          mode === "fastest" ? seconds(row.score) : row.score,
        ]) {
          const span = document.createElement("span");
          span.textContent = text;
          li.append(span);
        }
        return li;
      }),
    );
  } catch (e) {
    $("empty").textContent = e.message;
  }
}

function newGame() {
  if (game) clearInterval(game.timer);
  document.querySelector(".confetti")?.remove();
  const key = keys[levelIndex],
    level = LEVELS[key];
  const g = (game = {
    key,
    level,
    id: crypto.randomUUID(),
    open: new Map(),
    flags: new Set(),
    over: false,
    queued: new Set(),
    timer: null,
  });
  $("board").style.setProperty("--cols", level.cols);
  $("board").style.setProperty("--rows", level.rows);
  $("board").classList.remove("over", "won", "lost");
  g.cells = [...Array(level.cols * level.rows)].map((_, i) => {
    const b = document.createElement("button");
    b.className = "tile";
    b.onclick = () => press(g, i);
    b.oncontextmenu = (e) => {
      e.preventDefault();
      toggleFlag(g, i);
    };
    return b;
  });
  $("board").replaceChildren(...g.cells);
  $("time").textContent = "0.0s";
  $("result").textContent = "";
  updateCount(g);
  show("play");
  // Connect early so the first tap doesn't pay for it.
  connect().catch(() => {});
}

function updateCount(g) {
  $("left").textContent = g.level.mines - g.flags.size;
}

function setFlag(g, i, on) {
  if (on) g.flags.add(i);
  else g.flags.delete(i);
  g.cells[i].innerHTML = on ? icon("paw") : "";
  if (on) navigator.vibrate?.(10);
  updateCount(g);
}

function toggleFlag(g, i) {
  if (!g.over && !g.open.has(i) && !g.queued.has(i))
    setFlag(g, i, !g.flags.has(i));
}

function press(g, i) {
  if (g.over) return;
  if (!g.open.has(i)) {
    if ($("flag").classList.contains("on")) return toggleFlag(g, i);
    if (!g.flags.has(i)) send(g, i);
    return;
  }
  const number = g.open.get(i);
  if (!number) return;
  const closed = neighbours(i, g.level).filter((n) => !g.open.has(n));
  const flagged = closed.filter((n) => g.flags.has(n));
  // Enough flags: open the rest. Otherwise, if every closed tile must be a mine, flag them.
  if (flagged.length === number) {
    if (closed.length > number) send(g, i, flagged);
  } else if (closed.length === number) {
    closed.forEach((n) => setFlag(g, n, true));
  }
}

// Moves go down one WebSocket, which keeps them in order without waiting for each reply.
let connection, lastId = 0;
const waiting = new Map();

function connect() {
  return (connection ??= new Promise((resolve, reject) => {
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://${location.host}/api/socket?user=${session.split(".")[0]}`);
    ws.onopen = () => ws.send(JSON.stringify({ auth: session }));
    ws.onmessage = (e) => {
      const { id, ready, error, ...result } = JSON.parse(e.data);
      if (ready) return resolve(ws);
      const move = waiting.get(id);
      if (!move) return;
      waiting.delete(id);
      clearTimeout(move.timeout);
      if (error) move.reject(new Error(error));
      else move.resolve(result);
    };
    ws.onclose = (e) => {
      connection = null;
      const lost = new Error(e.code === 4001 ? "Session expired, reopen the Activity" : "Connection lost, tap again");
      reject(lost);
      for (const move of waiting.values()) {
        clearTimeout(move.timeout);
        move.reject(lost);
      }
      waiting.clear();
    };
  }));
}

async function request(move) {
  const ws = await connect();
  if (ws.readyState !== WebSocket.OPEN) throw new Error("Connection lost, tap again");
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject, timeout: setTimeout(() => ws.close(), 8000) });
    ws.send(JSON.stringify({ id, ...move }));
  });
}

async function send(g, cell, flags) {
  if (g.queued.has(cell)) return;
  g.queued.add(cell);
  g.cells[cell].classList.add("pending");
  try {
    const r = await request({ gameId: g.id, level: g.key, cell, flags });
    if (g === game && !g.over) apply(g, r, cell);
  } catch (e) {
    if (g === game && !g.over) $("result").textContent = e.message;
  } finally {
    g.queued.delete(cell);
    g.cells[cell].classList.remove("pending");
  }
}

// Delay grows with distance from the tapped tile, so changes ripple outwards.
function ripple(g, el, from, to) {
  const { cols } = g.level;
  const distance = Math.hypot((to % cols) - (from % cols), Math.floor(to / cols) - Math.floor(from / cols));
  el.style.setProperty("--d", `${Math.min(distance * 30, 360)}ms`);
}

function confetti() {
  const layer = document.createElement("div");
  layer.className = "confetti";
  layer.innerHTML = Array.from({ length: 24 }, () => icon("paw")).join("");
  for (const paw of layer.children) {
    paw.style.left = `${Math.random() * 100}%`;
    paw.style.animationDelay = `${Math.random() * 500}ms`;
    paw.style.setProperty("--turn", `${Math.random() * 360 - 180}deg`);
  }
  $("play").append(layer);
  setTimeout(() => layer.remove(), 2400);
}

function apply(g, r, from) {
  $("result").textContent = "";
  for (const [i, n] of r.cells) {
    if (g.open.has(i)) continue;
    if (g.flags.has(i)) setFlag(g, i, false);
    g.open.set(i, n);
    g.cells[i].className = `tile open new n${n}`;
    ripple(g, g.cells[i], from, i);
    g.cells[i].textContent = n || "";
  }
  if (r.status === "playing") {
    if (!g.timer) {
      const start = performance.now();
      g.timer = setInterval(
        () =>
          ($("time").textContent =
            `${((performance.now() - start) / 1000).toFixed(1)}s`),
        100,
      );
    }
    return;
  }
  g.over = true;
  clearInterval(g.timer);
  $("board").classList.add("over", r.status);
  if (r.status === "won") confetti();
  else navigator.vibrate?.(120);
  for (const m of r.mines) {
    ripple(g, g.cells[m], r.hit ?? from, m);
    if (r.status === "won") setFlag(g, m, true);
    else if (!g.flags.has(m)) g.cells[m].innerHTML = icon("cat");
  }
  if (r.hit !== undefined) g.cells[r.hit].classList.add("hit");
  $("time").textContent = seconds(r.time);
  $("result").textContent =
    r.status === "won" ? "Purrfect clear!" : "You woke a cat.";
}

async function start() {
  const { clientId } = await api("config");
  const sdk = new DiscordSDK(clientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    scope: ["identify"],
  });
  const login = await api("login", { code });
  session = login.session;
  await sdk.commands.authenticate({ access_token: login.access_token });
  $("start").disabled = $("open-times").disabled = false;
  $("start").textContent = "New game";
}

setLevel(0);
for (const b of document.querySelectorAll("[data-step]"))
  b.onclick = () => setLevel(Number(b.dataset.step));
for (const b of document.querySelectorAll("[data-home]"))
  b.onclick = () => {
    if (game) clearInterval(game.timer);
    game = null;
    show("home");
  };
$("start").onclick = $("again").onclick = newGame;
$("open-times").onclick = () => {
  show("times");
  loadScores();
};
$("fastest").onclick = () => {
  board = "fastest";
  loadScores();
};
$("wins").onclick = () => {
  board = "wins";
  loadScores();
};
$("dig").onclick = () => {
  $("dig").classList.add("on");
  $("flag").classList.remove("on");
};
$("flag").onclick = () => {
  $("flag").classList.add("on");
  $("dig").classList.remove("on");
};
start().catch((e) => ($("start").textContent = `Couldn't start: ${e.message}`));
