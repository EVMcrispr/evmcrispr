import { readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { merge } from "./compile";

/** A file of a checkout of the registry, joined with what it includes. The
 *  registry is written by others: nothing outside of it is read. */
export function readDescriptor(root: string, path: string, depth = 0): any {
  if (depth > 5) throw new Error(`${path}: too many files that include others`);
  const file = inside(root, path);
  const { includes, ...own } = JSON.parse(readFileSync(file, "utf8"));
  if (!includes) return own;
  if (typeof includes !== "string" || /^\w+:/.test(includes))
    throw new Error(`${path}: includes ${includes}`);
  const included = relative(root, normalize(join(dirname(file), includes)));
  return merge(readDescriptor(root, included, depth + 1), own);
}

function inside(root: string, path: string): string {
  const file = normalize(join(root, path));
  if (relative(root, file).startsWith(".."))
    throw new Error(`${path} is outside of the registry`);
  return file;
}
