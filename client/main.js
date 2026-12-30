import { DiscordSDK } from "@discord/embedded-app-sdk";
import { LEVELS, DAILY, DAILY_START, neighbours } from "../src/game.js";

const $ = (id) => document.getElementById(id);
const keys = Object.keys(LEVELS);
let sdk,
  spectating,
  sharing = false,
  session,
  scope = "global",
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

function scoreRow(row, mode) {
  const li = document.createElement("li");
  if (row.you) li.className = "you";
  for (const text of [row.rank, row.name, mode === "wins" ? row.score : seconds(row.score)]) {
    const span = document.createElement("span");
    span.textContent = text;
    li.append(span);
  }
  return li;
}

async function loadScores() {
  const mode = board, where = scope;
  const level = mode === "daily" ? "daily" : keys[levelIndex];
  for (const id of ["fastest", "wins", "daily-tab"]) $(id).classList.toggle("on", id === mode || id === `${mode}-tab`);
  for (const id of ["global", "server"]) $(id).classList.toggle("on", id === where);
  $("times-picker").hidden = mode === "daily";
  $("scores").replaceChildren();
  $("empty").textContent = "Loading…";
  const stale = () => mode !== board || where !== scope || (mode !== "daily" && level !== keys[levelIndex]);
  try {
    const data = await api(`leaderboard?level=${level}&scope=${where}`);
    if (stale()) return;
    const rows = data[mode === "wins" ? "wins" : "fastest"];
    $("empty").textContent = rows.length ? "" : "No clears yet. Be the first.";
    $("scores").replaceChildren(...rows.map((row) => scoreRow(row, mode)));
  } catch (e) {
    if (!stale()) $("empty").textContent = e.message;
  }
}

function addTile(g, i) {
  const b = document.createElement("button");
  b.className = "tile";
  // Holding a finger on a tile flags it. A mouse uses right-click instead.
  let timer, held = false, touch = false, x, y;
  const cancel = () => clearTimeout(timer);
  b.onpointerdown = (e) => {
    held = false;
    touch = e.pointerType !== "mouse";
    if (!touch) return;
    ({ clientX: x, clientY: y } = e);
    timer = setTimeout(() => {
      held = true;
      toggleFlag(g, i);
    }, 300);
  };
  b.onpointermove = (e) => {
    if (Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel();
  };
  b.onpointerup = b.onpointercancel = b.onpointerleave = cancel;
  b.onclick = () => {
    if (held) held = false;
    else press(g, i);
  };
  b.oncontextmenu = (e) => {
    e.preventDefault();
    if (!touch) toggleFlag(g, i);
  };
  return b;
}

function setupBoard(key, level, { daily = false, viewer = false } = {}) {
  if (game) clearInterval(game.timer);
  document.querySelector(".confetti")?.remove();
  const g = (game = {
    viewer,
    key,
    level,
    daily,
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
  g.cells = [...Array(level.cols * level.rows)].map((_, i) => addTile(g, i));
  $("board").replaceChildren(...g.cells);
  $("time").textContent = "0.0s";
  $("result").textContent = daily ? "Loading today's board…" : "";
  $("share").hidden = true;
  $("again").style.visibility = daily || viewer ? "hidden" : "visible";
  $("watch").hidden = daily || viewer;
  $("tools").hidden = viewer;
  if (viewer) $("viewers").textContent = "";
  $("stop").hidden = viewer || !sharing;
  $("notice").textContent = "";
  updateCount(g);
  show("play");
  return g;
}

function newGame(daily = false) {
  const key = daily ? "daily" : keys[levelIndex];
  const g = setupBoard(key, daily ? DAILY : LEVELS[key], { daily });
  // Connect early so the first tap doesn't pay for it.
  // Viewers follow along to the new board.
  connect()
    .then(() => {
      if (sharing && game === g) tell(daily ? { type: "board", daily: true } : { type: "board", gameId: g.id, level: g.key });
    })
    .catch(() => {});
  if (daily) startDaily(g);
}

async function startDaily(g) {
  $("board").classList.add("loading");
  try {
    const r = await request({ daily: true });
    if (g !== game) return;
    g.day = r.day;
    // A finished board is only being looked at again, so skip the celebration.
    apply(g, r, DAILY_START, r.status !== "playing");
  } catch (e) {
    if (g === game) $("result").textContent = e.message;
  } finally {
    if (g === game) $("board").classList.remove("loading");
  }
}

async function share() {
  const g = game;
  const name = g.daily ? `the ${g.day} daily board` : `${g.level.name} (${g.level.cols} × ${g.level.rows})`;
  try {
    await sdk.commands.shareLink({ message: `I cleared ${name} in ${seconds(g.time)} on meowsweeper 🐾 Can you beat that?` });
  } catch {
    $("result").textContent = "Couldn't open sharing";
  }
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
  if (!g.over) sendFlags();
}

function toggleFlag(g, i) {
  if (!g.viewer && !g.over && !g.open.has(i) && !g.queued.has(i))
    setFlag(g, i, !g.flags.has(i));
}

function press(g, i) {
  if (g.over || g.viewer) return;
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
      if (ready) {
        setSharing(result.sharing);
        return resolve(ws);
      }
      if (result.viewers !== undefined) return setViewers(result.viewers);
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
    const move = g.daily ? { daily: true, day: g.day } : { gameId: g.id, level: g.key };
    const r = await request({ ...move, cell, flags });
    if (g === game && !g.over) apply(g, r, cell);
  } catch (e) {
    if (g === game && !g.over) $("result").textContent = e.message;
  } finally {
    g.queued.delete(cell);
    g.cells[cell].classList.remove("pending");
  }
}

function sendFlags() {
  const g = game;
  if (!sharing || !g || g.viewer || g.daily) return;
  clearTimeout(g.flagTimer);
  // Batched, so a burst of flags is one message.
  g.flagTimer = setTimeout(async () => {
    const ws = await connect().catch(() => null);
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "flags", gameId: g.id, flags: [...g.flags] }));
  }, 150);
}

function setViewers(n) {
  $("viewers").textContent = n ? `${n} watching` : "";
  if (n) sendFlags();
}

function setSharing(on) {
  sharing = on;
  $("stop").hidden = !on || Boolean(game?.viewer);
  if (!on) $("viewers").textContent = "";
}

// Sends a message that needs no reply.
async function tell(message) {
  const ws = await connect().catch(() => null);
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

async function invite() {
  const g = game;
  try {
    const { code } = await request({ type: "invite", gameId: g.id, level: g.key });
    setSharing(true);
    sendFlags();
    await sdk.commands.shareLink({
      message: "Watch me play meowsweeper 🐾",
      custom_id: `w:${session.split(".")[0]}:${code}`,
    });
  } catch (e) {
    if (g === game) $("result").textContent = e.message || "Couldn't open sharing";
  }
}

// Watching uses its own socket to the other player's room.
function watchGame(host, code) {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/api/socket?user=${host}`);
  let g, name;
  const previous = spectating;
  spectating = { ws, host, code };
  previous?.ws.close();
  const current = () => spectating?.ws === ws;
  const status = () => {
    if (!g.over) $("result").textContent = `Watching ${name}`;
  };
  // Starts a fresh board whenever the player moves on to another game.
  const sync = ({ gameId, level, paused, state, from }) => {
    if (paused) {
      g ??= setupBoard("kitten", LEVELS.kitten, { viewer: true });
      clearInterval(g.timer);
      $("result").textContent = `${name} isn't on a board you can watch yet`;
      return;
    }
    const joining = g?.id !== gameId;
    if (joining) {
      g = setupBoard(level, LEVELS[level], { viewer: true });
      g.id = gameId;
    }
    if (state) apply(g, state, from ?? state.hit ?? 0, joining && from === undefined && state.status !== "playing");
    status();
  };
  ws.onopen = () => ws.send(JSON.stringify({ auth: session, watch: code }));
  ws.onmessage = (e) => {
    if (!current()) return;
    const msg = JSON.parse(e.data);
    if (msg.watching !== undefined) {
      name = msg.watching;
      sync(msg);
    } else if (msg.gameId || msg.paused) {
      sync(msg);
    } else if (msg.flags && g && !g.over) {
      const flags = new Set(msg.flags);
      g.cells.forEach((_, i) => {
        if (!g.open.has(i) && g.flags.has(i) !== flags.has(i)) setFlag(g, i, flags.has(i));
      });
    }
  };
  ws.onclose = (e) => {
    if (!current()) return;
    if (g) clearInterval(g.timer);
    const reason = e.code === 4004 ? `${name || "The player"} stopped sharing` : e.code === 4005 ? "Too many people are watching" : null;
    if (!g) {
      // Nothing to show yet, so say why on the home screen.
      $("notice").textContent = e.code === 4004 ? "This link has expired" : reason || "Couldn't join the game";
      return;
    }
    $("result").textContent = reason || "Reconnecting…";
    if (!reason) setTimeout(() => current() && watchGame(host, code), 2000);
  };
}

function leave() {
  if (game) clearInterval(game.timer);
  game = null;
  const watching = spectating;
  spectating = null;
  watching?.ws.close();
  show("home");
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

function apply(g, r, from, replay = false) {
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
      // A resumed daily board carries on from where the clock already is.
      const start = performance.now() - (g.daily || g.viewer ? r.elapsed : 0);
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
  if (replay) $("board").classList.remove("won", "lost");
  else if (r.status === "won") confetti();
  else navigator.vibrate?.(120);
  for (const m of r.mines) {
    ripple(g, g.cells[m], r.hit ?? from, m);
    if (r.status === "won") setFlag(g, m, true);
    else if (!g.flags.has(m)) g.cells[m].innerHTML = icon("cat");
  }
  if (r.hit !== undefined) g.cells[r.hit].classList.add("hit");
  g.time = r.time;
  $("time").textContent = seconds(r.time);
  const lost = g.daily ? "You woke a cat. New board tomorrow." : "You woke a cat.";
  $("result").textContent = r.status !== "won" ? lost : r.best ? "New personal best!" : "Purrfect clear!";
  $("share").hidden = g.viewer || r.status !== "won";
  if (g.viewer) $("result").textContent = r.status === "won" ? "They cleared it!" : "They woke a cat.";
}

async function start() {
  const { clientId } = await api("config");
  sdk = new DiscordSDK(clientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    // Listing servers is only needed to check the server leaderboard.
    scope: sdk.guildId ? ["identify", "guilds"] : ["identify"],
  });
  const login = await api("login", { code, guildId: sdk.guildId });
  $("scope").hidden = !login.guild;
  session = login.session;
  await sdk.commands.authenticate({ access_token: login.access_token });
  $("start").disabled = $("open-times").disabled = $("daily").disabled = false;
  $("start").textContent = "New game";
  // Opened from a "watch me" link.
  const link = /^w:(\d{1,20}):([0-9a-f]{12})$/.exec(sdk.customId || "");
  if (link && link[1] !== session.split(".")[0]) watchGame(link[1], link[2]);
}

setLevel(0);
for (const b of document.querySelectorAll("[data-step]"))
  b.onclick = () => setLevel(Number(b.dataset.step));
for (const b of document.querySelectorAll("[data-home]")) b.onclick = leave;
$("watch").onclick = invite;
$("stop").onclick = () => {
  tell({ type: "stop" });
  setSharing(false);
};
$("start").onclick = $("again").onclick = () => newGame();
$("daily").onclick = () => newGame(true);
$("share").onclick = share;
$("daily-tab").onclick = () => {
  board = "daily";
  loadScores();
};
for (const id of ["global", "server"])
  $(id).onclick = () => {
    scope = id;
    loadScores();
  };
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
