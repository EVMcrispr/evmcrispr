import type { CompletionItem } from "@evmcrispr/sdk";

import { parsePath, readSegment, type Segment, WILDCARD } from "./path";

/** Every wildcard branch must support the rest of the suggested path. */
function select(values: unknown[], key: Segment): unknown[] {
  const next: unknown[] = [];
  for (const value of values) {
    if (key === WILDCARD) {
      if (!Array.isArray(value)) return [];
      for (const item of value) next.push(item);
    } else {
      const field = readSegment(value, key);
      if (field === undefined) return [];
      next.push(field);
    }
  }
  return next;
}

/**
 * Build completion items for array indices.
 * `labelPrefix` is the full path for the label (e.g. `$.tokens`).
 * `insertBase` is what Monaco's word replacement needs.
 * `bracketOpen` controls whether `[` is included in insertText:
 *   - `true` (default): full bracket `[idx]` (for complete-path case, e.g. `$.tokens`)
 *   - `false`: only `idx]` (for unclosed-bracket case where `[` is already typed)
 */
function arrayIndexItems(
  arr: unknown[],
  labelPrefix: string,
  insertBase: string,
  bracketOpen = true,
): CompletionItem[] {
  const o = bracketOpen ? "[" : "";
  if (arr.length === 0) {
    return [
      {
        label: `${labelPrefix}[*]`,
        insertText: `${insertBase}${o}*]`,
        kind: "field",
        sortPriority: 0,
      },
    ];
  }
  const items: CompletionItem[] = [
    {
      label: `${labelPrefix}[0]`,
      insertText: `${insertBase}${o}0]`,
      kind: "field",
      sortPriority: 0,
    },
  ];
  if (arr.length > 1) {
    const last = arr.length - 1;
    items.push({
      label: `${labelPrefix}[${last}]`,
      insertText: `${insertBase}${o}${last}]`,
      kind: "field",
      sortPriority: 1,
    });
  }
  items.push({
    label: `${labelPrefix}[*]`,
    insertText: `${insertBase}${o}*]`,
    kind: "field",
    sortPriority: 2,
  });
  return items;
}

/**
 * Build completion items for object keys (no type-aware suffix).
 * `labelPrefix` is prepended to labels (e.g. `$.` or `$.tokens[*].`).
 * `insertBase` is prepended to insertText — only the part that falls within
 * the current Monaco word (e.g. `$.` when word is `$.`, or `.` after `]`).
 */
function objectKeyItems(
  objects: Record<string, unknown>[],
  prefix: string,
  labelPrefix: string,
  insertBase: string,
): CompletionItem[] {
  const obj = objects[0];
  return Object.keys(obj)
    .filter(
      (k) =>
        k &&
        !/[.[*]/.test(k) &&
        k.startsWith(prefix) &&
        objects.every((item) => Object.hasOwn(item, k)),
    )
    .map((k, i) => {
      const val = obj[k];
      const isArray = Array.isArray(val);
      const isObject = !isArray && typeof val === "object" && val !== null;
      const detail = isArray
        ? `array[${val.length}]`
        : isObject
          ? "object"
          : typeof val;
      return {
        label: labelPrefix + k,
        insertText: insertBase + k,
        kind: "field" as const,
        detail,
        sortPriority: i,
      };
    });
}

// Characters that break Monaco words (from the evml wordPattern exclusion set)
// relevant inside JSONPath strings.
const WORD_BREAK_RE = /[[\]*]/;

/**
 * Compute the Monaco-aware insert base and label prefix.
 *
 * Monaco replaces the current "word" with insertText. Word boundaries inside
 * a string are determined by characters like `[`, `]`, `*` (which are excluded
 * from the evml wordPattern). So the insertText must only contain text from the
 * current word start onwards, while the label shows the full `$.`-prefixed path.
 *
 * `fullPrefix` is the full path prefix (e.g. `$.tokens[*].`).
 * Returns `insertBase` — the portion of fullPrefix within the current word.
 */
function monacoInsertBase(fullPrefix: string): string {
  let lastBreak = -1;
  for (let i = fullPrefix.length - 1; i >= 0; i--) {
    if (WORD_BREAK_RE.test(fullPrefix[i])) {
      lastBreak = i;
      break;
    }
  }
  return lastBreak === -1 ? fullPrefix : fullPrefix.slice(lastBreak + 1);
}

/** Complete a path at the cursor. Only the part after a Monaco word
 * break replaces the current word, even when the label shows the root. */
export function jsonPathCompletions(
  parsed: unknown,
  rawPath: string,
): CompletionItem[] {
  const open = rawPath.match(/\[[^\]]*$/);
  const path = open ? rawPath.slice(0, open.index) : rawPath;
  let segments: Segment[];
  try {
    segments = parsePath(path);
  } catch {
    return [];
  }
  let label =
    path === "$" || path.startsWith("$.") || path.startsWith("$[")
      ? path
      : path.startsWith("[")
        ? `$${path}`
        : `$.${path}`;
  let values = [parsed];
  let prefix = "";
  for (const [i, key] of segments.entries()) {
    const next = select(values, key);
    // A partial key, or a leaf the user may still be typing.
    if (
      !open &&
      i === segments.length - 1 &&
      typeof key === "string" &&
      !path.endsWith(".") &&
      (!next.length || next.some((v) => v === null || typeof v !== "object"))
    ) {
      prefix = key;
      label = label.slice(0, -prefix.length);
      break;
    }
    values = next;
    if (!values.length) return [];
  }
  if (values.every(Array.isArray)) {
    if (prefix) return [];
    // Only indices present in the shortest selected array are valid.
    const shortest = values.reduce((a, b) => (a.length <= b.length ? a : b));
    if (path === "") label = "$";
    return arrayIndexItems(
      shortest,
      label,
      open ? "" : monacoInsertBase(label),
      !open,
    );
  }
  if (
    open ||
    !values.every(
      (v) => v !== null && typeof v === "object" && !Array.isArray(v),
    )
  )
    return [];
  if (!label.endsWith(".")) label += ".";
  return objectKeyItems(
    values as Record<string, unknown>[],
    prefix,
    label,
    monacoInsertBase(label),
  );
}
