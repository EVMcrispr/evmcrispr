import { ErrorException } from "@evmcrispr/sdk";

export const WILDCARD = Symbol("*");
export type Segment = string | number | typeof WILDCARD;

export function parsePath(path: string): Segment[] {
  if (path === "$" || path.startsWith("$.") || path.startsWith("$["))
    path = path.slice(1);
  const segments: Segment[] = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === ".") {
      i++;
      continue;
    }
    if (path[i] === "[") {
      const close = path.indexOf("]", i);
      if (close === -1)
        throw new ErrorException("@json: unclosed bracket in path");
      const inner = path.slice(i + 1, close).trim();
      if (inner === "*") {
        segments.push(WILDCARD);
      } else {
        const idx = Number(inner);
        if (!/^-?\d+$/.test(inner) || !Number.isSafeInteger(idx)) {
          throw new ErrorException(`@json: invalid index "${inner}" in path`);
        }
        segments.push(idx);
      }
      i = close + 1;
      continue;
    }
    if (path[i] === "*") {
      segments.push(WILDCARD);
      i++;
      continue;
    }
    let end = i;
    while (
      end < path.length &&
      path[end] !== "." &&
      path[end] !== "[" &&
      path[end] !== "*"
    )
      end++;
    if (end > i) segments.push(path.slice(i, end));
    i = end;
  }
  return segments;
}

function resolve(current: unknown, segments: Segment[], from: number): unknown {
  for (let i = from; i < segments.length; i++) {
    const seg = segments[i];

    if (seg === WILDCARD) {
      if (!Array.isArray(current)) {
        throw new ErrorException("@json: wildcard [*] requires an array");
      }
      return current.map((item) => resolve(item, segments, i + 1));
    }

    if (current == null) {
      throw new ErrorException(
        `@json: cannot access "${String(seg)}" on ${current}`,
      );
    }
    current = readSegment(current, seg);
  }
  return current;
}

export function readSegment(current: unknown, seg: string | number): unknown {
  if (current == null) return undefined;
  const key =
    typeof seg === "number" && seg < 0 && Array.isArray(current)
      ? current.length + seg
      : seg;
  return Object.hasOwn(current, key)
    ? (current as Record<string, unknown>)[key]
    : undefined;
}

export function navigatePath(obj: unknown, path: string): unknown {
  return resolve(obj, parsePath(path), 0);
}
