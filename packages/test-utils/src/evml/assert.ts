/**
 * Decoders for `assert` actions — the shared vocabulary of the
 * on-chain (`!`) helper-face tests. Module suites pin the emitted
 * calldata byte-exactly: every fold template, ABI offset and envelope
 * splice is validated against the recipes' documented layout.
 */
import { isTransactionAction } from "@evmcrispr/sdk";
import { CORE_ABI, CORE_ADDRESS, FETCHER_TYPE } from "@evmcrispr/sdk/onchain";
import {
  ASSERTIONS_ABI,
  COLLECTION_SELECTORS,
  COLLECTIONS_ADDRESS,
  CONSTRAINT_TYPE,
  OPERATIONS_ADDRESS,
} from "@evmcrispr/sdk/onchain/compiler";
import { expect } from "chai";
import type { Address, Hex } from "viem";
import {
  decodeAbiParameters,
  decodeFunctionData,
  getAddress,
  keccak256,
  numberToHex,
  stringToHex,
  toFunctionSelector,
} from "viem";

const WORD_MASK = (1n << 256n) - 1n;

/** A value as its raw 32-byte word (negatives as two's complement). */
export const word = (v: bigint): Hex =>
  numberToHex(v & WORD_MASK, { size: 32 });

export interface DecodedConstraint {
  constraintType: number;
  referenceData: Hex;
}

export interface DecodedParam {
  paramType: number;
  fetcherType: number;
  paramData: Hex;
  constraints: readonly DecodedConstraint[];
}

export function selectorOf(signature: string): Hex {
  return toFunctionSelector(`function ${signature}`);
}

/** keccak256 of a string's raw UTF-8 payload bytes — what `hash` computes
 *  over a spliced live string return. */
export const stringDigest = (s: string): Hex => keccak256(stringToHex(s));

export interface AssertDecoders {
  theAction(actions: any[], to?: Address): any;
  /** Decode the emitted action as assertParam(param[, message]). */
  decodeAssert(
    actions: any[],
    to?: Address,
  ): { param: DecodedParam; message: string };
  /** Decode a STATIC_CALL param's (target, calldata). */
  staticCallOf(param: DecodedParam): { target: Address; data: Hex };
  /** Decode a param as a core-primitive call (STATIC_CALL to the core). */
  core(
    param: DecodedParam,
    at?: Address,
  ): ReturnType<typeof decodeFunctionData>;
  /** A param pointed straight at the Operations contract — its calldata. */
  opsDirect(param: DecodedParam, at?: Address): Hex;
  /** A narrow read checked for its declared type: `nav` over `retTypes`
   *  along `path`. Returns the read it checks. */
  checkedReadOf(
    param: DecodedParam,
    retTypes: string,
    path?: readonly bigint[],
  ): DecodedParam;
  /** A read cut to its first word, as it goes into calldata: `pick(read, 0)`.
   *  Returns the read. */
  cutReadOf(param: DecodedParam): DecodedParam;
  expectConstraint(
    param: DecodedParam,
    type: keyof typeof CONSTRAINT_TYPE,
    value: bigint,
  ): void;
  expectIn(param: DecodedParam, lower: bigint, upper: bigint): void;
  expectRawWord(param: DecodedParam, value: bigint): void;
  /** Decode a param as core.read: target, selector, calldata segments. */
  /** Decode a constructed call on either core host: `read` (calldata
   *  segments) or `get` (whole canonical arguments, with the tuple
   *  descriptor they are encoded under). */
  readOf(param: DecodedParam): {
    host: "read" | "get";
    target: DecodedParam;
    selector: Hex;
    argumentTypes?: string;
    segments: readonly DecodedParam[];
  };
  /** Decode a param as read(operators, opSignature, args). */
  opReadOf(param: DecodedParam, signature: string): readonly DecodedParam[];
  /** A binary operator read judged EQ 1. */
  expectOpJudge(
    param: DecodedParam,
    signature: string,
  ): { a: DecodedParam; b: DecodedParam };
}

/** Build the decoder set against the canonical core/operators addresses —
 *  the only ones a compiled expression ever targets. A suite that installs
 *  the contracts somewhere else passes those addresses instead. */
export function createAssertDecoders(
  addresses: { assertions: Address; operators: Address } = {
    assertions: CORE_ADDRESS,
    operators: OPERATIONS_ADDRESS,
  },
): AssertDecoders {
  const ASSERTIONS = getAddress(addresses.assertions);
  const OPERATIONS = getAddress(addresses.operators);

  const theAction = (actions: any[], to: Address = ASSERTIONS) => {
    expect(actions).to.have.lengthOf(1);
    const action = actions[0];
    expect(isTransactionAction(action), "expected a transaction action").to.be
      .true;
    expect(action.readOnly, "expected readOnly flag").to.equal(true);
    expect(getAddress(action.to)).to.equal(to);
    return action;
  };

  const decodeAssert = (actions: any[], to: Address = ASSERTIONS) => {
    const action = theAction(actions, to);
    const { functionName, args } = decodeFunctionData({
      abi: ASSERTIONS_ABI,
      data: action.data,
    });
    expect(functionName).to.equal("assertParam");
    return {
      param: args[0] as unknown as DecodedParam,
      message: (args.length > 1 ? args[1] : "") as string,
    };
  };

  const staticCallOf = (param: DecodedParam) => {
    expect(param.fetcherType, "expected a STATIC_CALL fetcher").to.equal(
      FETCHER_TYPE.StaticCall,
    );
    const [target, data] = decodeAbiParameters(
      [{ type: "address" }, { type: "bytes" }],
      param.paramData,
    ) as [Address, Hex];
    return { target: getAddress(target), data };
  };

  const core = (param: DecodedParam, at: Address = ASSERTIONS) => {
    const { target, data } = staticCallOf(param);
    expect(target).to.equal(at);
    return decodeFunctionData({ abi: CORE_ABI, data });
  };

  const opsDirect = (param: DecodedParam, at: Address = OPERATIONS): Hex => {
    const { target, data } = staticCallOf(param);
    expect(target).to.equal(at);
    return data;
  };

  const checkedReadOf = (
    param: DecodedParam,
    retTypes: string,
    path: readonly bigint[] = [0n],
  ): DecodedParam => {
    const nav = core(param);
    expect(nav.functionName).to.equal("nav");
    expect(nav.args![1]).to.equal(retTypes);
    expect(nav.args![2]).to.deep.equal([...path]);
    return nav.args![0] as unknown as DecodedParam;
  };

  const cutReadOf = (param: DecodedParam): DecodedParam => {
    const pick = core(param);
    expect(pick.functionName).to.equal("pick");
    expect(pick.args![1]).to.equal(0n);
    return pick.args![0] as unknown as DecodedParam;
  };

  const expectConstraint = (
    param: DecodedParam,
    type: keyof typeof CONSTRAINT_TYPE,
    value: bigint,
  ) => {
    expect(param.constraints).to.have.lengthOf(1);
    const c = param.constraints[0];
    expect(c.constraintType).to.equal(CONSTRAINT_TYPE[type]);
    expect(BigInt(c.referenceData)).to.equal(value & WORD_MASK);
  };

  const expectIn = (param: DecodedParam, lower: bigint, upper: bigint) => {
    expect(param.constraints).to.have.lengthOf(1);
    const c = param.constraints[0];
    expect(c.constraintType).to.equal(CONSTRAINT_TYPE.In);
    expect(c.referenceData).to.equal(
      `0x${word(lower).slice(2)}${word(upper).slice(2)}`,
    );
  };

  const expectRawWord = (param: DecodedParam, value: bigint) => {
    expect(param.fetcherType).to.equal(FETCHER_TYPE.RawBytes);
    expect(BigInt(param.paramData)).to.equal(value & WORD_MASK);
  };

  /** Decode a constructed call on either core host. A `read` yields its
   *  calldata segments; a `get` yields its whole-value arguments in the
   *  same slot, plus the argument tuple descriptor. */
  const readOf = (param: DecodedParam) => {
    const call = core(param);
    if (call.functionName === "get") {
      return {
        host: "get" as const,
        target: call.args[0] as unknown as DecodedParam,
        selector: call.args[1] as Hex,
        argumentTypes: call.args[2] as string,
        segments: call.args[3] as unknown as readonly DecodedParam[],
      };
    }
    expect(call.functionName).to.equal("read");
    return {
      host: "read" as const,
      target: call.args[0] as unknown as DecodedParam,
      selector: call.args[1] as Hex,
      argumentTypes: undefined,
      segments: call.args[2] as unknown as readonly DecodedParam[],
    };
  };

  const opReadOf = (param: DecodedParam, signature: string) => {
    const { target, selector, segments } = readOf(param);
    expectRawWord(
      target,
      BigInt(
        COLLECTION_SELECTORS.has(selector) ? COLLECTIONS_ADDRESS : OPERATIONS,
      ),
    );
    expect(selector).to.equal(selectorOf(signature));
    return segments;
  };

  const expectOpJudge = (param: DecodedParam, signature: string) => {
    expectConstraint(param, "Eq", 1n);
    const args = opReadOf(param, signature);
    expect(args).to.have.lengthOf(2);
    return { a: args[0], b: args[1] };
  };

  return {
    theAction,
    decodeAssert,
    staticCallOf,
    core,
    opsDirect,
    checkedReadOf,
    cutReadOf,
    expectConstraint,
    expectIn,
    expectRawWord,
    readOf,
    opReadOf,
    expectOpJudge,
  };
}
