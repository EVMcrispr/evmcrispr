import { describe, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  CORE_ADDRESS,
  encodeCond,
  type InputParam,
  OUTPUT_FETCHER_TYPE,
  PARAM_TYPE,
  rawParam,
  staticCallParam,
} from "@evmcrispr/sdk/onchain";
import {
  balanceParam,
  type ComposableExecution,
  encodeComposable,
  targetParam,
  wordParam,
} from "@evmcrispr/sdk/onchain/compiler";
import { expect } from "@evmcrispr/test-utils";
import {
  encodeAbiParameters,
  encodeFunctionData,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { CANONICAL_DEPLOYMENT as D } from "../../src/addresses";
import {
  type AllowOpts,
  assessCompeting,
  assessReviewState,
  assessSafeTx,
  assessSafeTxEffects,
  blockedBy,
  enforceFindings,
  requiredOptions,
  SAFE_SELF_ABI,
  type SafeState,
} from "../../src/utils/assess";
import { buildSafeTx, type SafeTx } from "../../src/utils/safeTx";
import {
  decodeSafeTxCalls,
  expectKind,
  reviewSafeSignable,
  transactionSignable,
} from "../../src/utils/signables";

const SAFE = "0x1111111111111111111111111111111111111111" as const;
const OTHER = "0x2222222222222222222222222222222222222222" as const;
const TOKEN = "0x3333333333333333333333333333333333333333" as const;
const A = "0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa" as const;
const B = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" as const;
const C = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC" as const;
const SENTINEL = "0x0000000000000000000000000000000000000001" as const;

const self = (
  functionName: (typeof SAFE_SELF_ABI)[number]["name"],
  args: readonly unknown[],
): TransactionAction => ({
  to: SAFE,
  data: encodeFunctionData({
    abi: SAFE_SELF_ABI,
    functionName,
    args,
  } as never),
});
const transfer: TransactionAction = { to: OTHER, value: 1n };

const signableOf = (tx: SafeTx) => {
  const signable = transactionSignable(1, SAFE, tx);
  expectKind(signable, "transaction");
  return signable;
};
const state: SafeState = {
  owners: [A, B],
  threshold: 2n,
  guard: zeroAddress,
  "module-guard": TOKEN,
  "fallback-handler": D.fallbackHandler,
};
const assess = (tx: SafeTx, withState: typeof state | null = state) =>
  assessSafeTx(
    SAFE,
    tx,
    decodeSafeTxCalls(signableOf(tx)),
    withState ?? undefined,
  );
const checks = (tx: SafeTx) => assess(tx).map((f) => f.check);
const txOf = (actions: TransactionAction[], extra: Partial<SafeTx> = {}) => ({
  ...buildSafeTx(actions, 0n, D),
  ...extra,
});
const blocked = (tx: SafeTx, allow: AllowOpts = {}) =>
  blockedBy(assess(tx), allow).map((f) => f.check);

describe("Safe > utils > assess", () => {
  it("finds nothing in a plain transfer or a call-only batch", () => {
    expect(assess(txOf([transfer]))).to.eql([]);
    expect(assess(txOf([transfer, transfer]))).to.eql([]);
  });

  it("lifts an untrusted delegatecall only for the listed target", () => {
    const tx = txOf([{ to: OTHER, data: "0x", operation: 1 }]);
    expect(assess(tx)[0]).to.deep.include({
      check: "delegatecall",
      allow: "allow-delegate-call-to",
      values: [OTHER],
      path: "calls[0]",
    });
    expect(blocked(tx, { "allow-delegate-call-to": [TOKEN] })).to.eql([
      "delegatecall",
    ]);
    // Addresses match whatever their case; extra ones do no harm.
    expect(
      blocked(tx, { "allow-delegate-call-to": [TOKEN, OTHER.toUpperCase()] }),
    ).to.eql([]);
    expect(blocked(tx, { "allow-delegate-call-to": OTHER })).to.eql([]);
  });

  it("trusts MultiSendCallOnly, SignMessageLib and the fixed-target SafeMigration", () => {
    for (const to of [D.multiSendCallOnly, D.signMessageLib])
      expect(checks(txOf([{ to, data: "0x", operation: 1 }]))).to.eql([]);
    const [migration] = assess(
      txOf([
        {
          to: D.migration,
          data: toFunctionSelector("migrateL2WithFallbackHandler()"),
          operation: 1,
        },
      ]),
    );
    expect(migration.severity).to.equal("notice");
    expect(migration.message).to.include(D.l2Singleton);
    expect(migration.message).to.include(D.fallbackHandler);
  });

  it("trusts MultiSend only as far as its inner delegatecalls", () => {
    const tx = txOf([transfer, { to: OTHER, data: "0x", operation: 1 }]);
    expect(tx.to).to.equal(D.multiSend);
    const [finding] = assess(tx);
    expect(finding.check).to.equal("delegatecall");
    expect(finding.path).to.equal("calls[0].calls[1]");
    // Undecodable MultiSend calldata hides what it runs as the Safe.
    expect(blocked({ ...tx, data: "0xdeadbeef" })).to.eql(["delegatecall"]);
  });

  it("recognizes upper-case Safe management and batch selectors", () => {
    const upper = (tx: SafeTx): SafeTx => ({
      ...tx,
      data: `0x${tx.data.slice(2).toUpperCase()}`,
    });
    const add = self("addOwnerWithThreshold", [C, 2n]);
    for (const tx of [txOf([add]), txOf([transfer, add])]) {
      expect(blocked(upper(tx))).to.eql(["new-owners"]);
    }
    const migration = txOf([
      {
        to: D.migration,
        operation: 1,
        data: toFunctionSelector("migrateL2WithFallbackHandler()"),
      },
    ]);
    expect(assess(upper(migration))).to.eql(assess(migration));
  });

  it("does not announce an upgrade from unrecognized migration calldata", () => {
    const tx = txOf([{ to: D.migration, operation: 1, data: "0xdeadbeef" }]);
    expect(checks(tx)).to.eql(["unverified-call"]);
  });

  it("judges owner changes by their net effect on the current owners", () => {
    // Adding C at the current threshold only needs C.
    const add = txOf([self("addOwnerWithThreshold", [C, 2n])]);
    expect(blocked(add)).to.eql(["new-owners"]);
    expect(blocked(add, { "allow-new-owners": [C] })).to.eql([]);
    expect(blocked(add, { "allow-new-owners": [OTHER] })).to.eql([
      "new-owners",
    ]);

    // A swap is one owner in, one out; the threshold stays.
    const swap = txOf([self("swapOwner", [SENTINEL, B, C])]);
    expect(assess(swap).map((f) => [f.check, f.values])).to.eql([
      ["new-owners", [C]],
      ["removed-owners", [B]],
    ]);

    // A threshold change names the resulting threshold.
    const threshold = txOf([self("changeThreshold", [1n])]);
    expect(assess(threshold)[0].message).to.include("from 2 to 1");
    expect(blocked(threshold, { "allow-change-threshold-to": 2 })).to.eql([
      "threshold",
    ]);
    expect(blocked(threshold, { "allow-change-threshold-to": 1 })).to.eql([]);

    // Re-setting the current threshold, or adding and removing the same
    // owner, changes nothing.
    expect(blocked(txOf([self("changeThreshold", [2n])]))).to.eql([]);
    expect(
      blocked(
        txOf([
          self("addOwnerWithThreshold", [C, 2n]),
          self("removeOwner", [SENTINEL, C, 2n]),
        ]),
      ),
    ).to.eql([]);
  });

  it("falls back to each call's arguments without chain state", () => {
    const tx = txOf([self("addOwnerWithThreshold", [C, 2n])]);
    expect(assess(tx, null).map((f) => [f.check, f.values])).to.eql([
      ["new-owners", [C]],
      ["threshold", ["2"]],
    ]);
  });

  it("binds modules to their addresses", () => {
    const tx = txOf([
      transfer,
      self("enableModule", [C]),
      self("disableModule", [SENTINEL, A]),
    ]);
    expect(assess(tx).map((f) => [f.check, f.severity, f.path])).to.eql([
      ["new-module", "block", "calls[0].calls[1]"],
      ["disable-module", "notice", "calls[0].calls[2]"],
    ]);
    expect(blocked(tx, { "allow-new-modules": C })).to.eql([]);
  });

  it("judges each guard and the fallback handler by the value it ends at", () => {
    const tx = txOf([
      self("setGuard", [OTHER]),
      self("setModuleGuard", [zeroAddress]),
      self("setFallbackHandler", [C]),
    ]);
    const findings = assess(tx);
    expect(findings.map((f) => [f.check, f.values])).to.eql([
      ["guard", [OTHER]],
      ["module-guard", [zeroAddress]],
      ["fallback-handler", [C]],
    ]);
    expect(findings[1].message).to.equal(
      `removes the module guard (was ${TOKEN})`,
    );
    // One slot's allowance says nothing about the other's.
    expect(blocked(tx, { "allow-guard-to": OTHER })).to.eql([
      "module-guard",
      "fallback-handler",
    ]);
    expect(
      blocked(tx, {
        "allow-guard-to": OTHER,
        "allow-module-guard-to": "none",
        "allow-fallback-handler-to": C,
      }),
    ).to.eql([]);
    expect(requiredOptions(blockedBy(findings))).to.eql([
      `--allow-guard-to ${OTHER}`,
      "--allow-module-guard-to none",
      `--allow-fallback-handler-to ${C}`,
    ]);
  });

  it("ignores settings a transaction leaves as they were", () => {
    expect(
      assess(
        txOf([
          self("setGuard", [OTHER]),
          self("setGuard", [zeroAddress]),
          self("setModuleGuard", [TOKEN]),
          self("setFallbackHandler", [D.fallbackHandler]),
        ]),
      ),
    ).to.eql([]);
    // SafeMigration sets the deployment's own handler.
    expect(
      checks(
        txOf([
          transfer,
          {
            to: D.migration,
            data: toFunctionSelector("migrateWithFallbackHandler()"),
            operation: 1,
          },
        ]),
      ),
    ).to.eql(["migration"]);
  });

  it("decodes the Safe's own management calls and names plain transfers", () => {
    const [call] = decodeSafeTxCalls(
      signableOf(txOf([self("changeThreshold", [1n])])),
    );
    expect(call.decoded).to.deep.include({
      status: "decoded",
      source: "safe",
      signature: "changeThreshold(uint256)",
    });
    const label = (a: TransactionAction) =>
      decodeSafeTxCalls(signableOf(txOf([a])))[0].decoded.label;
    expect(label({ to: SAFE })).to.equal("rejection");
    expect(label({ to: SAFE, value: 1n })).to.equal("self-transfer");
    expect(label({ to: OTHER })).to.equal("zero-value-transfer");
    expect(label(transfer)).to.equal("transfer");
  });

  it("blocks any gas refund behind a plain flag", () => {
    const refund = (extra: Partial<SafeTx>) => txOf([transfer], extra);
    expect(blocked(refund({ gasPrice: 5n }))).to.eql(["gas-refund"]);
    const both = assess(refund({ gasToken: TOKEN, refundReceiver: OTHER }));
    expect(both.length).to.equal(1);
    expect(both[0].message).to.include("hiding a transfer");
    expect(
      blocked(refund({ gasToken: TOKEN }), { "allow-gas-refund": true }),
    ).to.eql([]);
  });

  it("blocks competing transactions, except for a rejection", () => {
    const tx = txOf([transfer]);
    expect(assessCompeting(SAFE, tx, [])).to.eql([]);
    expect(assessCompeting(SAFE, tx, ["0xaa"])[0].allow).to.equal(
      "allow-competing",
    );
    expect(
      assessCompeting(SAFE, txOf([{ to: SAFE }]), ["0xaa"])[0].severity,
    ).to.equal("notice");
    expect(assessCompeting(SAFE, tx, undefined)[0].severity).to.equal("notice");
  });

  it("flags only the signatures that cannot count", () => {
    const findings = assessReviewState({
      readiness: "ready",
      chain: { nonce: "3" },
      signatures: [
        { owner: A, status: "valid" },
        { owner: B, status: "invalid" },
        { owner: C, status: "not-owner" },
      ],
    });
    expect(findings.map((f) => f.message)).to.eql([
      `the signature of ${B} is invalid; it is not counted`,
      `the signature of ${C} is not-owner; it is not counted`,
    ]);
  });

  it("warns about a future nonce only when earlier transactions are pending", () => {
    const report = { chain: { nonce: "3" }, signatures: [] };
    expect(assessReviewState({ ...report, readiness: "ready" })).to.eql([]);
    expect(assessReviewState({ ...report, readiness: "future-nonce" })).to.eql([
      {
        check: "future-nonce",
        severity: "notice",
        message:
          "its nonce is ahead of the on-chain nonce 3: earlier transactions must execute first",
      },
    ]);
  });

  it("refuses a consumed nonce with no way around it", () => {
    const [finding] = assessReviewState({
      readiness: "nonce-consumed",
      chain: { nonce: "3" },
      signatures: [],
    });
    expect(finding.allow).to.equal(undefined);
    expect(() =>
      enforceFindings([finding], { "allow-competing": true }, "safe:confirm"),
    ).to.throw("can never execute");
  });

  it("prints the exact options that lift every blocking finding", () => {
    const tx = txOf(
      [
        self("addOwnerWithThreshold", [C, 3n]),
        { to: OTHER, data: "0x", operation: 1 },
      ],
      { gasPrice: 1n },
    );
    const options = requiredOptions(blockedBy(assess(tx)));
    expect(options).to.eql([
      `--allow-delegate-call-to ${OTHER}`,
      `--allow-new-owners ${C}`,
      "--allow-change-threshold-to 3",
      "--allow-gas-refund true",
    ]);
    expect(() => enforceFindings(assess(tx), {}, "safe:confirm")).to.throw(
      `if intended, pass ${options.join(" ")}`,
    );
    expect(() =>
      enforceFindings(
        assess(tx),
        {
          "allow-delegate-call-to": [OTHER],
          "allow-new-owners": [C],
          "allow-change-threshold-to": 3n,
          "allow-gas-refund": true,
        },
        "safe:confirm",
      ),
    ).not.to.throw();
  });

  it("reports findings from @safe:verify's review", async () => {
    const report = await reviewSafeSignable(
      signableOf(txOf([self("changeThreshold", [1n])])),
    );
    expect(report.findings.map((f) => f.check)).to.eql(["threshold"]);
  });

  describe("ERC-8211 executor batches", () => {
    const call = (
      target: InputParam,
      data: `0x${string}`,
      args: InputParam[] = [rawParam(`0x${data.slice(10)}`)],
    ): ComposableExecution => ({
      functionSig: data.slice(0, 10) as `0x${string}`,
      inputParams: [
        { ...target, paramType: PARAM_TYPE.Target },
        { ...wordParam(0n), paramType: PARAM_TYPE.Value },
        ...args,
      ],
      outputParams: [],
    });
    const smart = (executions: ComposableExecution[]) =>
      txOf([
        {
          to: COMPOSABLE_EXECUTOR_ADDRESS,
          data: encodeComposable(executions, "delegatecall"),
          operation: 1,
        },
      ]);
    const addOwner = self("addOwnerWithThreshold", [C, 2n]).data!;
    const when = (param: InputParam, fallback: `0x${string}`) =>
      staticCallParam(
        CORE_ADDRESS,
        encodeCond(wordParam(1n), param, rawParam(fallback)),
      );

    it("checks every call the executor makes instead of refusing it", () => {
      const tx = smart([
        call(targetParam(TOKEN), "0xa9059cbb"),
        call(targetParam(SAFE), addOwner),
      ]);
      // The token call is listed undecoded; nothing refuses the executor.
      expect(checks(tx)).to.eql(["unverified-call", "new-owners"]);
      expect(blocked(tx, { "allow-new-owners": C })).to.eql([]);
      const [executor] = decodeSafeTxCalls(signableOf(tx));
      expect(executor.decoded.source).to.equal("erc-8211");
      expect(executor.decoded.calls![1].decoded.signature).to.equal(
        "addOwnerWithThreshold(address,uint256)",
      );
    });

    it("keeps the same owner check with uppercase executor calldata", () => {
      const tx = smart([call(targetParam(SAFE), addOwner)]);
      expect(
        blocked({ ...tx, data: `0x${tx.data.slice(2).toUpperCase()}` }),
      ).to.eql(["new-owners"]);
    });

    it("sees through runtime conditions with an empty fallback", () => {
      const tx = smart([
        call(when(targetParam(SAFE), `0x${"00".repeat(32)}`), addOwner, [
          when(rawParam(`0x${addOwner.slice(10)}`), "0x"),
        ]),
      ]);
      expect(checks(tx)).to.eql(["new-owners"]);
      const [executor] = decodeSafeTxCalls(signableOf(tx));
      expect(executor.decoded.calls![0].decoded.conditional).to.be.true;
      // A fallback that names another target is not a condition.
      expect(
        blocked(
          smart([
            call(
              when(targetParam(TOKEN), `0x${SAFE.slice(2).padStart(64, "0")}`),
              "0xa9059cbb",
            ),
          ]),
        ),
      ).to.eql(["delegatecall"]);
    });

    it("keeps runtime arguments to other contracts, but not to the Safe", () => {
      const runtimeArg = [balanceParam(TOKEN, SAFE)];
      const transferAll = smart([
        call(targetParam(TOKEN), "0x2e1a7d4d", runtimeArg),
      ]);
      expect(blocked(transferAll)).to.eql([]);
      expect(checks(transferAll)).to.eql(["unverified-call"]);
      const [executor] = decodeSafeTxCalls(signableOf(transferAll));
      expect(executor.decoded.calls![0].decoded.runtime).to.eql(["data"]);

      const toSafe = smart([call(targetParam(SAFE), "0x694e80c3", runtimeArg)]);
      expect(blocked(toSafe)).to.eql(["delegatecall"]);
      expect(assess(toSafe)[0].message).to.include(
        "a call to the Safe itself with arguments resolved at execution time",
      );
    });

    describe("outputs", () => {
      const SLOT = `0x${"ca".repeat(32)}` as const;
      // The two output layouts the SDK writes: a return capture
      // (count, storage, slot) and a snapshot (count, core, calldata,
      // storage, slot).
      const execResult = (storage: `0x${string}`) => ({
        fetcherType: OUTPUT_FETCHER_TYPE.ExecResult,
        paramData: encodeAbiParameters(
          [{ type: "uint256" }, { type: "address" }, { type: "bytes32" }],
          [1n, storage, SLOT],
        ),
      });
      const snapshot = (storage: `0x${string}`) => ({
        fetcherType: OUTPUT_FETCHER_TYPE.StaticCall,
        paramData: encodeAbiParameters(
          [
            { type: "uint256" },
            { type: "address" },
            { type: "bytes" },
            { type: "address" },
            { type: "bytes32" },
          ],
          [1n, CORE_ADDRESS, "0x12345678", storage, SLOT],
        ),
      });
      const withOutputs = (outputParams: ComposableExecution["outputParams"]) =>
        smart([
          { functionSig: "0x00000000", inputParams: [], outputParams },
          call(targetParam(TOKEN), "0xa9059cbb"),
        ]);

      it("accepts outputs that write to the executor's storage", () => {
        for (const output of [
          execResult(COMPOSABLE_STORAGE_ADDRESS),
          snapshot(COMPOSABLE_STORAGE_ADDRESS),
        ]) {
          const tx = withOutputs([output]);
          expect(blocked(tx)).to.eql([]);
          const [executor] = decodeSafeTxCalls(signableOf(tx));
          expect(executor.decoded.source).to.equal("erc-8211");
        }
      });

      it("refuses outputs that write anywhere else", () => {
        for (const output of [execResult(OTHER), snapshot(OTHER)]) {
          const tx = withOutputs([output]);
          expect(blocked(tx)).to.eql(["delegatecall"]);
          expect(assess(tx)[0].message).to.include(
            "an output that does not write to the executor's storage",
          );
        }
      });
    });

    it("refuses a call target resolved at execution time", () => {
      const tx = smart([
        call(staticCallParam(TOKEN, "0x12345678"), "0xa9059cbb"),
      ]);
      expect(blocked(tx)).to.eql(["delegatecall"]);
      expect(assess(tx)[0].message).to.include(
        "a call target resolved at execution time",
      );
    });
  });

  describe("what a transaction leaves the Safe with", () => {
    const known = { ...state, modules: false };
    const after = (tx: SafeTx) =>
      assessSafeTxEffects(SAFE, tx, decodeSafeTxCalls(signableOf(tx)), state)
        .after;

    it("is the state it was given when nothing touches it", () => {
      expect(after(txOf([transfer, transfer]))).to.eql({ state: known });
    });

    it("is unknown after a call to another contract once a module is enabled", () => {
      // A module can change the Safe from inside any call the Safe makes.
      const reason = `calls ${OTHER} while the Safe has a module enabled, which can change the Safe from inside that call`;
      const tx = txOf([transfer]);
      expect(
        assessSafeTxEffects(SAFE, tx, decodeSafeTxCalls(signableOf(tx)), {
          ...state,
          modules: true,
        }).after,
      ).to.eql({ unknown: reason });
      // Enabled by the transaction itself, before the call.
      expect(after(txOf([self("enableModule", [TOKEN]), transfer]))).to.eql({
        unknown: reason,
      });
      // Enabling alone is followed, and remembered for what comes next.
      expect(after(txOf([self("enableModule", [TOKEN])]))).to.eql({
        state: { ...known, modules: true },
      });
    });

    it("is unknown once a module is enabled and the Safe runs a guard or pays a refund", () => {
      // Nothing here calls another contract, but the Safe itself does.
      const effects = (tx: SafeTx, from: SafeState) =>
        assessSafeTxEffects(SAFE, tx, decodeSafeTxCalls(signableOf(tx)), from)
          .after;
      const own = self("changeThreshold", [1n]);
      const guarded = { ...state, guard: OTHER };
      const guardReason = `runs the guard ${OTHER} while the Safe has a module enabled, which can change the Safe from inside that call`;
      expect(effects(txOf([own]), { ...guarded, modules: true })).to.eql({
        unknown: guardReason,
      });
      // The guard runs again after a module the transaction enables.
      expect(effects(txOf([self("enableModule", [TOKEN])]), guarded)).to.eql({
        unknown: guardReason,
      });
      expect(
        effects(txOf([own], { gasPrice: 1n }), { ...state, modules: true }),
      ).to.eql({
        unknown:
          "pays a gas refund while the Safe has a module enabled, which can change the Safe from inside that payment",
      });
      // Without a module, a guard and a refund are followed as before.
      expect(effects(txOf([own], { gasPrice: 1n }), guarded)).to.eql({
        state: { ...guarded, threshold: 1n, modules: false },
      });
    });

    it("lists owners in the order the Safe will", () => {
      // A new owner goes first; a swapped one keeps its predecessor's place.
      expect(
        after(
          txOf([
            self("addOwnerWithThreshold", [C, 3n]),
            self("swapOwner", [A, B, OTHER]),
          ]),
        ),
      ).to.eql({ state: { ...known, owners: [C, A, OTHER], threshold: 3n } });
      expect(after(txOf([self("removeOwner", [SENTINEL, A, 1n])]))).to.eql({
        state: { ...known, owners: [B], threshold: 1n },
      });
    });

    it("carries guards and the fallback handler", () => {
      expect(
        after(
          txOf([
            self("setGuard", [OTHER]),
            self("setFallbackHandler", [zeroAddress]),
          ]),
        ),
      ).to.eql({
        state: { ...known, guard: OTHER, "fallback-handler": zeroAddress },
      });
    });

    it("is unknown after a call that cannot be followed", () => {
      expect(after(txOf([{ to: OTHER, data: "0x", operation: 1 }]))).to.eql({
        unknown: `delegatecalls ${OTHER}, which cannot be followed`,
      });
      expect(after(txOf([{ to: SAFE, data: "0xdeadbeef" }]))).to.eql({
        unknown: "makes the Safe call itself in a way that is not decoded",
      });
    });

    it("is not told without the state to start from", () => {
      const tx = txOf([transfer]);
      expect(
        assessSafeTxEffects(SAFE, tx, decodeSafeTxCalls(signableOf(tx))).after,
      ).to.equal(undefined);
    });
  });
});
