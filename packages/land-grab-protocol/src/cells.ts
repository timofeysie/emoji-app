import type { CellState } from "@emoji-app/land-grab-core";

/**
 * Compact cells for the wire. Each cell is one number: 0 is neutral, and each
 * player takes two codes by their index in `playerOrder` (territory, then
 * trail). Cells are numbered row by row, and equal neighbours share one run.
 *
 * `capturedFrom` isn't sent: only the rules need it, and the server runs those.
 */
export type CellRun = [start: number, length: number, code: number];

function cellCode(cell: CellState, playerOrder: string[]): number {
  if (cell.kind === "neutral") return 0;
  return 1 + playerOrder.indexOf(cell.playerId) * 2 + (cell.kind === "trail" ? 1 : 0);
}

/** The whole grid as codes, row by row. */
export function gridToCodes(grid: CellState[][], playerOrder: string[]): number[] {
  return grid.flatMap((row) => row.map((cell) => cellCode(cell, playerOrder)));
}

/** What a code stands for, ready to draw. */
export function codeToCell(code: number, playerOrder: string[]): CellState {
  if (code === 0) return { kind: "neutral" };
  const playerId = playerOrder[Math.floor((code - 1) / 2)];
  if (playerId === undefined) throw new Error(`Unknown cell code: ${code}`);
  return { kind: code % 2 === 1 ? "territory" : "trail", playerId };
}

/** Runs covering every cell that differs from `previous`, or every cell without one. */
export function encodeRuns(codes: number[], previous?: number[]): CellRun[] {
  const runs: CellRun[] = [];
  let run: CellRun | null = null;
  codes.forEach((code, index) => {
    if (previous && previous[index] === code) {
      run = null;
    } else if (run && run[2] === code) {
      run[1] += 1;
    } else {
      run = [index, 1, code];
      runs.push(run);
    }
  });
  return runs;
}

/** Write runs into `codes`, in place. Runs that leave the board are an error. */
export function applyRuns(codes: number[], runs: CellRun[]): void {
  for (const [start, length, code] of runs) {
    if (start + length > codes.length) throw new Error("Cell run is outside the board");
    codes.fill(code, start, start + length);
  }
}
