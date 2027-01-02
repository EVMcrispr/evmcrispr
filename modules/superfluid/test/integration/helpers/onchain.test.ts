import "../../setup";
import { CORE_ADDRESS } from "@evmcrispr/sdk/onchain";
import { OPERATIONS_ADDRESS } from "@evmcrispr/sdk/onchain/compiler";
import { expect } from "@evmcrispr/test-utils";
import type { DecodedParam } from "@evmcrispr/test-utils/evml";
import {
  createAssertDecoders,
  describeCommand,
  selectorOf,
  word,
} from "@evmcrispr/test-utils/evml";
import { getAddress } from "viem";
import {
  CFA_FORWARDER,
  GDA_FORWARDER,
  RATE_1000_PER_MONTH,
  RECEIVER,
  SOME_ADDRESS,
  USDC,
  USDCX,
} from "../../fixtures";

const ASSERTIONS = getAddress(CORE_ADDRESS);
const OPERATIONS = getAddress(OPERATIONS_ADDRESS);

/** A GDA pool is a composition-time staticcall TARGET, never called while
 *  the expression is built, so any address exercises the encoding. */
const POOL = getAddress("0x1111111111111111111111111111111111111111");

const preamble = `load superfluid`;

const d = createAssertDecoders({
  assertions: ASSERTIONS,
  operators: OPERATIONS,
});

const args = (...values: bigint[]) =>
  values.map((v) => word(v).slice(2)).join("");

/**
 * Every flow rate and real-time balance is signed, and ERC-8211's inline
 * constraints compare unsigned words, so an ordering comparison over one
 * lowers to the int256 overload on the Operations contract, judged EQ 1.
 * Returns the left operand — the read itself.
 */
function signedCmp(param: DecodedParam, fn: string, rhs: bigint) {
  const { a, b } = d.expectOpJudge(param, `${fn}(int256,int256)`);
  d.expectRawWord(b, rhs);
  return a;
}

/** Validate a param as pick(word) over a direct staticcall and return
 *  the inner call. */
function pickedCall(param: DecodedParam, wordIndex: bigint) {
  const pick = d.core(param);
  expect(pick.functionName).to.equal("pick");
  expect(pick.args[1]).to.equal(wordIndex);
  return d.staticCallOf(pick.args[0] as unknown as DecodedParam);
}

describeCommand("assert (superfluid on-chain faces)", {
  describeName: "Superfluid > helpers > on-chain faces",
  preamble,
  cases: [
    {
      name: "compiles @underlying! to a direct getUnderlyingToken() staticcall",
      script: `assert [@underlying!(${USDCX}) == ${USDC}] --because "the stream is paid in USDC"`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(param);
        expect(call.target).to.equal(getAddress(USDCX));
        expect(call.data).to.equal(selectorOf("getUnderlyingToken()"));
        d.expectConstraint(param, "Eq", BigInt(getAddress(USDC)));
      },
    },
    {
      name: "folds a nested @token to the composition-time list resolution",
      script: `assert [@underlying!(@superfluid:token(USDCx)) == ${USDC}]`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        // @token folded to the SuperToken address at composition time;
        // the assertion carries only the live underlying read.
        const call = d.staticCallOf(param);
        expect(call.target).to.equal(getAddress(USDCX));
        expect(call.data).to.equal(selectorOf("getUnderlyingToken()"));
      },
    },
    {
      name: "compiles @flow! to a CFA forwarder getFlowrate() staticcall",
      script: `assert [@flow!(${USDCX} ${SOME_ADDRESS} ${RECEIVER}) > 0] --because "the receiver lives on this stream"`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        // The int96 rate is typed before the int256 compare takes it.
        const call = d.staticCallOf(
          d.checkedReadOf(signedCmp(param, "gt", 0n), "(int96)"),
        );
        expect(call.target).to.equal(getAddress(CFA_FORWARDER));
        expect(call.data).to.equal(
          `${selectorOf("getFlowrate(address,address,address)")}${args(
            BigInt(USDCX),
            BigInt(SOME_ADDRESS),
            BigInt(RECEIVER),
          )}`,
        );
      },
    },
    {
      name: "resolves a @flow! SuperToken symbol at composition time",
      script: `assert [@flow!(USDCx ${SOME_ADDRESS} ${RECEIVER}) > 0]`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(signedCmp(param, "gt", 0n));
        expect(call.data).to.contain(word(BigInt(USDCX)).slice(2));
      },
    },
    {
      name: "sums the CFA and GDA halves of @netFlow! on-chain",
      script: `assert [@netFlow!(${USDCX} ${SOME_ADDRESS}) >= 0] --because "an account that drains is liquidated"`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        // int96 rates go signed: the add picks its int256 overload.
        const segments = d.opReadOf(
          signedCmp(param, "ge", 0n),
          "add(int256,int256)",
        );
        expect(segments).to.have.lengthOf(2);
        const cfa = d.staticCallOf(d.checkedReadOf(segments[0], "(int96)"));
        expect(cfa.target).to.equal(getAddress(CFA_FORWARDER));
        expect(cfa.data).to.equal(
          `${selectorOf("getAccountFlowrate(address,address)")}${args(
            BigInt(USDCX),
            BigInt(SOME_ADDRESS),
          )}`,
        );
        const gda = d.staticCallOf(d.checkedReadOf(segments[1], "(int96)"));
        expect(gda.target).to.equal(getAddress(GDA_FORWARDER));
        expect(gda.data).to.equal(
          `${selectorOf("getNetFlow(address,address)")}${args(
            BigInt(USDCX),
            BigInt(SOME_ADDRESS),
          )}`,
        );
      },
    },
    {
      name: "floors the @buffer! rate literal at composition time",
      script: `assert [@buffer!(${USDCX} 1000e18/mo) < 1e18] --because "the buffer is locked while the stream lasts"`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(param);
        expect(call.target).to.equal(getAddress(CFA_FORWARDER));
        expect(call.data).to.equal(
          `${selectorOf("getBufferAmountByFlowrate(address,int96)")}${args(
            BigInt(USDCX),
            RATE_1000_PER_MONTH,
          )}`,
        );
      },
    },
    {
      name: "picks the available balance word of @balance!",
      script: `assert [@balance!(${USDCX} ${SOME_ADDRESS}) > 0] --because "an account without balance is liquidated"`,
      validate: (actions) => {
        // realtimeBalanceOfNow returns four words; word 0 is the
        // available balance, so the operand stays one word.
        const { param } = d.decodeAssert(actions);
        const call = pickedCall(signedCmp(param, "gt", 0n), 0n);
        expect(call.target).to.equal(getAddress(USDCX));
        expect(call.data).to.equal(
          `${selectorOf("realtimeBalanceOfNow(address)")}${args(
            BigInt(SOME_ADDRESS),
          )}`,
        );
      },
    },
    {
      name: "picks the claimable word of @claimable!",
      script: `assert [@claimable!(${POOL} ${RECEIVER}) > 0] --because "claiming nothing wastes gas"`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = pickedCall(signedCmp(param, "gt", 0n), 0n);
        expect(call.target).to.equal(POOL);
        expect(call.data).to.equal(
          `${selectorOf("getClaimableNow(address)")}${args(BigInt(RECEIVER))}`,
        );
      },
    },
    {
      name: "judges @connected! as a bool read on the GDA forwarder",
      script: `assert @connected!(${POOL} ${RECEIVER})`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(param);
        expect(call.target).to.equal(getAddress(GDA_FORWARDER));
        expect(call.data).to.equal(
          `${selectorOf("isMemberConnected(address,address)")}${args(
            BigInt(POOL),
            BigInt(RECEIVER),
          )}`,
        );
        d.expectConstraint(param, "Eq", 1n);
      },
    },
    {
      name: "compiles the pool-targeted unit reads",
      script: `assert [@units!(${POOL} ${RECEIVER}) > 0]`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(param);
        expect(call.target).to.equal(POOL);
        expect(call.data).to.equal(
          `${selectorOf("getUnits(address)")}${args(BigInt(RECEIVER))}`,
        );
      },
    },
    {
      name: "compiles @totalUnits! to a no-argument pool read",
      script: `assert [@totalUnits!(${POOL}) > 0]`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(param);
        expect(call.target).to.equal(POOL);
        expect(call.data).to.equal(selectorOf("getTotalUnits()"));
      },
    },
    {
      name: "compiles @memberFlowrate! as a signed pool read",
      script: `assert [@memberFlowrate!(${POOL} ${RECEIVER}) >= 0]`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(
          d.checkedReadOf(signedCmp(param, "ge", 0n), "(int96)"),
        );
        expect(call.target).to.equal(POOL);
        expect(call.data).to.equal(
          `${selectorOf("getMemberFlowRate(address)")}${args(BigInt(RECEIVER))}`,
        );
      },
    },
    {
      name: "compiles @distributionFlowrate! on the GDA forwarder",
      script: `assert [@distributionFlowrate!(${USDCX} ${SOME_ADDRESS} ${POOL}) > 0]`,
      validate: (actions) => {
        const { param } = d.decodeAssert(actions);
        const call = d.staticCallOf(
          d.checkedReadOf(signedCmp(param, "gt", 0n), "(int96)"),
        );
        expect(call.target).to.equal(getAddress(GDA_FORWARDER));
        expect(call.data).to.equal(
          `${selectorOf("getFlowDistributionFlowRate(address,address,address)")}${args(
            BigInt(USDCX),
            BigInt(SOME_ADDRESS),
            BigInt(POOL),
          )}`,
        );
      },
    },
    {
      name: "folds a live @connected! member into a core read splice",
      script: `assert @connected!(${POOL} ${POOL}::!{admin()(address)})`,
      validate: (actions) => {
        // The pool travels as calldata to the forwarder here, so the
        // member may resolve on-chain: the read is spliced, not baked.
        const { param } = d.decodeAssert(actions);
        const { target, selector, segments } = d.readOf(param);
        d.expectRawWord(target, BigInt(GDA_FORWARDER));
        expect(selector).to.equal(
          selectorOf("isMemberConnected(address,address)"),
        );
        expect(segments).to.have.lengthOf(2);
        d.expectRawWord(segments[0], BigInt(POOL));
        expect(d.staticCallOf(d.cutReadOf(segments[1])).target).to.equal(POOL);
      },
    },
    {
      name: "splices a live SuperToken into the forwarder call",
      script: `assert [@flow!(${USDCX}::!{getUnderlyingToken()(address)} ${SOME_ADDRESS} ${RECEIVER}) > 0]`,
      validate: (actions) => {
        // The SuperToken is an argument of the forwarder's getFlowrate, so
        // a call that returns it is resolved when the assertion runs.
        const { param } = d.decodeAssert(actions);
        // A flow rate is signed, so `> 0` wraps the read in a signed compare.
        const { target, selector, segments } = d.readOf(
          d.checkedReadOf(signedCmp(param, "gt", 0n), "(int96)"),
        );
        d.expectRawWord(target, BigInt(CFA_FORWARDER));
        expect(selector).to.equal(
          selectorOf("getFlowrate(address,address,address)"),
        );
        expect(d.staticCallOf(d.cutReadOf(segments[0])).target).to.equal(USDCX);
      },
    },
  ],
});
