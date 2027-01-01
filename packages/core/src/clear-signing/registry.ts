import { type ClearSigningCopy, COPY_VERSION } from "./types";

let loaded: Promise<ClearSigningCopy | undefined> | undefined;

/** The copy of the registry that ships with EVMcrispr, in a file of its own
 *  that is read the first time it is asked for. Undefined when it cannot be
 *  read: calls are then shown by their ABI. */
export function clearSigningCopy(): Promise<ClearSigningCopy | undefined> {
  loaded ??= read().catch(() => undefined);
  return loaded;
}

async function read(): Promise<ClearSigningCopy | undefined> {
  const { default: text } = await import("./_registry");
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const json = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const copy = (await new Response(json).json()) as ClearSigningCopy;
  return copy.version === COPY_VERSION ? copy : undefined;
}
