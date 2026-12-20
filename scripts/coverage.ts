/** Which lines each test suite runs: lcov, read and merged. */
import { relative, resolve } from "node:path";

/** Hits by file (from the repo's root), then line. */
export type LineHits = Map<string, Map<number, number>>;

/** An lcov report of a suite run in `cwd`, for the sources of the repo. */
export function parseLcov(text: string, cwd: string, root: string): LineHits {
  const hits: LineHits = new Map();
  let lines: Map<number, number> | undefined;
  for (const row of text.split("\n")) {
    if (row.startsWith("SF:")) {
      const file = relative(root, resolve(cwd, row.slice(3).trim()));
      lines = /^(packages|modules|apps)\/[^/]+\/src\//.test(file)
        ? (hits.get(file) ?? new Map())
        : undefined;
      if (lines) hits.set(file, lines);
    } else if (lines && row.startsWith("DA:")) {
      const [line, count] = row.slice(3).split(",").map(Number);
      lines.set(line, (lines.get(line) ?? 0) + count);
    }
  }
  return hits;
}

export function mergeHits(all: Iterable<LineHits>): LineHits {
  const merged: LineHits = new Map();
  for (const hits of all)
    for (const [file, lines] of hits) {
      const into = merged.get(file) ?? new Map<number, number>();
      merged.set(file, into);
      for (const [line, count] of lines)
        into.set(line, (into.get(line) ?? 0) + count);
    }
  return merged;
}

export function toLcov(hits: LineHits): string {
  return [...hits]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, lines]) => {
      const rows = [...lines].sort(([a], [b]) => a - b);
      const hit = rows.filter(([, count]) => count > 0).length;
      return [
        `SF:${file}`,
        ...rows.map(([line, count]) => `DA:${line},${count}`),
        `LF:${rows.length}`,
        `LH:${hit}`,
        "end_of_record\n",
      ].join("\n");
    })
    .join("");
}
