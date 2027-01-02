import { describe, expect, it } from "vitest";
import { MAX_INPUT_LEAD_TICKS } from "../src/config";
import { queueInput, takeInput, type QueuedInput } from "../src/inputQueue";

const input = (seq: number, tick: number): QueuedInput => ({ seq, tick, direction: "up" });

/** The `seq` played on each tick from `from` to `to`. */
const played = (queue: QueuedInput[], from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => takeInput(queue, from + i)?.seq);

describe("input queue", () => {
  it("plays each turn on its tick, and the last one for a tick wins", () => {
    const queue: QueuedInput[] = [];
    for (const [seq, tick] of [[1, 2], [2, 4], [3, 4]]) queueInput(queue, input(seq, tick), 0);
    expect(played(queue, 1, 5)).toEqual([undefined, 1, undefined, 3, undefined]);
  });

  it("plays late turns one per tick, in order", () => {
    const queue: QueuedInput[] = [];
    queueInput(queue, input(1, 5), 10);
    queueInput(queue, input(2, 6), 10);
    expect(played(queue, 11, 13)).toEqual([1, 2, undefined]);
  });

  it("brings in a tick too far ahead, and never grows past the limit", () => {
    const queue: QueuedInput[] = [];
    queueInput(queue, input(1, 1_000_000), 10);
    expect(queue[0].tick).toBe(10 + MAX_INPUT_LEAD_TICKS);

    const late: QueuedInput[] = [];
    for (let seq = 1; seq <= 50; seq++) queueInput(late, input(seq, seq), 100);
    expect(late).toHaveLength(MAX_INPUT_LEAD_TICKS);
    expect(late.at(-1)!.seq).toBe(50);
  });
});
