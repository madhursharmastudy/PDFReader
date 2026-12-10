import { describe, expect, it } from "vitest";
import { lineAt, lineStarts } from "./lines";

describe("line numbers", () => {
  const items = [{ str: "first line", hasEOL: true }, { str: "second " }, { str: "line", hasEOL: true }, { str: "third" }];
  it("finds where each later line begins", () => {
    expect(lineStarts(items)).toEqual([10, 21]);
  });
  it("counts from 1 and moves down at each line start", () => {
    const starts = lineStarts(items);
    expect(lineAt(starts, 0)).toBe(1);
    expect(lineAt(starts, 9)).toBe(1);
    expect(lineAt(starts, 10)).toBe(2);
    expect(lineAt(starts, 21)).toBe(3);
  });
});
