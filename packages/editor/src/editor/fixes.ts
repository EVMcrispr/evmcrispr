import type { DiagnosticFix, ParseDiagnostic } from "@evmcrispr/core";

interface Lines {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/** Whether a piece of the text touches a range of the editor. */
const touches = (
  {
    line,
    col,
    endLine = line,
    endCol,
  }: Pick<ParseDiagnostic, "line" | "col" | "endLine" | "endCol">,
  range: Lines,
): boolean => {
  const isBefore =
    endLine < range.startLineNumber ||
    (endLine === range.startLineNumber &&
      endCol !== undefined &&
      endCol + 1 < range.startColumn);
  const isAfter =
    line > range.endLineNumber ||
    (line === range.endLineNumber && col + 1 > range.endColumn);
  return !isBefore && !isAfter;
};

/** The fixes of what was found in a range, or that change it, each once. */
export function fixesAt(
  diagnostics: readonly ParseDiagnostic[],
  range: Lines,
): DiagnosticFix[] {
  const fixes = new Map<string, DiagnosticFix>();
  for (const found of diagnostics)
    if (
      found.fix &&
      [found, ...found.fix.edits].some((place) => touches(place, range))
    )
      fixes.set(JSON.stringify(found.fix), found.fix);
  return [...fixes.values()];
}
