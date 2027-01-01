import type { Address, Hex } from "viem";
import {
  decodeAbiParameters,
  decodeErrorResult,
  decodeFunctionData,
  encodeFunctionData,
  parseAbi,
} from "viem";
import { CORE_ADDRESS } from "./addresses";
import type { ComposableExecution, InputParam } from "./erc8211";
import {
  FETCHER_TYPE,
  fixedCallFields,
  PARAM_TYPE,
  rawParam,
  staticCallParam,
  toWord,
} from "./erc8211";
import { firstWordOf, targetRead } from "./unchecked-words";

/**
 * ABI of the ERC-8211-speaking primitives of the Assertions core (v2.0).
 * The frozen core owns everything that holds unresolved `InputParam`
 * operands: selection (`resolve`, `pick`, `nav`), call construction
 * (`chain`, `read`, `get`, `gather`) and resolution control (`cond`,
 * `orElse`, `isValid`, `revertData`). Operands nest recursively through STATIC_CALL fetchers
 * pointed back at the core address. Enums travel as uint8.
 */
export const CORE_ABI = parseAbi([
  "struct Constraint { uint8 constraintType; bytes referenceData; }",
  "struct InputParam { uint8 paramType; uint8 fetcherType; bytes paramData; Constraint[] constraints; }",
  "function resolve(InputParam param) view",
  "function pick(InputParam param, int256 wordIndex) view returns (bytes32)",
  "function nav(InputParam a, string retTypes, int256[] path) view",
  "function chain(InputParam start, bytes[] calls) view",
  "function read(InputParam target, bytes4 selector, InputParam[] args) view",
  "function get(InputParam target, bytes4 selector, string argumentTypes, InputParam[] args) view",
  "function gather(InputParam[] args) view returns (bytes[])",
  "function cond(InputParam c, InputParam then_, InputParam else_) view",
  "function orElse(InputParam a, InputParam b) view",
  "function isValid(InputParam a) view returns (uint256)",
  "function revertData(InputParam a, bytes4 expectedSelector) view",
]);

const CONSTRAINT_FAILED_ABI = parseAbi([
  "error ConstraintFailed(string assertion, uint256 entryIndex, uint256 paramIndex, uint256 constraintIndex, uint8 constraintType, bytes32 actual, bytes referenceData)",
]);

/** What the core says of an assertion that was given no message. */
const NO_MESSAGE = "PARAM";

/** The message of the assertion `data` (what a call reverted with) says
 *  does not hold, empty when the script gave it none; undefined when the
 *  call reverted for something else. */
export function failedAssertion(data: Hex | undefined): string | undefined {
  if (!data) return undefined;
  try {
    const { errorName, args } = decodeErrorResult({
      abi: CONSTRAINT_FAILED_ABI,
      data,
    });
    // viem decodes `Error(string)` and `Panic` with any ABI.
    if (errorName !== "ConstraintFailed") return undefined;
    const message = String(args[0]);
    return message === NO_MESSAGE ? "" : message;
  } catch {
    return undefined;
  }
}

/** Sentinel path entry (Assertions.LEN = type(int256).min): as the last
 *  entry of a nav path it selects the decoded LENGTH of the dynamic value
 *  the preceding steps navigate to. */
export const LEN_STEP = -(1n << 255n);

/** Sentinel path entry (Assertions.PAYLOAD = type(int256).min + 1): as the
 *  last entry of a nav path it selects the raw PAYLOAD of the string or
 *  bytes value the preceding steps navigate to — exact byte length, no
 *  envelope, no padding. A nav over the result re-enters the payload with
 *  an ordinary descriptor. */
export const PAYLOAD_STEP = LEN_STEP + 1n;

type CoreFn =
  | "resolve"
  | "pick"
  | "nav"
  | "chain"
  | "read"
  | "get"
  | "gather"
  | "cond"
  | "orElse"
  | "isValid"
  | "revertData";

/** Encode a call to a core ERC-8211 primitive. */
export function encodeCore(
  functionName: CoreFn,
  args: readonly unknown[],
): Hex {
  return encodeFunctionData({
    abi: CORE_ABI,
    functionName,
    args,
  } as Parameters<typeof encodeFunctionData>[0]);
}

/** Encode `resolve(param)` — raw passthrough of a resolved value. */
export function encodeResolve(param: InputParam): Hex {
  return encodeCore("resolve", [param]);
}

/** Encode `pick(param, wordIndex)` — a raw 32-byte word of the resolved
 *  value (signed index, negative = from the end). */
export function encodePick(param: InputParam, wordIndex: bigint): Hex {
  return encodeCore("pick", [param, wordIndex]);
}

/** Encode `nav(a, retTypes, path)` — typed navigation of the resolved
 *  value: one index per nesting level, negative = from the end, LEN_STEP
 *  as the final entry selects the navigated value's decoded length. */
export function encodeNav(
  a: InputParam,
  retTypes: string,
  path: readonly bigint[],
): Hex {
  return encodeCore("nav", [a, retTypes, [...path]]);
}

/** Encode `chain(start, calls)` — staticcalls across runtime-resolved
 *  addresses: `start` resolves to the first hop's target, each hop's first
 *  return word is the next target, the last hop's returndata passes through.
 *  A checked address read as `start` goes in raw: `chain` checks it. */
export function encodeChain(start: InputParam, calls: readonly Hex[]): Hex {
  return encodeCore("chain", [targetRead(start), [...calls]]);
}

/** Encode `read(target, selector, args)` — a staticcall constructed at
 *  judge time: calldata is the selector followed by each arg's FULL
 *  resolved bytes in order (ERC-8211 CALL_DATA routing). Args are calldata
 *  SEGMENTS, not necessarily one per Solidity argument: a RAW_BYTES segment
 *  carries any literal span, a STATIC_CALL segment computes a span
 *  on-chain. In error reporting the target is operand 0, args[i] operand
 *  i + 1. A checked address read as `target` goes in raw: `read` checks it. */
export function encodeRead(
  target: InputParam,
  selector: Hex,
  args: readonly InputParam[],
): Hex {
  return encodeCore("read", [targetRead(target), selector, [...args]]);
}

/** Encode `read(operators, selector, args)` — an Operations call composed
 *  from unresolved operands: the core resolves each operand and splices
 *  the values after the selector, then staticcalls the Operations contract
 *  and raw-returns the result. Nothing follows the last one, so it needs no
 *  cut to one word: Operations reads no further. */
export function encodeOpRead(
  operators: Address,
  selector: Hex,
  args: readonly InputParam[],
): Hex {
  return encodeRead(
    rawParam(toWord(BigInt(operators))),
    selector,
    args.map((arg, i) => (i === args.length - 1 ? firstWordOf(arg) : arg)),
  );
}

/** Encode `get(target, selector, argumentTypes, args)` — a staticcall
 *  constructed at judge time from WHOLE canonical values: the core
 *  resolves the target and each argument once, in its own frame, and
 *  encodes the argument tuple `argumentTypes` describes (AbiCodec's
 *  descriptor grammar, e.g. `"(string,string)"`) after the selector. The
 *  destination sees the core as `msg.sender`, as with `read`. In error
 *  reporting the target is operand 0, args[i] operand i + 1; a value that
 *  does not fit its declared type reverts with AbiCodec's component
 *  errors naming the argument index. */
export function encodeGet(
  target: InputParam,
  selector: Hex,
  argumentTypes: string,
  args: readonly InputParam[],
): Hex {
  return encodeCore("get", [
    targetRead(target),
    selector,
    argumentTypes,
    [...args],
  ]);
}

/** Encode `gather(args)` — each operand resolved once, in-frame, the raw
 *  results returned as a canonical `bytes[]` value (one element per
 *  operand, taken as-is). The way to assemble the values list of
 *  Operations' `concat`/`encodeBytes` or a Collections values array from
 *  operands only known at judge time. */
export function encodeGather(args: readonly InputParam[]): Hex {
  return encodeCore("gather", [[...args]]);
}

/** `get(...)` as a STATIC_CALL operand at the core. */
export function getParam(
  core: Address,
  target: InputParam,
  selector: Hex,
  argumentTypes: string,
  args: readonly InputParam[],
): InputParam {
  return staticCallParam(
    core,
    encodeGet(target, selector, argumentTypes, args),
  );
}

/** `gather(args)` as a STATIC_CALL operand at the core: a canonical
 *  `bytes[]` whose elements are the operands' resolved bytes. */
export function gatherParam(
  core: Address,
  args: readonly InputParam[],
): InputParam {
  return staticCallParam(core, encodeGather(args));
}

/** Encode `cond(c, then, else)` — the lazy conditional: only the winning
 *  branch is resolved and its bytes pass through raw. A checked narrow
 *  read as `c` stays checked: a word out of its type's range reverts
 *  rather than choosing a branch. */
export function encodeCond(
  c: InputParam,
  then_: InputParam,
  else_: InputParam,
): Hex {
  return encodeCore("cond", [firstWordOf(c), then_, else_]);
}

/** Recover the active branch only when every input matches the compiler's
 *  conditional wrapper, including the predicate and the empty fallback. */
export function conditionalCallFields(
  execution: ComposableExecution,
  predicate: InputParam,
) {
  try {
    const inputParams: InputParam[] = [];
    for (const outer of execution.inputParams) {
      if (
        outer.fetcherType !== FETCHER_TYPE.StaticCall ||
        outer.constraints.length
      )
        return;
      const [, data] = decodeAbiParameters(
        [{ type: "address" }, { type: "bytes" }],
        outer.paramData,
      );
      const call = decodeFunctionData({ abi: CORE_ABI, data });
      if (call.functionName !== "cond") return;
      const input = {
        ...call.args[1],
        constraints: [...call.args[1].constraints],
      };
      if (input.paramType !== outer.paramType) return;
      const empty = rawParam(
        outer.paramType === PARAM_TYPE.CallData ? "0x" : toWord(0n),
      );
      const expected = staticCallParam(
        CORE_ADDRESS,
        encodeCond(predicate, input, empty),
      );
      if (outer.paramData.toLowerCase() !== expected.paramData.toLowerCase())
        return;
      inputParams.push(input);
    }
    return fixedCallFields({ ...execution, inputParams });
  } catch {
    return;
  }
}

/** Encode `orElse(a, b)` — resolve `a`; any revert selects `b`. */
export function encodeOrElse(a: InputParam, b: InputParam): Hex {
  return encodeCore("orElse", [a, b]);
}

/** Encode `isValid(a)` — 1 when `a` resolves AND passes its constraints,
 *  else 0. */
export function encodeIsValid(a: InputParam): Hex {
  return encodeCore("isValid", [a]);
}

/** Encode `revertData(a, expectedSelector)` — the revert data of a call
 *  that MUST fail. With a non-zero selector the first four bytes must
 *  match and are stripped, leaving the error's arguments word-aligned for
 *  `pick`/`nav`; a zero selector accepts any revert and passes the data
 *  through whole. A success (`DidNotRevert`) or a selector mismatch
 *  (`UnexpectedRevertData`) reverts instead of resolving. */
export function encodeRevertData(a: InputParam, expectedSelector: Hex): Hex {
  return encodeCore("revertData", [a, expectedSelector]);
}
