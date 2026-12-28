export const SIZE = 5;
export const MINES = 5;
const CELLS = SIZE * SIZE;

export function neighbours(i) {
  const r = Math.floor(i / SIZE), c = i % SIZE, out = [];
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      const y = r + dr, x = c + dc;
      if ((dr || dc) && y >= 0 && y < SIZE && x >= 0 && x < SIZE) out.push(y * SIZE + x);
    }
  return out;
}

// Mines are placed after the first tap, so that tap always opens an area.
export function placeMines(first) {
  const safe = new Set([first, ...neighbours(first)]);
  const pool = [...Array(CELLS).keys()].filter((i) => !safe.has(i));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, MINES);
}

export const count = (i, mines) => neighbours(i).filter((n) => mines.includes(n)).length;

export function reveal(start, mines, open) {
  const seen = new Set(open), stack = [start];
  while (stack.length) {
    const i = stack.pop();
    if (seen.has(i) || mines.includes(i)) continue;
    seen.add(i);
    if (count(i, mines) === 0) stack.push(...neighbours(i));
  }
  return [...seen];
}

export const isWin = (open) => open.length === CELLS - MINES;
