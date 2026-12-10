import type { TextPiece } from "./snippet";

/** Where each line after the first begins, as offsets in the text pdf.js find reports offsets in. */
export function lineStarts(items: TextPiece[]): number[] {
  const starts: number[] = [];
  let plain = 0;
  for (const { str = "", hasEOL } of items) {
    plain += str.length;
    if (hasEOL && plain > 0 && starts[starts.length - 1] !== plain) starts.push(plain);
  }
  return starts;
}

/** The line (counting from 1) that a find offset is on. */
export function lineAt(starts: number[], offset: number): number {
  let line = 0;
  while (line < starts.length && starts[line] <= offset) line++;
  return line + 1;
}
