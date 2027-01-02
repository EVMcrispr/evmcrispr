import "../../setup";
import { isTransactionAction } from "@evmcrispr/sdk";
import { CORE_ABI, CORE_ADDRESS, FETCHER_TYPE } from "@evmcrispr/sdk/onchain";
import {
  ASSERTIONS_ABI,
  CONSTRAINT_TYPE,
  LEN_STEP,
  OPERATIONS_ADDRESS,
} from "@evmcrispr/sdk/onchain/compiler";
import { expect } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import {
  type Address,
  decodeAbiParameters,
  decodeFunctionData,
  encodePacked,
  getAddress,
  keccak256,
  numberToHex,
  stringToHex,
  toFunctionSelector,
  zeroAddress,
} from "viem";

// The canonical deployments: identical on every chain and no longer
// overridable, so the compiled calldata a test decodes is byte-for-byte
// what production emits.
const ASSERTIONS = getAddress(CORE_ADDRESS);
const OPERATIONS = getAddress(OPERATIONS_ADDRESS);
const TOKEN = getAddress("0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2");
const HOLDER = getAddress("0xd8da6bf26964af9d7eed9e03e53415d37aa96045");
// DAI on gnosis in the mocked token list.
const DAI = getAddress("0x44fA8E6f47987339850636F88629646662444217");
// Distinct targets for the nested live-call examples.
const A = getAddress("0xa111111111111111111111111111111111111111");
const B = getAddress("0xb222222222222222222222222222222222222222");
const C = getAddress("0xc333333333333333333333333333333333333333");
const D = getAddress("0xd444444444444444444444444444444444444444");
const ME = getAddress("0xe555555555555555555555555555555555555555");

const preamble = `load lang\nload receipts\nload math\nload contracts`;

const WORD_MASK = (1n << 256n) - 1n;
const word = (v: bigint) => numberToHex(v & WORD_MASK, { size: 32 });

interface Constraint {
  constraintType: number;
  referenceData: `0x${string}`;
}
interface Param {
  paramType: number;
  fetcherType: number;
  paramData: `0x${string}`;
  constraints: readonly Constraint[];
}

function selectorOf(signature: string): `0x${string}` {
  return toFunctionSelector(`function ${signature}`);
}

function theAction(actions: any[], to: Address) {
  expect(actions).to.have.lengthOf(1);
  const action = actions[0];
  expect(isTransactionAction(action), "expected a transaction action").to.be
    .true;
  expect(action.readOnly, "expected readOnly flag").to.equal(true);
  expect(getAddress(action.to)).to.equal(to);
  return action;
}

/** Decode the emitted action as assertParam(param[, message]). */
function decodeAssert(
  actions: any[],
  to: Address = ASSERTIONS,
): { param: Param; message: string } {
  const action = theAction(actions, to);
  const { functionName, args } = decodeFunctionData({
    abi: ASSERTIONS_ABI,
    data: action.data,
  });
  expect(functionName).to.equal("assertParam");
  return {
    param: args[0] as unknown as Param,
    message: (args.length > 1 ? args[1] : "") as string,
  };
}

/** Decode a STATIC_CALL param's (target, calldata). */
function staticCallOf(param: Param): { target: Address; data: `0x${string}` } {
  expect(param.fetcherType, "expected a STATIC_CALL fetcher").to.equal(
    FETCHER_TYPE.StaticCall,
  );
  const [target, data] = decodeAbiParameters(
    [{ type: "address" }, { type: "bytes" }],
    param.paramData,
  ) as [Address, `0x${string}`];
  return { target: getAddress(target), data };
}

/** Decode a param as a core-primitive call (STATIC_CALL to the core). */
function core(param: Param, at: Address = ASSERTIONS) {
  const { target, data } = staticCallOf(param);
  expect(target).to.equal(at);
  return decodeFunctionData({ abi: CORE_ABI, data });
}

/** A read cut to its first word, as it goes into calldata: `pick(read, 0)`. */
function cutReadOf(param: Param): Param {
  const pick = core(param);
  expect(pick.functionName).to.equal("pick");
  expect(pick.args![1]).to.equal(0n);
  return pick.args![0] as unknown as Param;
}

/** A param pointed straight at the Operations contract (an argument-free
 *  or literal-argument read, no core wrapper) — returns its calldata. */
function opsDirect(param: Param, at: Address = OPERATIONS): `0x${string}` {
  const { target, data } = staticCallOf(param);
  expect(target).to.equal(at);
  return data;
}

function expectConstraint(
  param: Param,
  type: keyof typeof CONSTRAINT_TYPE,
  value: bigint,
) {
  expect(param.constraints).to.have.lengthOf(1);
  const c = param.constraints[0];
  expect(c.constraintType).to.equal(CONSTRAINT_TYPE[type]);
  expect(BigInt(c.referenceData)).to.equal(value & WORD_MASK);
}

function expectIn(param: Param, lower: bigint, upper: bigint) {
  expect(param.constraints).to.have.lengthOf(1);
  const c = param.constraints[0];
  expect(c.constraintType).to.equal(CONSTRAINT_TYPE.In);
  expect(c.referenceData).to.equal(
    `0x${word(lower).slice(2)}${word(upper).slice(2)}`,
  );
}

function expectRawWord(param: Param, value: bigint) {
  expect(param.fetcherType).to.equal(FETCHER_TYPE.RawBytes);
  expect(BigInt(param.paramData)).to.equal(value & WORD_MASK);
}

/** Decode a constructed call on either core host. A `read` yields the
 *  runtime-resolved target, the 4-byte selector and the calldata segments
 *  the judge concatenates; a `get` yields its whole-value arguments in
 *  the same slot plus the argument tuple descriptor. */
function readOf(param: Param): {
  host: "read" | "get";
  target: Param;
  selector: `0x${string}`;
  argumentTypes?: string;
  segments: readonly Param[];
} {
  const call = core(param);
  if (call.functionName === "get") {
    return {
      host: "get",
      target: call.args[0] as unknown as Param,
      selector: call.args[1] as `0x${string}`,
      argumentTypes: call.args[2] as string,
      segments: call.args[3] as unknown as readonly Param[],
    };
  }
  expect(call.functionName).to.equal("read");
  return {
    host: "read",
    target: call.args[0] as unknown as Param,
    selector: call.args[1] as `0x${string}`,
    segments: call.args[2] as unknown as readonly Param[],
  };
}

/** The live canonical arguments of a constructed call. Through `get`
 *  (more than one runtime-sized live) they are the call's arguments under
 *  `descriptor`; through `read` (one live envelope spliced last with a
 *  literal offset) they are the non-literal segments. */
function canonicalArguments(
  read: ReturnType<typeof readOf>,
  descriptor: string,
): readonly Param[] {
  if (read.host === "get") {
    expect(read.argumentTypes).to.equal(descriptor);
    return read.segments;
  }
  return read.segments.filter((s) => s.fetcherType !== FETCHER_TYPE.RawBytes);
}

/** Decode a param as read(operators, opSignature, args) — the composed
 *  Operations expression shape — and return the spliced operands. */
function opReadOf(param: Param, signature: string): readonly Param[] {
  const { target, selector, segments } = readOf(param);
  expectRawWord(target, BigInt(OPERATIONS));
  expect(selector).to.equal(selectorOf(signature));
  return segments;
}

/** The LIVE operands of a composed Operations call, whichever host it
 *  took: on `read` the constant spans merge into RAW_BYTES segments
 *  around them, on `get` every argument is its own whole value. */
function opLiveArgs(param: Param, signature: string): readonly Param[] {
  return opReadOf(param, signature).filter(
    (segment) => segment.fetcherType !== FETCHER_TYPE.RawBytes,
  );
}

/** A binary operator read judged EQ 1 — the shape != and every non-plain
 *  comparison compile to (comparisons return 0/1 bool words). */
function expectOpJudge(
  param: Param,
  signature: string,
): { a: Param; b: Param } {
  expectConstraint(param, "Eq", 1n);
  const args = opReadOf(param, signature);
  expect(args).to.have.lengthOf(2);
  return { a: args[0], b: args[1] };
}

/** keccak256 of the decoded payload bytes — hash splices the resolved
 *  envelope, so the digest covers the payload, not the ABI envelope. */
const stringDigest = (s: string) => keccak256(stringToHex(s));

/** The RAW_BYTES head of a native `charset(bytes s, uint256 mask)` read:
 *  the bytes arg is FIRST, so the head is [offset_s = 96][mask] and the
 *  live string envelope splices last (offset_s points at payload+32,
 *  skipping the envelope's 0x20 word). This is the fixed-operation form of
 *  the old foldBytes(bitSet, All) recipe — one on-chain loop, no per-byte
 *  lambda call — while foldBytes stays the general per-byte predicate. */
function charsetLiteral(mask: bigint): `0x${string}` {
  return `0x${word(96n).slice(2)}${word(mask).slice(2)}`;
}

describeCommand("assert", {
  describeName: "Std > commands > assert",
  preamble,
  cases: [
    {
      name: "encodes a >= comparison as a GTE constraint (inline ABI)",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} >= 10e18] --because "the payment takes 10 tokens"`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        const { target, data } = staticCallOf(param);
        expect(target).to.equal(TOKEN);
        expect(data.startsWith(toFunctionSelector("balanceOf(address)"))).to.be
          .true;
        expectConstraint(param, "Gte", 10n * 10n ** 18n);
        expect(message).to.equal("the payment takes 10 tokens");
      },
    },
    {
      // The value side is an integer word, so rounding the bound the way
      // the predicate points is exact — and truncating it (0.5 -> 0) would
      // make this assertion vacuously true.
      name: "rounds a fractional >= bound up to the next whole number",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} >= 0.5]`,
      validate: (actions) => {
        expectConstraint(decodeAssert(actions).param, "Gte", 1n);
      },
    },
    {
      name: "rounds a fractional < bound so the strict form stays exact",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} < 0.5]`,
      validate: (actions) => {
        // x < 0.5 over the integers is x <= 0.
        expectConstraint(decodeAssert(actions).param, "Lte", 0n);
      },
    },
    {
      name: "rounds a fractional <= bound down",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} <= 1.9]`,
      validate: (actions) => {
        expectConstraint(decodeAssert(actions).param, "Lte", 1n);
      },
    },
    {
      name: "rounds a fractional > bound to the next whole number up",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} > 1.9]`,
      validate: (actions) => {
        expectConstraint(decodeAssert(actions).param, "Gte", 2n);
      },
    },
    {
      // 1000e18/mo is the exact rational 10^21/2592000 = 385802469135802.46…,
      // so the smallest rate that satisfies >= is one wei/second higher
      // than the floor the plain face would compute.
      name: "takes the ceiling of a rate literal bound",
      script: `assert [${TOKEN}::!{flowrate()(uint256)} >= 1000e18/mo]`,
      validate: (actions) => {
        expectConstraint(decodeAssert(actions).param, "Gte", 385802469135803n);
      },
    },
    {
      name: "explicitly rounds a half using mulDiv",
      script: `assert [@calcFloor!(${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} / 2) >= 1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        // Scaling by 1/2 has no integer factor, but it is exactly
        // mulDiv(x, 1, 2) through the 512-bit intermediate.
        const args = opReadOf(param, "mulDiv(uint256,uint256,uint256,uint8)");
        expect(args).to.have.lengthOf(4);
        expect(staticCallOf(cutReadOf(args[0])).target).to.equal(TOKEN);
        expectRawWord(args[1], 1n);
        expectRawWord(args[2], 2n);
        expectRawWord(args[3], 1n);
        expectConstraint(param, "Gte", 1n);
      },
    },
    {
      name: "selects a tuple element with a destructure lens via pick",
      script: `assert [${TOKEN}::!{getReserves()(uint112,uint112,uint32)}[_ $ _] >= 1000] --because "a swap in a small pool moves the price"`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const pick = core(param);
        expect(pick.functionName).to.equal("pick");
        expect(pick.args[1]).to.equal(1n);
        const inner = staticCallOf(pick.args[0] as unknown as Param);
        expect(inner.target).to.equal(TOKEN);
        // The bound is cut to uint112's range, so a reserve word out of
        // range fails it without a typed nav.
        expectIn(param, 1000n, (1n << 112n) - 1n);
      },
    },
    {
      name: "compiles an element lens to a typed nav judged as the terminal type",
      script: `assert [${TOKEN}::!{signers()(address[],address)}[[_ $]] == ${HOLDER}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        const inner = staticCallOf(nav.args[0] as unknown as Param);
        expect(inner.target).to.equal(TOKEN);
        expect(nav.args[1]).to.equal("(address[],address)");
        expect(nav.args[2]).to.deep.equal([0n, 1n]);
        expectConstraint(param, "Eq", BigInt(HOLDER));
      },
    },
    {
      name: "compiles a deep lens through nested arrays",
      script: `assert [${TOKEN}::!{matrix()(address[][])}[[_ _ _ [_ $]]] == ${HOLDER}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(address[][])");
        expect(nav.args[2]).to.deep.equal([0n, 3n, 1n]);
      },
    },
    {
      name: "compiles a struct-array field lens against a tuple descriptor",
      script: `assert [${TOKEN}::!{proposals()((address,uint256,bool)[])}[[_ [_ _ $]]] == true]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("((address,uint256,bool)[])");
        expect(nav.args[2]).to.deep.equal([0n, 1n, 2n]);
        expectConstraint(param, "Eq", 1n);
      },
    },
    {
      name: "compiles a nested element lens inside an expression",
      script: `assert @bool!(${TOKEN}::!{tiers()(uint256[])}[[_ _ $]] > 5)`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "gt(uint256,uint256)");
        const element = core(a);
        expect(element.functionName).to.equal("nav");
        expect(element.args[1]).to.equal("(uint256[])");
        expect(element.args[2]).to.deep.equal([0n, 2n]);
        expectRawWord(b, 5n);
      },
    },
    {
      name: "compiles @len! over a lensed call through a LEN-path nav",
      script: `assert [@len!(${TOKEN}::!{matrix()(address[][])}[[_ $]]) >= 3]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(address[])");
        expect(nav.args[2]).to.deep.equal([0n, LEN_STEP]);
        const selected = core(nav.args[0] as unknown as Param);
        expect(selected.functionName).to.equal("nav");
        expect(selected.args[1]).to.equal("(address[][])");
        expect(selected.args[2]).to.deep.equal([0n, 1n]);
        expectConstraint(param, "Gte", 3n);
      },
    },
    {
      name: "compiles @str.split! over a lensed struct-array string field",
      script: `assert [@str.split!(${TOKEN}::!{items()((string,uint256)[])}[[[$ _]]] " " -1) == "LP"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const selected = core(opReadOf(param, "hash(bytes)")[0]);
        expect(selected.functionName).to.equal("nav");
        expect(selected.args[1]).to.equal("(string[])");
        expect(selected.args[2]).to.deep.equal([0n, -1n]);
        expect(readOf(selected.args[0] as unknown as Param).selector).to.equal(
          selectorOf("split(bytes,bytes)"),
        );
      },
    },
    {
      name: "resolves a rest-lens over a known-arity return at build time",
      script: `assert [${TOKEN}::!{getReserves()(uint112,uint112,uint32)}[... $ _] >= 1000] --because "a swap in a small pool moves the price"`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const pick = core(param);
        expect(pick.functionName).to.equal("pick");
        expect(pick.args[1]).to.equal(1n);
      },
    },
    {
      name: "resolves a fixed-array element lens (end-anchored) at build time",
      script: `assert [${TOKEN}::!{config()(address,address[2])}[_ [... $]] == ${HOLDER}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(address,address[2])");
        expect(nav.args[2]).to.deep.equal([1n, 1n]);
      },
    },
    {
      name: "keeps a rest-lens over a dynamic array negative for on-chain resolution",
      script: `assert [${TOKEN}::!{signers()(address[],address)}[[... $]] == ${HOLDER}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(address[],address)");
        expect(nav.args[2]).to.deep.equal([0n, -1n]);
      },
    },
    {
      name: "judges a bare boolean assertion as EQ 1",
      script: `assert ${TOKEN}::!{paused()(bool)}`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        const { target } = staticCallOf(param);
        expect(target).to.equal(TOKEN);
        expectConstraint(param, "Eq", 1n);
        expect(message).to.equal("");
      },
    },
    // ---- @reverts!: the probe folds ------------------------------------
    {
      name: "folds a bare @reverts! to isValid EQ 0",
      script: `assert @reverts!(${TOKEN}::!{paused()(bool)})`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 0n);
        const isValid = core(param);
        expect(isValid.functionName).to.equal("isValid");
        // The probed read is typed: a word that is not a bool fails it.
        const nav = core(isValid.args[0] as unknown as Param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(bool)");
        expect(nav.args[2]).to.deep.equal([0n]);
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          TOKEN,
        );
      },
    },
    {
      // The validOf fold: asserting "reverted with this reason" bare drops
      // the isValid wrapper entirely — the entry resolves revertData with
      // ZERO constraints, so a failure reports DidNotRevert or
      // UnexpectedRevertData instead of a flat ConstraintFailed.
      name: "folds a bare arrow assert to a zero-constraint revertData entry",
      script: `assert @reverts!(${TOKEN}::!{transferFrom(address,address,uint256)(bool) ${A} ${B} 1} -!> InsufficientBalance(uint256,uint256))`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(param.constraints).to.have.lengthOf(0);
        const probe = core(param);
        expect(probe.functionName).to.equal("revertData");
        expect(probe.args[1]).to.equal(
          selectorOf("InsufficientBalance(uint256,uint256)"),
        );
        const inner = probe.args[0] as unknown as Param;
        expect(staticCallOf(inner).target).to.equal(TOKEN);
      },
    },
    {
      name: "folds an arrow assert == true to the same raw entry",
      script: `assert [@reverts!(${TOKEN}::!{transferFrom(address,address,uint256)(bool) ${A} ${B} 1} -!> InsufficientBalance(uint256,uint256)) == true]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(param.constraints).to.have.lengthOf(0);
        expect(core(param).functionName).to.equal("revertData");
      },
    },
    {
      // Expecting false has no raw-entry spelling ("did not revert with
      // Err" is a word question), so the isValid wrapper stays, judged 0.
      name: "keeps the isValid wrapper for an arrow assert == false",
      script: `assert [@reverts!(${TOKEN}::!{transferFrom(address,address,uint256)(bool) ${A} ${B} 1} -!> InsufficientBalance(uint256,uint256)) == false]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 0n);
        const isValid = core(param);
        expect(isValid.functionName).to.equal("isValid");
        const inner = core(isValid.args[0] as unknown as Param);
        expect(inner.functionName).to.equal("revertData");
      },
    },
    {
      // A flat static selection compiles to the cheaper raw `pick`, the
      // same choice a call's return lens makes — the stripped payload IS
      // a return tuple as far as the word machinery is concerned.
      name: "compiles an error-argument lens to pick over revertData",
      script: `assert [@reverts!(${TOKEN}::!{transferFrom(address,address,uint256)(bool) ${A} ${B} 1} -!> InsufficientBalance(uint256,uint256) [_ $]) >= 100]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Gte", 100n);
        const pick = core(param);
        expect(pick.functionName).to.equal("pick");
        expect(pick.args[1]).to.equal(1n);
        const probe = core(pick.args[0] as unknown as Param);
        expect(probe.functionName).to.equal("revertData");
        expect(probe.args[1]).to.equal(
          selectorOf("InsufficientBalance(uint256,uint256)"),
        );
      },
    },
    {
      name: "preserves signed conditional branches in subsequent arithmetic",
      script: `assert [@calc!(@ifElse!(${TOKEN}::!{paused()(bool)} ? ${TOKEN}::!{supply()(int256)} : -1) + 1) >= 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a } = expectOpJudge(param, "ge(int256,int256)");
        const args = opReadOf(a, "add(int256,int256)");
        expect(args).to.have.lengthOf(2);
        expectRawWord(args[1], 1n);
      },
    },
    {
      // The ternary compiles to the core's lazy cond: condition operand
      // first, then/else as raw words — only the winner resolves at
      // judge time.
      name: "compiles @ifElse! to a judged cond",
      script: `assert [@ifElse!(${TOKEN}::!{paused()(bool)} ? 100 : 200) >= 100]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Gte", 100n);
        const cond = core(param);
        expect(cond.functionName).to.equal("cond");
        const condition = cond.args[0] as unknown as Param;
        // The bool is read checked: a word above 1 reverts.
        const nav = core(condition);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(bool)");
        expect(nav.args[2]).to.deep.equal([0n]);
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          TOKEN,
        );
        expectRawWord(cond.args[1] as unknown as Param, 100n);
        expectRawWord(cond.args[2] as unknown as Param, 200n);
      },
    },
    {
      // A dynamic selection (the string reason) has no static word
      // position, so it navigates: nav over the stripped payload typed as
      // the error's argument tuple.
      name: "compiles a dynamic error-argument lens to nav over revertData",
      script: `assert [@reverts!(${TOKEN}::!{transferFrom(address,address,uint256)(bool) ${A} ${B} 1} -!> Error(string) [$]) == "insufficient allowance"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const hash = opReadOf(param, "hash(bytes)");
        const nav = core(hash[0] as unknown as Param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(string)");
        expect(nav.args[2]).to.deep.equal([0n]);
        const probe = core(nav.args[0] as unknown as Param);
        expect(probe.functionName).to.equal("revertData");
      },
    },
    {
      name: "compiles @near! to an IN range constraint",
      script: `assert @near!(${TOKEN}::!{price()(uint256)} 2000 50) --because "a price this far from 2000 is a mistake"`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        expectIn(param, 1950n, 2050n);
        expect(message).to.equal("a price this far from 2000 is a mistake");
      },
    },
    // ---- int256 --------------------------------------------------------
    {
      name: "routes an int256 comparison through the int256 overload",
      script: `assert [${TOKEN}::!{drift()(int256)} <= -5]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "le(int256,int256)");
        expect(staticCallOf(cutReadOf(a)).target).to.equal(TOKEN);
        expectRawWord(b, -5n);
      },
    },
    {
      name: "judges a tuple-indexed int256 equality directly (words compare exactly)",
      script: `assert [${TOKEN}::!{pair()(int256,uint256)}[$ _] == -1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const pick = core(param);
        expect(pick.functionName).to.equal("pick");
        expect(pick.args[1]).to.equal(0n);
        expectConstraint(param, "Eq", -1n);
      },
    },
    {
      name: "compiles @near! on an int return to absDiff(int256) LTE delta",
      script: `assert @near!(${TOKEN}::!{drift()(int256)} -100 5)`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Lte", 5n);
        const args = opReadOf(param, "absDiff(int256,int256)");
        expect(args).to.have.lengthOf(2);
        expectRawWord(args[1], -100n);
      },
    },
    // ---- booleans fold != into EQ constraints --------------------------
    {
      name: "compiles `!= true` to an EQ 0 constraint",
      script: `assert [${TOKEN}::!{paused()(bool)} != true]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(staticCallOf(param).target).to.equal(TOKEN);
        expectConstraint(param, "Eq", 0n);
      },
    },
    {
      name: "compiles `== false` to an EQ 0 constraint",
      script: `assert [${TOKEN}::!{paused()(bool)} == false]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 0n);
      },
    },
    {
      name: "compiles an indexed bool != through pick with the negated bound",
      script: `assert [${TOKEN}::!{flags()(bool,bool)}[$ _] != true]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const pick = core(param);
        expect(pick.functionName).to.equal("pick");
        expect(pick.args[1]).to.equal(0n);
        expectConstraint(param, "Eq", 0n);
      },
    },
    // ---- strings and bytes ----------------------------------------------
    {
      name: "judges a string equality via hash against the payload digest",
      script: `assert [${TOKEN}::!{name()(string)} == "Wrapped Ether"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const hashArgs = opReadOf(param, "hash(bytes)");
        expect(hashArgs).to.have.lengthOf(1);
        expect(staticCallOf(hashArgs[0]).target).to.equal(TOKEN);
        expectConstraint(param, "Eq", BigInt(stringDigest("Wrapped Ether")));
      },
    },
    {
      name: "compiles a string != to ne over the digest",
      script: `assert [${TOKEN}::!{name()(string)} != "Foo"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "ne(uint256,uint256)");
        const hashArgs = opReadOf(a, "hash(bytes)");
        expect(hashArgs).to.have.lengthOf(1);
        expectRawWord(b, BigInt(stringDigest("Foo")));
      },
    },
    {
      name: "judges a bytes equality via hash of the decoded payload",
      script: `assert [${TOKEN}::!{payload()(bytes)} == 0x1234]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const hashArgs = opReadOf(param, "hash(bytes)");
        expect(hashArgs).to.have.lengthOf(1);
        expectConstraint(param, "Eq", BigInt(keccak256("0x1234")));
      },
    },
    // ---- constant side normalization -------------------------------------
    {
      name: "mirrors the operator when the constant is on the left",
      script: `assert [5 < ${TOKEN}::!{supply()(uint256)}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(staticCallOf(param).target).to.equal(TOKEN);
        // 5 < x ≡ x > 5 ≡ x GTE 6
        expectConstraint(param, "Gte", 6n);
      },
    },
    {
      name: "folds constant subexpressions at build time",
      script: `assert [${TOKEN}::!{supply()(uint256)} >= @calc!(2 * 3e18)]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(staticCallOf(param).target).to.equal(TOKEN);
        expectConstraint(param, "Gte", 6n * 10n ** 18n);
      },
    },
    // ---- :: chains → core chain -------------------------------------------
    {
      name: "compiles a :: chain through the core chain primitive",
      script: `assert [${TOKEN}::!{vault()(address)}::!{symbol()(string)} == "WETH"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const hashArgs = opReadOf(param, "hash(bytes)");
        const chain = core(hashArgs[0]);
        expect(chain.functionName).to.equal("chain");
        const start = chain.args[0] as unknown as Param;
        expectRawWord(start, BigInt(TOKEN));
        const hops = chain.args[1] as `0x${string}`[];
        expect(hops).to.have.lengthOf(2);
        expect(hops[0]).to.equal(selectorOf("vault()"));
        expect(hops[1]).to.equal(selectorOf("symbol()"));
        expectConstraint(param, "Eq", BigInt(stringDigest("WETH")));
      },
    },
    {
      name: "chains through a lens-selected address of a multi-value return",
      script: `assert [${TOKEN}::!{poolInfo()(uint112,uint112,address)}[_ _ $]::!{symbol()(string)} == "WETH"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const hashArgs = opReadOf(param, "hash(bytes)");
        const chain = core(hashArgs[0]);
        expect(chain.functionName).to.equal("chain");
        // The mid-chain lens wraps the prefix in pick(word 2) as the start.
        const pick = core(chain.args[0] as unknown as Param);
        expect(pick.functionName).to.equal("pick");
        expect(pick.args[1]).to.equal(2n);
        expect(staticCallOf(pick.args[0] as unknown as Param).target).to.equal(
          TOKEN,
        );
        expect(chain.args[1]).to.deep.equal([selectorOf("symbol()")]);
      },
    },
    {
      name: "chains through an array-element lens by rewrapping in nav",
      script: `assert [${TOKEN}::!{signers()(address[],address)}[[$]]::!{decimals()(uint256)} == 18]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const chain = core(param);
        expect(chain.functionName).to.equal("chain");
        const nav = core(chain.args[0] as unknown as Param);
        expect(nav.functionName).to.equal("nav");
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          TOKEN,
        );
        expect(nav.args[1]).to.equal("(address[],address)");
        expect(nav.args[2]).to.deep.equal([0n, 0n]);
        expect(chain.args[1]).to.deep.equal([selectorOf("decimals()")]);
        expectConstraint(param, "Eq", 18n);
      },
    },
    // ---- @len! -----------------------------------------------------------
    {
      name: "compiles a top-level @len! to a LEN-sentinel nav",
      script: `assert [@len!(${TOKEN}::!{holders()(address[])}) >= 3]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          TOKEN,
        );
        expect(nav.args[1]).to.equal("(address[])");
        expect(nav.args[2]).to.deep.equal([0n, LEN_STEP]);
        expectConstraint(param, "Gte", 3n);
      },
    },
    {
      name: "supports != on @len! via ne judged EQ 1",
      script: `assert [@len!(${TOKEN}::!{holders()(address[])}) != 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "ne(uint256,uint256)");
        expect(core(a).functionName).to.equal("nav");
        expectRawWord(b, 0n);
      },
    },
    {
      name: "routes a chained @len! argument through the core chain",
      script: `assert [@len!(${TOKEN}::!{vault()(address)}::!{holders()(address[])}) == 2]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        const chain = core(nav.args[0] as unknown as Param);
        expect(chain.functionName).to.equal("chain");
        expectConstraint(param, "Eq", 2n);
      },
    },
    {
      name: "compiles a nested @len! inside an expression",
      script: `assert [@calc!(@len!(${TOKEN}::!{holders()(address[])}) * 2) > 4]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Gte", 5n);
        const args = opReadOf(param, "mul(uint256,uint256)");
        const left = core(args[0]);
        expect(left.functionName).to.equal("nav");
        expect(left.args[1]).to.equal("(address[])");
        expect(left.args[2]).to.deep.equal([0n, LEN_STEP]);
        expectRawWord(args[1], 2n);
      },
    },
    // ---- other chain-call helpers -----------------------------------------
    {
      name: "compiles @str.split! to an indexOf + slice composition hashed for the string equality",
      script: `assert [@str.split!(${TOKEN}::!{name()(string)} " " 1) == "LP"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const selected = core(opReadOf(param, "hash(bytes)")[0]);
        expect(selected.functionName).to.equal("nav");
        expect(selected.args[1]).to.equal("(string[])");
        expect(selected.args[2]).to.deep.equal([0n, 1n]);
        expect(readOf(selected.args[0] as unknown as Param).selector).to.equal(
          selectorOf("split(bytes,bytes)"),
        );
      },
    },
    {
      name: "compiles the -1 @str.split! index via the last-occurrence indexOf",
      script: `assert [@str.split!(${TOKEN}::!{name()(string)} " " -1) == "Token"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const selected = core(opReadOf(param, "hash(bytes)")[0]);
        expect(selected.functionName).to.equal("nav");
        expect(selected.args[1]).to.equal("(string[])");
        expect(selected.args[2]).to.deep.equal([0n, -1n]);
        expect(readOf(selected.args[0] as unknown as Param).selector).to.equal(
          selectorOf("split(bytes,bytes)"),
        );
      },
    },
    {
      name: "compiles a -2 @str.split! index between two end-anchored occurrences",
      script: `assert [@str.split!(${TOKEN}::!{name()(string)} " " -2) == "LP"]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const selected = core(opReadOf(param, "hash(bytes)")[0]);
        expect(selected.functionName).to.equal("nav");
        expect(selected.args[1]).to.equal("(string[])");
        expect(selected.args[2]).to.deep.equal([0n, -2n]);
        expect(readOf(selected.args[0] as unknown as Param).selector).to.equal(
          selectorOf("split(bytes,bytes)"),
        );
      },
    },
    {
      name: "compiles a nested string equality to an on-chain keccak comparison",
      script: `assert @bool!(@str.split!(${TOKEN}::!{name()(string)} " " -1) == "LP")`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "eq(uint256,uint256)");
        const selected = core(opReadOf(a, "hash(bytes)")[0]);
        expect(selected.functionName).to.equal("nav");
        expect(selected.args[2]).to.deep.equal([0n, -1n]);
        expectRawWord(b, BigInt(stringDigest("LP")));
      },
    },
    {
      name: "compiles two live strings to a keccak-vs-keccak comparison",
      script: `assert [${TOKEN}::!{name()(string)} == ${TOKEN}::!{symbol()(string)}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "eq(uint256,uint256)");
        for (const side of [a, b]) {
          const hashArgs = opReadOf(side, "hash(bytes)");
          expect(hashArgs).to.have.lengthOf(1);
          expect(staticCallOf(hashArgs[0]).target).to.equal(TOKEN);
        }
      },
    },
    {
      name: "compiles @hash! to hash judged EQ the expected digest",
      script: `assert [@hash!(${TOKEN}::!{name()(string)}) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const hashArgs = opReadOf(param, "hash(bytes)");
        expect(hashArgs).to.have.lengthOf(1);
        expect(staticCallOf(hashArgs[0]).target).to.equal(TOKEN);
        expectConstraint(
          param,
          "Eq",
          BigInt(
            "0x0102030405060708091011121314151617181920212223242526272829303132",
          ),
        );
      },
    },
    {
      name: "compiles a bare @str.includes! to lt(indexOf, byteLen) judged EQ 1",
      script: `assert @str.includes!(${TOKEN}::!{name()(string)} "LP")`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 1n);
        // A live haystack with a constant needle is one runtime-sized
        // live spliced last, so it stays on `read` with literal offsets;
        // the needle rides inside the constant span before it.
        const args = opLiveArgs(param, "contains(bytes,bytes)");
        expect(args).to.have.lengthOf(1);
        expect(staticCallOf(args[0]).target).to.equal(TOKEN);
      },
    },
    {
      name: "compiles @str.includes! == false to an EQ 0 constraint",
      script: `assert [@str.includes!(${TOKEN}::!{name()(string)} "Sushi") == false] --because "this is for a pool that is not from Sushi"`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 0n);
        // A live haystack with a constant needle is one runtime-sized
        // live spliced last, so it stays on `read` with literal offsets;
        // the needle rides inside the constant span before it.
        const args = opLiveArgs(param, "contains(bytes,bytes)");
        expect(args).to.have.lengthOf(1);
        expect(staticCallOf(args[0]).target).to.equal(TOKEN);
      },
    },
    {
      name: "nests @str.includes! inside @bool! logic",
      script: `assert @bool!(@str.includes!(${TOKEN}::!{name()(string)} "LP") and @str.charset!(${TOKEN}::!{symbol()(string)} "a-z"))`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "bitAnd(uint256,uint256)");
        opReadOf(a, "contains(bytes,bytes)");
        opReadOf(b, "charset(bytes,uint256)");
      },
    },
    {
      name: "compiles @str.charset! to a native charset call with the class bitmap",
      script: `assert [@str.charset!(${TOKEN}::!{symbol()(string)} "a-z") == true]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        // Native charset(s, mask): one op read, not a foldBytes(bitSet)
        // fold — the EVML surface and semantics are unchanged, only the
        // compiled calldata is the fixed-operation form.
        const args = opReadOf(param, "charset(bytes,uint256)");
        expect(args).to.have.lengthOf(2);
        // bits 97..122 = a-z
        expect(args[0].fetcherType).to.equal(FETCHER_TYPE.RawBytes);
        expect(args[0].paramData).to.equal(charsetLiteral(0x07fffffen << 96n));
        expect(staticCallOf(args[1]).target).to.equal(TOKEN);
        expectConstraint(param, "Eq", 1n);
      },
    },
    {
      name: "@str.charset! treats a trailing dash as the literal `-`",
      script: `assert @str.charset!(${TOKEN}::!{name()(string)} "a-z0-9-")`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "charset(bytes,uint256)");
        const expected = (0x07fffffen << 96n) | (0x3ffn << 48n) | (1n << 45n); // a-z | 0-9 | -
        expect(args[0].paramData).to.equal(charsetLiteral(expected));
      },
    },
    {
      name: "compiles @bytes.len! to byteLen of the decoded payload",
      script: `assert [@bytes.len!(${TOKEN}::!{payload()(bytes)}) == 2]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "byteLen(bytes)");
        expect(args).to.have.lengthOf(1);
        expect(staticCallOf(args[0]).target).to.equal(TOKEN);
        expectConstraint(param, "Eq", 2n);
      },
    },
    // ---- @balance! --------------------------------------------------------
    {
      name: "compiles a native @balance! to the BALANCE fetcher",
      script: `assert [@balance!(XDAI ${HOLDER}) > 1e18]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(param.fetcherType).to.equal(FETCHER_TYPE.Balance);
        expect(param.paramData).to.equal(
          encodePacked(["address", "address"], [zeroAddress, HOLDER]),
        );
        expectConstraint(param, "Gte", 10n ** 18n + 1n);
      },
    },
    {
      name: "resolves a token symbol in @balance! to the ERC-20 BALANCE fetcher",
      script: `assert [@balance!(DAI ${HOLDER}) >= 10e18]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(param.fetcherType).to.equal(FETCHER_TYPE.Balance);
        expect(param.paramData).to.equal(
          encodePacked(["address", "address"], [DAI, HOLDER]),
        );
        expectConstraint(param, "Gte", 10n * 10n ** 18n);
      },
    },
    {
      name: "compiles a native @balance! of a call-resolved account to a spliced balance read",
      script: `assert [@balance!(XDAI ${TOKEN}::!{treasury()(address)}) >= 1e18]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "balance(address)");
        expect(args).to.have.lengthOf(1);
        const holder = core(args[0]);
        expect(holder.functionName).to.equal("nav");
        expect(holder.args[1]).to.equal("(address)");
        expect(holder.args[2]).to.deep.equal([0n]);
        expect(
          staticCallOf(holder.args[0] as unknown as Param).target,
        ).to.equal(TOKEN);
        expectConstraint(param, "Gte", 10n ** 18n);
      },
    },
    {
      name: "constructs an ERC-20 @balance! of a call-resolved account as the token's own balanceOf",
      script: `assert [@balance!(DAI ${TOKEN}::!{treasury()(address)}) > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const read = core(param);
        expect(read.functionName).to.equal("read");
        expectRawWord(read.args[0] as unknown as Param, BigInt(DAI));
        expect(read.args[1]).to.equal(toFunctionSelector("balanceOf(address)"));
        const segments = read.args[2] as unknown as Param[];
        expect(segments).to.have.lengthOf(1);
        expect(staticCallOf(cutReadOf(segments[0])).target).to.equal(TOKEN);
      },
    },
    {
      name: "constructs @balance! of a call-resolved token against the address the call returns",
      script: `assert [@balance!(${TOKEN}::!{asset()(address)} ${HOLDER}) > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const choice = core(param);
        expect(choice.functionName).to.equal("cond");
        const native = choice.args[1] as unknown as Param;
        expect(native.fetcherType).to.equal(FETCHER_TYPE.Balance);
        const read = core(choice.args[2] as unknown as Param);
        expect(read.functionName).to.equal("read");
        const target = staticCallOf(read.args[0] as unknown as Param);
        expect(target.target).to.equal(TOKEN);
        expect(target.data).to.equal(toFunctionSelector("asset()"));
        expect(read.args[1]).to.equal(toFunctionSelector("balanceOf(address)"));
        expectRawWord((read.args[2] as unknown as Param[])[0], BigInt(HOLDER));
      },
    },
    // ---- @calc! / @bool! composition ---------------------------------------
    {
      name: "compiles live addition through add",
      script: `assert [@calc!(@balance!(XDAI ${HOLDER}) + ${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}}) > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Gte", 1n);
        const args = opReadOf(param, "add(uint256,uint256)");
        expect(args).to.have.lengthOf(2);
        expect(args[0].fetcherType).to.equal(FETCHER_TYPE.Balance);
        expect(staticCallOf(args[1]).target).to.equal(TOKEN);
      },
    },
    {
      name: "promotes mixed int operands to the int256 overloads",
      script: `assert [@calc!(${TOKEN}::!{drift()(int256)} + 5) < 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a } = expectOpJudge(param, "lt(int256,int256)");
        opReadOf(a, "add(int256,int256)");
      },
    },
    {
      name: "compiles a bare @bool! or-expression to bitOr judged EQ 1",
      script: `assert @bool!((${TOKEN}::!{supply()(uint256)} > 0) or (${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} > 10))`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "bitOr(uint256,uint256)");
        opReadOf(a, "gt(uint256,uint256)");
        opReadOf(b, "gt(uint256,uint256)");
      },
    },
    {
      name: "compiles a bare @bool!(not …) to EQ 0 on the inner call",
      script: `assert @bool!(not ${TOKEN}::!{paused()(bool)})`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(staticCallOf(param).target).to.equal(TOKEN);
        expectConstraint(param, "Eq", 0n);
      },
    },
    {
      name: "left-folds variadic @min! into nested min calls",
      script: `assert [@min!(${TOKEN}::!{supply()(uint256)} ${TOKEN}::!{cap()(uint256)} 5) <= 5]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Lte", 5n);
        const outer = opReadOf(param, "min(uint256,uint256)");
        expect(outer).to.have.lengthOf(2);
        const inner = opReadOf(outer[0], "min(uint256,uint256)");
        expect(inner).to.have.lengthOf(2);
        expectRawWord(outer[1], 5n);
      },
    },
    {
      name: "compiles @absDiff! to absDiff",
      script: `assert [@absDiff!(${TOKEN}::!{supply()(uint256)} 100) <= 5]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Lte", 5n);
        const args = opReadOf(param, "absDiff(uint256,uint256)");
        expect(args).to.have.lengthOf(2);
      },
    },
    {
      name: "judges two live sides with gt EQ 1",
      script: `assert [${TOKEN}::!{supply()(uint256)} > ${TOKEN}::!{cap()(uint256)}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "gt(uint256,uint256)");
        expect(staticCallOf(cutReadOf(a)).target).to.equal(TOKEN);
        expect(staticCallOf(b).target).to.equal(TOKEN);
      },
    },
    // ---- @bytes! / negation --------------------------------------------------
    {
      name: "compiles @bytes! bitwise-and through bitAnd",
      script: `assert [@bytes!(${TOKEN}::!{flags()(bytes32)} "&" 0x00000000000000000000000000000000000000000000000000000000000000ff) == 3]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 3n);
        const args = opReadOf(param, "bitAnd(uint256,uint256)");
        expect(staticCallOf(cutReadOf(args[0])).target).to.equal(TOKEN);
        expectRawWord(args[1], 0xffn);
      },
    },
    {
      name: "folds a constant @bytes! shift at build time",
      script: `assert [${TOKEN}::!{supply()(uint256)} < @bytes!(1 "<<" 128)]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Lte", (1n << 128n) - 1n);
      },
    },
    {
      name: "casts a live bool to its raw 0/1 word with single-arg @bytes!",
      script: `assert [@calc!(@bytes!(${TOKEN}::!{paused()(bool)}) + 1) > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "add(uint256,uint256)");
        // The cast is free: the paused() read itself is the left operand,
        // typed, since add would take any word.
        const nav = core(args[0]);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(bool)");
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          TOKEN,
        );
      },
    },
    // ---- env getters -------------------------------------------------------
    {
      name: "compiles @chainId! to a plain chainId read at the operators",
      script: `assert [@chainId! == 100] --because "the addresses are those of Gnosis"`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        expect(opsDirect(param)).to.equal(selectorOf("chainId()"));
        expectConstraint(param, "Eq", 100n);
        expect(message).to.equal("the addresses are those of Gnosis");
      },
    },
    {
      name: "composes @chainId! inside arithmetic",
      script: `assert [@calc!(@chainId! + 1) > 100]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Gte", 101n);
        const args = opReadOf(param, "add(uint256,uint256)");
        expect(opsDirect(args[0])).to.equal(selectorOf("chainId()"));
        expectRawWord(args[1], 1n);
      },
    },
    {
      name: "compiles @block.baseFee! to a plain baseFee read at the operators",
      script: `assert [@block.baseFee! <= 100e9] --because "the batch can wait for a cheaper block"`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        expect(opsDirect(param)).to.equal(selectorOf("baseFee()"));
        expectConstraint(param, "Lte", 100n * 10n ** 9n);
        expect(message).to.equal("the batch can wait for a cheaper block");
      },
    },
    {
      name: "compiles @block.hash! of a live block number through the read splice",
      script: `assert [@block.hash!(@block.number! - 1) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "blockHash(uint256)");
        expect(args).to.have.lengthOf(1);
        const subArgs = opReadOf(args[0], "sub(uint256,uint256)");
        expect(opsDirect(subArgs[0])).to.equal(selectorOf("blockNumber()"));
        expectRawWord(subArgs[1], 1n);
        expectConstraint(
          param,
          "Eq",
          0x0102030405060708091011121314151617181920212223242526272829303132n,
        );
      },
    },
    {
      name: "compiles @tx.from! to a plain origin read at the operators",
      script: `assert [@tx.from! == ${ME}]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(opsDirect(param)).to.equal(selectorOf("origin()"));
        expectConstraint(param, "Eq", BigInt(ME));
      },
    },
    {
      name: "compiles @tx.gasPrice! to a plain gasPrice read at the operators",
      script: `assert [@tx.gasPrice! <= 50e9] --because "the batch can wait for cheaper gas"`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        expect(opsDirect(param)).to.equal(selectorOf("gasPrice()"));
        expectConstraint(param, "Lte", 50n * 10n ** 9n);
        expect(message).to.equal("the batch can wait for cheaper gas");
      },
    },
    {
      name: "compiles @tx.blobHash! of a literal index to plain calldata",
      script: `assert [@tx.blobHash!(0) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(opsDirect(param)).to.equal(
          `${selectorOf("blobHash(uint256)")}${"00".repeat(32)}`,
        );
        expectConstraint(
          param,
          "Eq",
          0x0102030405060708091011121314151617181920212223242526272829303132n,
        );
      },
    },
    {
      name: "compiles @tx.blobHash! of a live index through the read splice",
      script: `assert [@tx.blobHash!(${TOKEN}::!{blobIndex()(uint256)}) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "blobHash(uint256)");
        expect(args).to.have.lengthOf(1);
        expect(staticCallOf(args[0]).target).to.equal(TOKEN);
      },
    },
    {
      name: "fuses a * b / c into one 512-bit mulDiv read",
      script: `assert [@calcFloor!(${TOKEN}::!{supply()(uint256)} * 2 / 3) >= 1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "mulDiv(uint256,uint256,uint256,uint8)");
        expect(args).to.have.lengthOf(4);
        expect(staticCallOf(cutReadOf(args[0])).target).to.equal(TOKEN);
        expectRawWord(args[1], 2n);
        expectRawWord(args[2], 3n);
        expectRawWord(args[3], 1n);
        expectConstraint(param, "Gte", 1n);
      },
    },
    {
      name: "keeps ordinary checked signed multiplication and division separate",
      script: `assert [@calc!(${TOKEN}::!{supply()(int256)} * 2 // 3) >= 1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        // signed >= judges through ge(int256,int256) instead of a GTE
        // constraint, and the division stays div(mul(a, b), c)
        const { a, b } = expectOpJudge(param, "ge(int256,int256)");
        const divArgs = opReadOf(a, "div(int256,int256)");
        const mulArgs = opReadOf(divArgs[0], "mul(int256,int256)");
        expect(staticCallOf(cutReadOf(mulArgs[0])).target).to.equal(TOKEN);
        expectRawWord(mulArgs[1], 2n);
        expectRawWord(divArgs[1], 3n);
        expectRawWord(b, 1n);
      },
    },
    {
      name: "compiles @sqrt! over a fused reserve product",
      script: `assert [@sqrt!(${TOKEN}::!{supply()(uint256)} * ${TOKEN}::!{supply()(uint256)}) >= 4]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "sqrt(uint256)");
        expect(args).to.have.lengthOf(1);
        const mulArgs = opReadOf(args[0], "mul(uint256,uint256)");
        expect(staticCallOf(cutReadOf(mulArgs[0])).target).to.equal(TOKEN);
        expectConstraint(param, "Gte", 4n);
      },
    },
    {
      name: "picks the arithmetic shift for >> on a signed value",
      script: `assert [@bytes!(${TOKEN}::!{supply()(int256)} ">>" 2) == 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const args = opReadOf(param, "shr(int256,uint256)");
        expect(staticCallOf(cutReadOf(args[0])).target).to.equal(TOKEN);
        expectRawWord(args[1], 2n);
        expectConstraint(param, "Eq", 0n);
      },
    },
    {
      name: "compiles @codeHash! of a literal address to plain codeHash calldata",
      script: `assert [@codeHash!(${TOKEN}) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expect(opsDirect(param)).to.equal(
          `${selectorOf("codeHash(address)")}${word(BigInt(TOKEN)).slice(2)}`,
        );
        expectConstraint(
          param,
          "Eq",
          BigInt(
            "0x0102030405060708091011121314151617181920212223242526272829303132",
          ),
        );
      },
    },
    {
      name: "compiles @codeHash! of a call-resolved address to a spliced codeHash read",
      script: `assert [@codeHash!(${TOKEN}::!{implementation()(address)}) != 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "ne(uint256,uint256)");
        const args = opReadOf(a, "codeHash(address)");
        expect(args).to.have.lengthOf(1);
        const call = staticCallOf(args[0]);
        expect(call.target).to.equal(TOKEN);
        expect(call.data).to.equal(selectorOf("implementation()"));
        expectRawWord(
          b,
          BigInt(
            "0x0102030405060708091011121314151617181920212223242526272829303132",
          ),
        );
      },
    },
    {
      name: "judges two live @codeHash! sides with eq",
      script: `assert [@codeHash!(${TOKEN}) == @codeHash!(${HOLDER})]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { a, b } = expectOpJudge(param, "eq(uint256,uint256)");
        expect(opsDirect(a)).to.equal(
          `${selectorOf("codeHash(address)")}${word(BigInt(TOKEN)).slice(2)}`,
        );
        expect(opsDirect(b)).to.equal(
          `${selectorOf("codeHash(address)")}${word(BigInt(HOLDER)).slice(2)}`,
        );
      },
    },
    // ---- nested live call arguments ----------------------------------------
    {
      name: "compiles a nested call argument to a core read",
      script: `assert [${A}::!{a(address)(uint256) ${B}::!{b()(address)}} == 7]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 7n);
        const { target, selector, segments } = readOf(param);
        expectRawWord(target, BigInt(A));
        expect(selector).to.equal(selectorOf("a(address)"));
        // One segment: the live b() call, its 32-byte word IS the argument.
        expect(segments).to.have.lengthOf(1);
        const bCall = staticCallOf(cutReadOf(segments[0]));
        expect(bCall.target).to.equal(B);
        expect(bCall.data).to.equal(selectorOf("b()"));
      },
    },
    {
      name: "compiles example 1: two read levels with a lens on the outer call",
      script: `assert [${A}::!{a(address)(uint256,uint256[]) ${B}::!{b(uint256,uint256)(address) ${C}::!{c(address)(uint256) ${ME}} ${D}::!{d()(uint256)}}}[_ [$]] == 7] --because "the nested reads give the seventh item"`,
      validate: (actions) => {
        const { param, message } = decodeAssert(actions);
        expect(message).to.equal("the nested reads give the seventh item");
        expectConstraint(param, "Eq", 7n);

        // The judged value: nav with the lens [_ [$]] (path [1, 0]) over
        // the read that constructs a(<b>).
        const nav = core(param);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(uint256,uint256[])");
        expect(nav.args[2]).to.deep.equal([1n, 0n]);

        const aRead = readOf(nav.args[0] as unknown as Param);
        expectRawWord(aRead.target, BigInt(A));
        expect(aRead.selector).to.equal(selectorOf("a(address)"));
        expect(aRead.segments).to.have.lengthOf(1);

        // Nested level: the read constructing b(<c>, <d>) — two live
        // word segments, no literal spans between them.
        const bRead = readOf(cutReadOf(aRead.segments[0]));
        expectRawWord(bRead.target, BigInt(B));
        expect(bRead.selector).to.equal(selectorOf("b(uint256,uint256)"));
        expect(bRead.segments).to.have.lengthOf(2);
        const cCall = staticCallOf(cutReadOf(bRead.segments[0]));
        expect(cCall.target).to.equal(C);
        expect(cCall.data).to.equal(
          `${selectorOf("c(address)")}${word(BigInt(ME)).slice(2)}`,
        );
        const dCall = staticCallOf(cutReadOf(bRead.segments[1]));
        expect(dCall.target).to.equal(D);
        expect(dCall.data).to.equal(selectorOf("d()"));
      },
    },
    {
      name: "compiles example 2: a nav-backed dynamic lens as a word segment",
      script: `assert [${A}::!{a(address)(uint256) ${B}::!{b()(address,address[][])}[_ [_ [$]]]} == 5]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 5n);
        const { target, selector, segments } = readOf(param);
        expectRawWord(target, BigInt(A));
        expect(selector).to.equal(selectorOf("a(address)"));
        expect(segments).to.have.lengthOf(1);
        // The word segment is the nav over b()'s (address,address[][]) return.
        const nav = core(segments[0]);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(address,address[][])");
        expect(nav.args[2]).to.deep.equal([1n, 1n, 0n]);
        const bCall = staticCallOf(nav.args[0] as unknown as Param);
        expect(bCall.target).to.equal(B);
        expect(bCall.data).to.equal(selectorOf("b()"));
      },
    },
    {
      name: "compiles example 2 (dynamic envelope): a canonical address[] argument",
      script: `assert [${A}::!{a(address[])(uint256) ${B}::!{b()(address,address[][])}[_ [_ $]]} == 5]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 5n);
        const read = readOf(param);
        expectRawWord(read.target, BigInt(A));
        expect(read.selector).to.equal(selectorOf("a(address[])"));
        expect(read.host).to.equal("read");

        const args = canonicalArguments(read, "(address[])");
        expect(args).to.have.lengthOf(1);
        const nav = core(args[0]);
        expect(nav.functionName).to.equal("nav");
        expect(nav.args[1]).to.equal("(address,address[][])");
        expect(nav.args[2]).to.deep.equal([1n, 1n]);
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          B,
        );
      },
    },
    {
      // Two runtime-sized lives: the core's get resolves both whole
      // values once and encodes the tuple in-frame.
      name: "assembles two dynamic nested arguments through the core's get",
      script: `assert [${A}::!{a(address[],address[])(uint256) ${B}::!{b()(address,address[][])}[_ [_ $]] ${B}::!{b()(address,address[][])}[_ [_ $]]} == 5]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const read = readOf(param);
        expect(read.selector).to.equal(selectorOf("a(address[],address[])"));
        expect(read.host).to.equal("get");

        const args = canonicalArguments(read, "(address[],address[])");
        expect(args).to.have.lengthOf(2);
        for (const argument of args) {
          const nav = core(argument);
          expect(nav.functionName).to.equal("nav");
          expect(nav.args[1]).to.equal("(address,address[][])");
          expect(nav.args[2]).to.deep.equal([1n, 1n]);
          expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
            B,
          );
        }
      },
    },
    {
      name: "splits a chain around a live-arg hop: the read becomes the next hop's start",
      script: `assert [${A}::!{f(uint256)(address) ${B}::!{g()(uint256)}}::!{h()(uint256)} == 1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 1n);
        const chain = core(param);
        expect(chain.functionName).to.equal("chain");
        expect(chain.args[1]).to.deep.equal([selectorOf("h()")]);
        const read = readOf(chain.args[0] as unknown as Param);
        expectRawWord(read.target, BigInt(A));
        expect(read.selector).to.equal(selectorOf("f(uint256)"));
        expect(read.segments).to.have.lengthOf(1);
        const g = staticCallOf(cutReadOf(read.segments[0]));
        expect(g.target).to.equal(B);
        expect(g.data).to.equal(selectorOf("g()"));
      },
    },
    {
      name: "compiles a dynamic envelope inside a nested (non-outermost) call",
      script: `assert [${A}::!{a(uint256)(uint256) ${B}::!{b(address[])(uint256) ${C}::!{c()(address,address[][])}[_ [_ $]]}} == 1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        expectConstraint(param, "Eq", 1n);
        const aRead = readOf(param);
        expect(aRead.selector).to.equal(selectorOf("a(uint256)"));
        expect(aRead.segments).to.have.lengthOf(1);
        const bRead = readOf(cutReadOf(aRead.segments[0]));
        expect(bRead.selector).to.equal(selectorOf("b(address[])"));
        const args = canonicalArguments(bRead, "(address[])");
        expect(args).to.have.lengthOf(1);
        const nav = core(args[0]);
        expect(nav.functionName).to.equal("nav");
        expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
          C,
        );
      },
    },
    {
      name: "compiles two dynamic envelopes in different nested calls",
      script: `assert [${A}::!{a(uint256,uint256)(uint256) ${B}::!{b(address[])(uint256) ${C}::!{c()(address,address[][])}[_ [_ $]]} ${B}::!{b(address[])(uint256) ${C}::!{c()(address,address[][])}[_ [_ $]]}} == 1]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const aRead = readOf(param);
        expect(aRead.selector).to.equal(selectorOf("a(uint256,uint256)"));
        expect(aRead.segments).to.have.lengthOf(2);
        for (const segment of aRead.segments) {
          const bRead = readOf(cutReadOf(segment));
          expect(bRead.selector).to.equal(selectorOf("b(address[])"));
          const args = canonicalArguments(bRead, "(address[])");
          expect(args).to.have.lengthOf(1);
          const nav = core(args[0]);
          expect(nav.functionName).to.equal("nav");
          expect(staticCallOf(nav.args[0] as unknown as Param).target).to.equal(
            C,
          );
        }
      },
    },
    // ---- ::!{} on-chain read hops -----------------------------------------
    {
      name: "compiles ::! with a live call argument",
      script: `assert [${A}::!{convertToAssets(uint256)(uint256) ${B}::!{totalSupply()(uint256)}} > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        const { target, selector, segments } = readOf(param);
        expectRawWord(target, BigInt(A));
        expect(selector).to.equal(selectorOf("convertToAssets(uint256)"));
        expect(segments).to.have.lengthOf(1);
        const supplyCall = staticCallOf(cutReadOf(segments[0]));
        expect(supplyCall.target).to.equal(B);
        expect(supplyCall.data).to.equal(selectorOf("totalSupply()"));
      },
    },
    {
      name: "reads from a computed head (@bytes! word) via ::!",
      script: `assert [@bytes!(${C}::!{packedPool()(uint256)} ">>" 96)::!{fee()(uint24)} > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        // A constant-argument hop is plain calldata: the chain starts from
        // the shifted packedPool word and staticcalls fee() on it.
        const chain = core(param);
        expect(chain.functionName).to.equal("chain");
        expect(chain.args[1]).to.deep.equal([selectorOf("fee()")]);
        const shr = opReadOf(
          chain.args[0] as unknown as Param,
          "shr(uint256,uint256)",
        );
        expect(shr).to.have.lengthOf(2);
        const pool = staticCallOf(cutReadOf(shr[0]));
        expect(pool.target).to.equal(C);
        expect(pool.data).to.equal(selectorOf("packedPool()"));
        expectRawWord(shr[1], 96n);
      },
    },
    {
      name: "accepts a single-word non-address value as a ::! read target",
      script: `assert [${TOKEN}::!{decimals()(uint256)}::!{totalSupply()(uint256)} > 0]`,
      validate: (actions) => {
        const { param } = decodeAssert(actions);
        // The core enforces the clean address word on-chain; at build time
        // any single word may be the next hop's target.
        const chain = core(param);
        expect(chain.functionName).to.equal("chain");
        expectRawWord(chain.args[0] as unknown as Param, BigInt(TOKEN));
        expect(chain.args[1]).to.deep.equal([
          selectorOf("decimals()"),
          selectorOf("totalSupply()"),
        ]);
      },
    },
  ],
  errorCases: [
    {
      name: "rejects a build-time :: call as the assertion subject",
      script: `assert [${TOKEN}::{balanceOf(address)(uint256) ${HOLDER}} >= 1]`,
      error: "::!",
    },
    {
      name: "rejects a build-time :: call nested in an on-chain helper",
      script: `assert [@calc!(${TOKEN}::{supply()(uint256)} + 1) >= 1]`,
      error: "::!",
    },
    {
      name: "rejects a build-time :: call as a ::! hop argument",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${TOKEN}::{owner()(address)}} >= 1]`,
      error: "::!",
    },
    {
      name: "rejects signed else branch with unsigned then branch",
      script: `assert [@ifElse!(${TOKEN}::!{paused()(bool)} ? ${TOKEN}::!{supply()(uint256)} : -1) > 0]`,
      error: "cannot mix signed and unsigned numeric branches",
    },
    {
      name: "rejects signed fallback for an unsigned primary",
      script: `assert [@orElse!(${TOKEN}::!{supply()(uint256)} -1) > 0]`,
      error: "cannot mix signed and unsigned numeric branches",
    },
    {
      name: "explains the removed num bang helper",
      script: `assert [@num!(${TOKEN}::!{supply()(uint256)} / 2) > 0]`,
      error: "@num! was removed: use @calc!",
    },
    {
      name: "rejects bool operands in checked arithmetic",
      script: `assert [@calc!(${TOKEN}::!{paused()(bool)} + 1) > 0]`,
      error: "requires unscaled integer operands",
    },
    {
      name: "rejects implicit live string coercion in checked arithmetic",
      script: `assert [@calc!(@str.split!(${TOKEN}::!{name()(string)} " " 0) + 1) >= 2]`,
      error: "requires unscaled integer operands",
    },

    {
      name: "rejects an unknown on-chain helper",
      script: `assert [@frobnicate!(${TOKEN}::!{value()(uint256)}) == 1]`,
      error: "unknown on-chain helper",
    },
    {
      // Equality has no predicate-preserving rounding: truncating would
      // silently assert something the user did not write.
      name: "rejects equality against a fractional value",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} == 0.5]`,
      error: "could never hold",
    },
    {
      name: "rejects inequality against a fractional value",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} != 0.5]`,
      error: "always holds",
    },
    {
      name: "rejects a fractional centre of @near!",
      script: `assert @near!(${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} 0.5 2)`,
      error: "needs a whole number to compare with",
    },
    {
      name: "rejects a fractional delta of @near!",
      script: `assert @near!(${TOKEN}::!{balanceOf(address)(uint256) ${HOLDER}} 100 0.5)`,
      error: "the delta must be a whole number",
    },
    {
      name: "rejects a lens step into a non-composite value",
      script: `assert [${TOKEN}::!{signers()(address[],address)}[_ [$]] == ${HOLDER}]`,
      error: "cannot select into a address value",
    },
    {
      name: "rejects a mid-chain nested lens landing on a struct",
      script: `assert [${TOKEN}::!{proposals()((address,uint256,bool)[])}[[_ $]]::!{decimals()(uint256)} == 18]`,
      error: "must be a single-word value",
    },
    {
      name: "rejects a lens with two rest markers on one level",
      script: `assert [${TOKEN}::!{getReserves()(uint112,uint112,uint32)}[... $ ...] >= 1000]`,
      error: "Return destructure has more than one",
    },
    {
      name: "rejects an end-anchored index past the start of the returns",
      script: `assert [${TOKEN}::!{getReserves()(uint112,uint112,uint32)}[... $ _ _ _] >= 1000]`,
      error: "out of range",
    },
    {
      name: "rejects judging a whole struct as a scalar",
      script: `assert [${TOKEN}::!{proposals()((address,uint256,bool)[])}[[_ $]] == 1]`,
      error: 'unsupported return type "tuple"',
    },
    {
      name: "rejects @len! over a lens selecting a word",
      script: `assert [@len!(${TOKEN}::!{signers()(address[],address)}[_ $]) > 0]`,
      error: "needs an array, string or bytes value",
    },
    {
      name: "rejects @hash! over a non-bytes return",
      script: `assert [@hash!(${TOKEN}::!{holders()(address[])}) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      error: "needs a string or bytes value",
    },
    {
      name: "rejects @bytes.len! over a non-bytes return",
      script: `assert [@bytes.len!(${TOKEN}::!{holders()(address[])}) == 128]`,
      error: "needs a string or bytes value",
    },
    {
      name: "rejects a reversed @str.charset! range",
      script: `assert @str.charset!(${TOKEN}::!{symbol()(string)} "z-a")`,
      error: "the range is reversed",
    },
    {
      name: "stops at a known comparison that does not hold",
      script: `assert [10 <= 5]`,
      error: "Assertion failed: 10 <= 5",
    },
    {
      name: "rejects an unsupported operator for an address return",
      script: `assert [${TOKEN}::!{owner()(address)} >= ${HOLDER}]`,
      error: "not supported",
    },
    {
      name: "never silently ignores a tolerance on an inequality",
      script: `assert [${TOKEN}::!{price()(uint256)} >= 2000] --delta 50`,
      error: "--delta requires the ~= operator",
    },
    {
      name: "never silently ignores a tolerance on a bare check",
      script: `assert ${TOKEN}::!{ready()(bool)} --delta 0`,
      error: "--delta requires the ~= operator",
    },
    {
      name: "says what ~= is now",
      script: `assert [${TOKEN}::!{price()(uint256)} ~= 2000]`,
      error: "write `assert @near!($a $b 5)`",
    },
    {
      name: "rejects unwrapped top-level infix with a wrap hint",
      script: `assert ${TOKEN}::!{supply()(uint256)} + 1 > 0`,
      error: "wrap arithmetic in @calc!",
    },
    {
      name: "rejects @near! on a string return",
      script: `assert @near!(${TOKEN}::!{name()(string)} "x" 1)`,
      error: "takes two numbers",
    },
    {
      name: "keeps a negative approximate center outside the unsigned range",
      script: `assert @near!(${TOKEN}::!{supply()(uint256)} -5 1)`,
      error: "uint256",
    },
    {
      name: "keeps an unsigned range with a live tolerance too",
      script: `assert @near!(${TOKEN}::!{supply()(uint256)} -5 ${TOKEN}::!{margin()(uint256)})`,
      error: "uint256",
    },
    {
      name: "rejects fractional centers even with a live tolerance",
      script: `assert @near!(1.5 ${TOKEN}::!{supply()(uint256)} ${TOKEN}::!{margin()(uint256)})`,
      error: "needs a whole number to compare with",
    },
    {
      name: "detects missing spaces around operators",
      script: `assert [@calc!(supply+1) > 0]`,
      error: "Missing spaces around operator",
    },
    {
      name: "rejects on-chain helpers outside an assertion",
      script: `set $x @receipts:block.timestamp!`,
      error: "only valid inside an on-chain expression",
    },
    {
      name: "rejects @chainId! with arguments",
      script: `assert [@chainId!(1) == 100]`,
      error: "@chainId! takes no arguments",
    },
    {
      name: "rejects a non-address @codeHash! account",
      script: `assert [@codeHash!(123) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      error: "must resolve to an address",
    },
    {
      name: "rejects a @codeHash! call not returning a single address",
      script: `assert [@codeHash!(${TOKEN}::!{decimals()(uint256)}) == 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      error: "must return a single address",
    },
    {
      name: "rejects an ordering comparison on @codeHash!",
      script: `assert [@codeHash!(${TOKEN}) > 0x0102030405060708091011121314151617181920212223242526272829303132]`,
      error: "not supported",
    },
    {
      name: "only accepts declared word operators",
      script: `assert [@bytes!(1 "constructor" 1) > 0]`,
      error: "@bytes! operator must be one of",
    },
    {
      name: "rejects an unknown @bytes! operator",
      script: `assert [@bytes!(${TOKEN}::!{supply()(uint256)} "+" 1) > 0]`,
      error: '@bytes! operator must be one of "&" "|" "xor" "<<" ">>"',
    },
    {
      name: "rejects @bytes! on a string return",
      script: `assert [@bytes!(${TOKEN}::!{name()(string)}) > 0]`,
      error: "needs 32-byte word operands",
    },
    {
      name: "rejects negating a string return",
      script: `assert @bool!(not ${TOKEN}::!{name()(string)})`,
      error: "expected a boolean operand",
    },
    {
      name: "rejects comparing a split array to a scalar string",
      script: `assert [@str.split!(${TOKEN}::!{name()(string)} " ") == "LP"]`,
      error: "a bytes return must be compared against a hex value",
    },
    {
      // Nested string/bytes faces ARE accepted by the chain helpers now
      // (@bytes.len!(@str.split!(…)) composes); a face resolving a WORD
      // still is not — there is no envelope to measure.
      name: "rejects a word-valued face as the call of another chain helper",
      script: `assert [@bytes.len!(@balance!(XDAI ${HOLDER})) == 32]`,
      error: "must resolve a string/bytes value on-chain",
    },
    {
      name: "rejects ordering comparisons on strings",
      script: `assert @bool!(@str.split!(${TOKEN}::!{name()(string)} " " 0) > "A")`,
      error: "strings only support == and !=",
    },
    {
      name: "rejects arithmetic operators inside @bool!",
      script: `assert @bool!(${TOKEN}::!{supply()(uint256)} + 1)`,
      error: "Use @calc!",
    },
    {
      name: "rejects a mid-chain lens that selects a dynamic array",
      script: `assert [${TOKEN}::!{poolInfo()(uint112[],uint112,address)}[$ _ _]::!{symbol()(string)} == "WETH"]`,
      error: "must be a single-word value",
    },
    {
      name: "rejects a multi-value intermediate hop without a lens",
      script: `assert [${TOKEN}::!{poolInfo()(uint112,uint112,address)}::!{symbol()(string)} == "WETH"]`,
      error: "select one with a lens",
    },
    // ---- ::!{} on-chain read hops -----------------------------------------
    {
      name: "rejects a multi-return ::! read without a lens",
      script: `assert [${TOKEN}::!{getReserves()(uint112,uint112)} > 0]`,
      error: "use a destructure lens to select one",
    },
    {
      name: "rejects a non-address constant ::! read target",
      script: `assert [123::!{totalSupply()(uint256)} > 0]`,
      error: "must resolve to an address",
    },
    {
      name: "rejects a multi-word value as a ::! read target",
      script: `assert [${TOKEN}::!{getReserves()(uint112,uint112)}::!{totalSupply()(uint256)} > 0]`,
      error: "must be a single-word value",
    },
    {
      name: "rejects a ::! argument-count mismatch",
      script: `assert [${TOKEN}::!{balanceOf(address)(uint256)} > 0]`,
      error: "expects 1 argument",
    },
    {
      name: "rejects ::! outside an assertion",
      script: `set $x ${TOKEN}::!{totalSupply()(uint256)}`,
      error: "only valid inside an on-chain expression",
    },
    // ---- nested live call arguments ----------------------------------------
    {
      name: "rejects a word-typed nested call argument with a mismatched type",
      script: `assert [${A}::!{a(uint256)(uint256) ${B}::!{b()(address)}} == 1]`,
      error: "resolves a address value",
    },
    {
      name: "rejects a dynamic nested argument with a mismatched envelope type",
      script: `assert [${A}::!{a(uint256[])(uint256) ${B}::!{b()(address,address[][])}[_ [_ $]]} == 1]`,
      error: "adjust the lens to select a matching value",
    },
  ],
});
