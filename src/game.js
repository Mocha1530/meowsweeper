export const SIZE = 5;
export const MINES = 5;
const CELLS = SIZE * SIZE;

export const LEVELS = {
  kitten: { name: "Kitten", cols: 5, rows: 5, mines: 5 },
  cat: { name: "Cat", cols: 8, rows: 10, mines: 12 },
  tiger: { name: "Tiger", cols: 10, rows: 14, mines: 28 },
  lion: { name: "Lion", cols: 12, rows: 18, mines: 48 },
};

export function neighbours(i, { cols, rows }) {
  const r = Math.floor(i / cols), c = i % cols, out = [];
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      const y = r + dr, x = c + dc;
      if ((dr || dc) && y >= 0 && y < rows && x >= 0 && x < cols) out.push(y * cols + x);
    }
  return out;
}

// Mines are placed after the first tap, so that tap always opens an area.
export function placeMines(first, level) {
  const safe = new Set([first, ...neighbours(first, level)]);
  const pool = [...Array(level.cols * level.rows).keys()].filter((i) => !safe.has(i));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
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