import { bytes, ErrorException, isTagged, text, unwrap } from "@evmcrispr/sdk";

import type { CompileResult } from "./solcLoader";

/** What @contracts:solidity returns, and `deploy` and `verify --source`
 *  accept: `[bytecode json name compiler]`. */
export type Compilation = [
  bytecode: `0x${string}`,
  standardJson: string,
  qualifiedName: string,
  compiler: string,
];

export function toCompilation(result: CompileResult) {
  return [
    bytes(result.bytecode),
    text(result.standardJson),
    text(result.qualifiedName),
    text(result.compilerLongVersion),
  ];
}

/** Check that a list given to a command is a compilation. */
export function parseCompilation(what: string, value: unknown[]): Compilation {
  if (
    value.length !== 4 ||
    !value.every(
      (item, i) => isTagged(item) && item.kind === (i === 0 ? "Bytes" : "Text"),
    )
  ) {
    throw new ErrorException(
      `${what} is a list, but not the [bytecode json name compiler] that @contracts:solidity returns`,
    );
  }
  return value.map(unwrap) as Compilation;
}
