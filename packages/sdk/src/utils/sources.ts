/**
 * The sources a compiler is given: a root, and every file it reaches through
 * imports, fetched before compiling. A file is named by its URL, or by the
 * path of an npm package pinned to an exact version, whose tarball is checked
 * against the registry's hash.
 */
import { ErrorException } from "../errors";
import { type FetchContext, fetchFile } from "./artifacts";
import {
  fetchNpmLatestVersion,
  fetchVerifiedNpmFile,
  parseNpmFileSpec,
  parseNpmPackageName,
} from "./npmRegistry";

const MAX_SOURCES = 200;

type Statement = RegExp | ((source: string) => Iterable<string>);

/** How a language names the other files a source needs. */
export interface SourceLanguage<S extends Statement = RegExp> {
  /** What an error starts with, e.g. `"@solidity: "`. */
  errorPrefix: string;
  /** What its statement is called. */
  link: "import" | "include";
  /** Finds each path, by a global pattern's first group or a language reader. */
  statement: S;
  /** What to do about a relative path in a source that is at no URL. */
  inlineHint: string;
  /** The package an error gives as its example when the path names none. */
  examplePackage: string;
}

export const isSourceUrl = (source: string): boolean =>
  /^(https?|ipfs):\/\//.test(source);

/** `path` without its `.` and `..` segments. */
function normalizeSegments(
  path: string,
  lang: SourceLanguage<Statement>,
): string {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") out.push(segment);
    else if (out.pop() === undefined)
      throw new ErrorException(
        `${lang.errorPrefix}${lang.link} path escapes its package root: ${path}`,
      );
  }
  return out.join("/");
}

/** The name of the source that `path` means when `from` asks for it. */
export function resolveSource(
  path: string,
  from: string,
  lang: SourceLanguage<Statement>,
): string {
  if (isSourceUrl(path)) return path;
  // npm-style: @scope/pkg@x.y.z/path/File.sol
  if (!/^\.\.?\//.test(path)) return normalizeSegments(path, lang);
  if (isSourceUrl(from)) return new URL(path, from).href;
  if (!from.includes("/"))
    throw new ErrorException(
      `${lang.errorPrefix}relative ${lang.link} "${path}" is not supported in inline source — ${lang.inlineHint}`,
    );
  return normalizeSegments(
    `${from.slice(0, from.lastIndexOf("/"))}/${path}`,
    lang,
  );
}

/** The text of a source at a URL. */
export const fetchSource = async (
  url: string,
  ctx: FetchContext,
): Promise<string> =>
  new TextDecoder().decode(await fetchFile(url, "the source", ctx));

async function fetchPackaged(
  name: string,
  lang: SourceLanguage<Statement>,
): Promise<string> {
  // An exact version is immutable, so what is fetched can be verified.
  const spec = parseNpmFileSpec(name);
  if (!spec) {
    const pkg = parseNpmPackageName(name) ?? lang.examplePackage;
    const latest = await fetchNpmLatestVersion(pkg).catch(() => undefined);
    throw new ErrorException(
      `${lang.errorPrefix}${lang.link} "${name}" must pin an exact package version, e.g. ${pkg}@${latest ?? "x.y.z"}/… — unpinned npm content cannot be verified`,
    );
  }
  try {
    return new TextDecoder().decode(await fetchVerifiedNpmFile(spec));
  } catch (err) {
    throw new ErrorException(
      `${lang.errorPrefix}fetching ${name}: ${(err as Error).message ?? err}`,
    );
  }
}

function* sourcePaths(source: string, statement: Statement) {
  if (typeof statement === "function") yield* statement(source);
  else for (const [, path] of source.matchAll(statement)) yield path;
}

/** The root and every source it reaches, by name. `onFetch` is told of each
 *  one before it is fetched, with how many there are by then. */
export async function collectSources(
  root: { name: string; source: string },
  lang: SourceLanguage<Statement>,
  ctx: FetchContext,
  onFetch?: (name: string, done: number) => void,
): Promise<Record<string, string>> {
  const sources = new Map([[root.name, root.source]]);
  // A map is walked in order, with what is added on the way.
  for (const [from, source] of sources) {
    for (const path of sourcePaths(source, lang.statement)) {
      const name = resolveSource(path, from, lang);
      if (sources.has(name)) continue;
      if (sources.size >= MAX_SOURCES)
        throw new ErrorException(
          `${lang.errorPrefix}${lang.link} graph exceeds ${MAX_SOURCES} files`,
        );
      onFetch?.(name, sources.size);
      sources.set(
        name,
        isSourceUrl(name)
          ? await fetchSource(name, { ...ctx, errorPrefix: lang.errorPrefix })
          : await fetchPackaged(name, lang),
      );
    }
  }
  return Object.fromEntries(sources);
}
