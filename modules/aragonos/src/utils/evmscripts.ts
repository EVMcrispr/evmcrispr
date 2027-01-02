import type { Module, TransactionAction } from "@evmcrispr/sdk";
import {
  asCalls,
  ErrorException,
  getEncodedCall,
  wholeBytes,
} from "@evmcrispr/sdk";
import {
  byteLenParamOf,
  canonicalBytesParam,
  concatenateResolved,
  getSmartCompileContext,
  guardAbiInteger,
  type InputParam,
  isRuntimeValue,
  type Live,
  rawParam,
  runtimeValue,
  smartFunctionData,
  smartValueParam,
  toWord,
  unwrapBytesParam,
  wordPartParam,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { encodeAbiParameters, parseAbiParameters } from "viem";

const CALLSCRIPT_ID = "0x00000001";

/**
 * A call script action.
 */
export interface CallScriptAction {
  /**
   * The action's target.
   */
  to: Address;
  /**
   * The action's calldata.
   */
  data: `0x${string}`;
}

/**
 * Checks whether a EVMScript bytes string is a call script.
 */
export function isCallScript(script: string): boolean {
  // Get script identifier (0x prefix + bytes4)
  const scriptId = script.substring(0, 10);
  return scriptId === CALLSCRIPT_ID;
}

/**
 * Decode a call script bytes string into its actions.
 *
 * Will return an array containing objects with:
 *
 *  - `to`: to address
 *  - `data`: call data
 *
 */
export function decodeCallScript(script: string): CallScriptAction[] {
  if (!isCallScript(script)) {
    throw new Error(`Not a call script: ${script}`);
  }

  wholeBytes(script);
  const segments: CallScriptAction[] = [];
  let cursor = CALLSCRIPT_ID.length;
  while (cursor < script.length) {
    // Each header is a 20-byte target and a 4-byte calldata length.
    if (script.length - cursor < 48)
      throw new ErrorException("Truncated call script header");
    const to: Address = `0x${script.slice(cursor, cursor + 40)}`;
    const length = Number.parseInt(script.slice(cursor + 40, cursor + 48), 16);
    cursor += 48;
    const end = cursor + length * 2;
    if (end > script.length)
      throw new ErrorException("Truncated call script calldata");
    segments.push({ to, data: `0x${script.slice(cursor, end)}` });
    cursor = end;
  }
  return segments;
}

/**
 * Encode a call script
 *
 * Example:
 *
 * input:
 * [
 *  { to: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, data: 0x11111111 },
 *  { to: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, data: 0x2222222222 }
 * ]
 *
 * output:
 * 0x00000001
 *   aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0000000411111111
 *   bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb000000052222222222
 *
 *
 * @param {Array<CallScriptAction>} actions
 * @returns {string}
 */
export function encodeCallScript(actions: CallScriptAction[]): string {
  return actions.reduce((script: string, { to, data }) => {
    const address: Address = encodeAbiParameters(
      parseAbiParameters(["address"]),
      [to as `0x${string}`],
    );
    const dataLength = encodeAbiParameters(parseAbiParameters(["uint32"]), [
      (wholeBytes(data).length - 2) / 2,
    ]);

    return script + address.slice(26) + dataLength.slice(58) + data.slice(2);
  }, CALLSCRIPT_ID);
}

/** The same CallsScript layout with typed execution-time targets and calldata. */
export function encodeSmartCallScript(
  module: Module,
  actions: TransactionAction[],
): string | Live {
  for (const { operation, value, plannedCall } of actions)
    if (operation === 1 || value || plannedCall?.value)
      throw new ErrorException(
        "a forwarder's script cannot hold delegatecalls, or calls that send native value",
      );
  const ctx = getSmartCompileContext(module);
  if (!ctx) return encodeCallScript(asCalls(actions, "forward"));
  const parts: InputParam[] = [rawParam("0x00000001")];
  for (const action of actions) {
    const call = getEncodedCall(action);
    const target = call?.target ?? action.to;
    if (!target) throw new ErrorException("CallsScript requires a target");
    const data = call
      ? smartFunctionData(module, {
          abi: [call.abi],
          functionName: call.abi.name,
          args: call.args,
        })
      : (action.data ?? "0x");
    parts.push(
      unwrapBytesParam(
        ctx,
        wordPartParam(
          ctx,
          smartValueParam(ctx, { type: "address" }, target),
          12n,
          20n,
        ),
      ),
    );
    const length = isRuntimeValue(data)
      ? byteLenParamOf(ctx, data.param)
      : rawParam(toWord(BigInt((wholeBytes(data).length - 2) / 2)));
    parts.push(
      unwrapBytesParam(
        ctx,
        wordPartParam(
          ctx,
          guardAbiInteger(ctx, length, "Uint", "uint32"),
          28n,
          4n,
        ),
      ),
    );
    parts.push(
      isRuntimeValue(data)
        ? unwrapBytesParam(ctx, data.param)
        : rawParam(data as `0x${string}`),
    );
  }
  return runtimeValue(
    canonicalBytesParam(ctx, concatenateResolved(ctx, parts)),
    { type: "bytes" },
    ctx.interpreters.batchContext!.smartState!.plan.salt,
  );
}
