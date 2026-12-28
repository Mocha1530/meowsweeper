export const SIZE = 5;
export const MINES = 5;
const CELLS = SIZE * SIZE;

export const LEVELS = {
  kitten: { name: "Kitten", cols: 5, rows: 5, mines: 5 },
  cat: { name: "Cat", cols: 8, rows: 10, mines: 12 },
  tiger: { name: "Tiger", cols: 10, rows: 14, mines: 28 },
  lion: { name: "Lion", cols: 12, rows: 18, mines: 48 },
};

// Each board size's neighbour table is built once, then every lookup is an array read.
const tables = new Map();

function build({ cols, rows }) {
  return Array.from({ length: cols * rows }, (_, i) => {
    const r = Math.floor(i / cols), c = i % cols, out = [];
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++)
      for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++)
        if (y !== r || x !== c) out.push(y * cols + x);
    return out;
  });
}

export function neighbours(i, level) {
  let table = tables.get(level);
  if (!table) tables.set(level, (table = build(level)));
  return table[i];
}

export const DAILY = { name: "Daily", cols: 8, rows: 10, mines: 12 };
export const DAILY_START = 36;

const random = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;

// Mines are placed after the first tap, so that tap always opens an area.
export function placeMines(first, level, rand = random) {
  const safe = new Set([first, ...neighbours(first, level)]);
  const pool = [...Array(level.cols * level.rows).keys()].filter((i) => !safe.has(i));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, level.mines);
}

export const count = (i, mines, level) => neighbours(i, level).filter((n) => mines.includes(n)).length;

export function reveal(starts, mines, open, level) {
  const seen = new Set(open), stack = [...starts];
  while (stack.length) {
    const i = stack.pop();
    if (seen.has(i) || mines.includes(i)) continue;
    seen.add(i);
    if (count(i, mines, level) === 0) stack.push(...neighbours(i, level));
  }
  return [...seen];
}

export const isWin = (open, level) => open.length === level.cols * level.rows - level.mines;