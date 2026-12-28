import { DiscordSDK } from "@discord/embedded-app-sdk";

const $ = (id) => document.getElementById(id);
let session, gameId, over, busy, flagMode = false, startedAt, timer;

async function api(path, body) {
  const res = await fetch(`/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(session && { Authorization: `Bearer ${session}` }) },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.status);
  return res.json();
}

const cells = [...Array(25)].map((_, i) => {
  const b = document.createElement("button");
  b.onclick = () => (flagMode ? flag(b) : tap(i));
  b.oncontextmenu = (e) => { e.preventDefault(); flag(b); };
  $("board").append(b);
  return b;
});

function flag(b) {
  if (over || b.classList.contains("open")) return;
  b.textContent = b.textContent ? "" : "🚩";
}

async function newGame() {
  if (busy) return;
  busy = true;
  clearInterval(timer);
  try {
    ({ gameId } = await api("new", {}));
    over = false;
    startedAt = null;
    cells.forEach((b) => { b.textContent = ""; b.className = ""; });
    $("status").textContent = "Tap a square to start";
  } catch (e) { $("status").textContent = e.message; }
  busy = false;
}

async function tap(i) {
  if (busy || over || cells[i].textContent === "🚩" || cells[i].classList.contains("open")) return;
  busy = true;
  cells[i].classList.add("pending");
  if (!startedAt) {
    startedAt = Date.now();
    timer = setInterval(() => ($("status").textContent = `${((Date.now() - startedAt) / 1000).toFixed(1)}s`), 100);
  }
  try {
    const r = await api("tap", { gameId, cell: i });
    for (const [c, n] of r.cells) {
      cells[c].className = `open n${n}`;
      cells[c].textContent = n || "";
    }
    if (r.status !== "playing") {
      over = true;
      clearInterval(timer);
      r.mines.forEach((m) => (cells[m].textContent = "💣"));
      $("status").textContent = r.status === "won" ? `Cleared in ${(r.time / 1000).toFixed(2)}s 🎉` : "Boom 💥";
      if (r.status === "won") showBoard(tab);
    }
  } catch (e) { $("status").textContent = e.message; }
  cells[i].classList.remove("pending");
  busy = false;
}

let tab = "fastest";
async function showBoard(which) {
  tab = which;
  const data = await api("leaderboard");
  $("scores").replaceChildren(...data[which].map((row) => {
    const li = document.createElement("li");
    li.textContent = `${row.name}: ${which === "fastest" ? (row.score / 1000).toFixed(2) + "s" : row.score + " wins"}`;
    return li;
  }));
}

async function start() {
  const { clientId } = await api("config");
  const sdk = new DiscordSDK(clientId);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: clientId, response_type: "code", state: "", prompt: "none", scope: ["identify"],
  });
  const login = await api("login", { code });
  session = login.session;
  await sdk.commands.authenticate({ access_token: login.access_token });
  $("new").onclick = newGame;
  $("flag").onclick = () => { flagMode = !flagMode; $("flag").classList.toggle("on", flagMode); };
  $("fastest").onclick = () => showBoard("fastest");
  $("wins").onclick = () => showBoard("wins");
  await newGame();
  await showBoard(tab);
}

start().catch((e) => ($("status").textContent = `Couldn't start: ${e.message}`));
