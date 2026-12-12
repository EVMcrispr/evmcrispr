import { ErrorException } from "@evmcrispr/sdk";
import { isHex } from "viem";
import type { CompileResult } from "./solcLoader";

/** What @contracts:solidity returns, and `deploy` and `verify --source`
 *  accept: `[bytecode json name compiler]`. */
export type Compilation = [
  bytecode: `0x${string}`,
  standardJson: string,
  qualifiedName: string,
  compiler: string,
];

export function toCompilation(result: CompileResult): Compilation {
  return [
    result.bytecode,
    result.standardJson,
    result.qualifiedName,
    result.compilerLongVersion,
  ];
}

/** Check that a list given to a command is a compilation. */
export function parseCompilation(what: string, value: unknown[]): Compilation {
  if (
    value.length !== 4 ||
    !value.every((item) => typeof item === "string") ||
    !isHex(value[0])
  ) {
    throw new ErrorException(
      `${what} is a list, but not the [bytecode json name compiler] that @contracts:solidity returns`,
    );
  }
  return value as Compilation;
}
