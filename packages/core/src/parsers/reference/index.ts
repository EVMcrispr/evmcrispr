import type { CommandExpressionNode } from "@evmcrispr/sdk";
import { ErrorException } from "@evmcrispr/sdk";
import wasm from "./_wasm";

/**
 * The parser of the EVML reference implementation, in WebAssembly: the same
 * tree as the parsers of this folder, many times faster. It reads the text
 * command by command, and stops at one it does not accept: that one is read by
 * the parsers here, which say what is wrong with it.
 */

interface Exports {
  memory: WebAssembly.Memory;
  reserve(length: number): number;
  parse(index: number, line: number, lineStart: number): number;
  result(): number;
}

/** A place in a text, in bytes, with its line (from 1) and where that starts. */
export type Place = [index: number, line: number, lineStart: number];

interface Read {
  body: CommandExpressionNode[];
  /** The command that was not read; null at the end of the text. */
  stop: Place | null;
}

let exports: Exports | null | undefined;

/** Undefined where WebAssembly may not be compiled, or not at once: a page
 *  whose policy forbids it. */
function load(): Exports | undefined {
  if (exports === undefined) {
    try {
      const bytes = Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0));
      const module = new WebAssembly.Module(bytes);
      exports = new WebAssembly.Instance(module).exports as unknown as Exports;
    } catch {
      exports = null;
    }
  }
  return exports ?? undefined;
}

const decoder = new TextDecoder();

/** Reads the commands of `text` from a place on. */
export function referenceReader(
  text: Uint8Array,
): ((from: Place) => Read) | undefined {
  const loaded = load();
  if (!loaded) return undefined;
  const at = loaded.reserve(text.length);
  new Uint8Array(loaded.memory.buffer, at, text.length).set(text);
  return (from) => {
    let length = 0;
    try {
      length = loaded.parse(...from);
    } finally {
      // What stopped halfway is not asked again.
      if (!length) exports = null;
    }
    if (!length) throw new ErrorException("the script could not be read");
    return JSON.parse(
      decoder.decode(
        new Uint8Array(loaded.memory.buffer, loaded.result(), length),
      ),
    );
  };
}
