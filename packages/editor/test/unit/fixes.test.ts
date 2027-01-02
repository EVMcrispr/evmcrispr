import { expect, test } from "bun:test";
import type { ParseDiagnostic } from "@evmcrispr/core";
import { fixesAt } from "../../src/editor/fixes";

const edit = (line: number) => ({ line, col: 6, endCol: 8, text: "$x!" });
const fix = { title: "Write $x!", edits: [edit(2), edit(4)] };
const place = { line: 2, col: 6, endLine: 2, endCol: 8 };
const found: ParseDiagnostic[] = [
  { ...place, message: "a", severity: "error" },
  { ...place, message: "b", severity: "error", fix },
  { ...place, message: "c", severity: "error", fix },
];
const at = (line: number, column: number) => ({
  startLineNumber: line,
  startColumn: column,
  endLineNumber: line,
  endColumn: column,
});

test("a fix is offered once, wherever it changes the text", () => {
  for (const line of [2, 4])
    for (const column of [7, 8, 9])
      expect(fixesAt(found, at(line, column))).toEqual([fix]);
  for (const range of [at(2, 6), at(2, 10), at(1, 7), at(3, 7), at(4, 10)])
    expect(fixesAt(found, range)).toEqual([]);
});
