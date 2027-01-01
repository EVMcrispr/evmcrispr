import {
  defineAction,
  extractRevertData,
  isChainFailure,
  type ModuleAction,
  type ModuleActionDescription,
  RevertError,
  words,
} from "@evmcrispr/sdk";
import {
  FETCHER_TYPE,
  PARAM_TYPE,
  type SmartBatchPlan,
} from "@evmcrispr/sdk/onchain";
import { prepareSmartAccountTransaction } from "@evmcrispr/sdk/onchain/compiler";
import {
  type Address,
  createPublicClient,
  custom,
  type EIP1193Parameters,
  getAddress,
  type Hex,
  isAddressEqual,
  type PublicClient,
  type PublicRpcSchema,
  type Transport,
} from "viem";
import { authorization } from "./authorization";
import type { VerifiedAccount } from "./inspect";
import { checkIntent } from "./native";
import { rehearse, same } from "./native-client";
import type { NativeConfig, NativeIntent } from "./native-types";
import {
  assertReviewed,
  type PreparedUserOperation,
  sendUserOperation,
  signUserOperation,
  type UserOperationRequest,
  waitForUserOperation,
} from "./user-operation";

// Keep contract reads on the selected RPC, including the executor and
// adapter probes. A revert must never send a request to a contract's URL.
function accountClient(rpc: PublicClient): PublicClient {
  return createPublicClient({
    chain: rpc.chain,
    transport: custom(
      {
        async request(args: EIP1193Parameters<PublicRpcSchema>) {
          try {
            return await rpc.request(args);
          } catch (error) {
            // Preserve contract reverts without retaining the original error,
            // whose message and cause may contain RPC credentials or payloads.
            const data = extractRevertData(error);
            if (
              args.method === "eth_call" &&
              (data ||
                isChainFailure(error) ||
                (error instanceof Error && "code" in error && error.code === 3))
            ) {
              throw Object.assign(Error("execution reverted"), {
                code: 3,
                data,
              });
            }
            throw Error(`upstream RPC failed for ${args.method}`);
          }
        },
      },
      { retryCount: 0 },
    ),

    pollingInterval: rpc.pollingInterval,
    ccipRead: false,
  });
}

// Keep the raw client for a combined endpoint. Passing signed requests
// through custom() again would discard their per-request no-retry option.
export function clients(
  host: PublicClient,
  transport?: Transport,
): { rpc: PublicClient; bundler: PublicClient } {
  return {
    rpc: accountClient(host),
    bundler: transport
      ? createPublicClient({ transport, ccipRead: false })
      : host,
  };
}

type OperationData = {
  request: UserOperationRequest;
  labels: string[];
  plans: SmartBatchPlan[];
} & (
  | { preview: { profile: VerifiedAccount; callData: Hex } }
  | {
      prepared: PreparedUserOperation;
      signer: Address;
      signOnly: boolean;
      signatures: Hex[];
    }
);

// Describe the same wire steps the executor receives. A dynamic parameter
// is a computation, so there is no fixed target or amount to quote for it.
function describePlans(plans: SmartBatchPlan[]) {
  return plans.flatMap((plan, i) =>
    plan.steps.map((step, j) => {
      const prefix = `Smart batch ${i + 1}, step ${j + 1}${step.line ? `, line ${step.line}` : ""}`;
      if (step.kind === "transaction") {
        const { to, value, data } = step.action;
        return `${prefix} · ${to} · ${value ?? 0n} wei · ${data ?? "0x"}`;
      }
      const { inputParams, functionSig } = step.execution;
      const literal = (type: number) => {
        const param = inputParams.find((p) => p.paramType === type);
        return param?.fetcherType === FETCHER_TYPE.RawBytes
          ? param.paramData
          : undefined;
      };
      const target = literal(PARAM_TYPE.Target);
      const value = literal(PARAM_TYPE.Value);
      // Calldata is assembled in wire order. A segment can span several
      // arguments, or resolve dynamically alongside fixed bytes.
      const args = inputParams
        .filter((p) => p.paramType === PARAM_TYPE.CallData)
        .map((p) =>
          p.fetcherType === FETCHER_TYPE.RawBytes
            ? p.paramData === "0x"
              ? undefined
              : `fixed bytes ${p.paramData}`
            : "runtime arguments",
        );
      return [
        prefix,
        target ? getAddress(`0x${target.slice(-40)}`) : "runtime target",
        value ? `${BigInt(value)} wei` : "runtime value",
        functionSig,
        ...args,
        step.condition ? "runtime condition" : undefined,
      ]
        .filter(Boolean)
        .join(" · ");
    }),
  );
}

export const userOperation = defineAction<OperationData>(
  "accounts",
  "userOperation",
  {
    describe({ from, chainId, data }): ModuleActionDescription {
      const { request, labels } = data;
      const steps = request.calls.map(({ to, value, data }, i) => ({
        label: labels[i],
        call: { to: to!, value: value ?? 0n, data: data ?? ("0x" as Hex) },
      }));
      if ("preview" in data)
        return {
          title: `Preview execution from ${from}`,
          detail: "EntryPoint impersonation",
          meta: "Execution only",
          steps,
          notes: [
            "No validation or fee settlement",
            ...describePlans(data.plans),
          ],
        };
      const { prepared, signer, signOnly, signatures } = data;
      assertReviewed(prepared, request);
      const { profile, operation, signers, maxFeeWei, userOpHash, payer } =
        prepared;
      if (!isAddressEqual(from, profile.address) || chainId !== profile.chainId)
        throw Error("Action differs from the reviewed account or chain");
      if (!signers.some((s) => isAddressEqual(s, signer)))
        throw Error("Connected wallet must be a selected signer");
      if (!signOnly && signatures.length + 1 !== profile.threshold)
        throw Error(
          "Provide the other owners’ signatures or use --sign-only true",
        );
      return {
        title: `${signOnly ? "Sign only" : "Sign and submit"} a UserOperation from ${from}`,
        detail: `${profile.family} on chain ${chainId} · signer ${signer}`,
        meta: `Fee cap ${maxFeeWei} wei`,
        requireReview: true,
        warning: signOnly
          ? "This signature can authorize a real operation. Share it only with trusted co-signers."
          : undefined,
        steps,
        notes: [
          `Authority ${profile.authority}, validator ${profile.validator ?? "none"}, threshold ${profile.threshold}`,
          `Eligible ${profile.signers.join(", ")}`,
          `Selected ${signers.join(", ")}`,
          `Implementation ${profile.implementation}, adapter ${profile.adapter ?? "none"}`,
          `EntryPoint v${profile.entryPointVersion} ${profile.entryPoint}, nonce ${operation.nonce}`,
          `Payer ${payer}, at most ${maxFeeWei} wei plus call values`,
          `Gas limits for verification ${operation.verificationGasLimit}, execution ${operation.callGasLimit}, pre-verification ${operation.preVerificationGas}`,
          `Fee cap ${operation.maxFeePerGas} wei/gas, priority cap ${operation.maxPriorityFeePerGas} wei/gas`,
          profile.authority === "safe-owners"
            ? "EIP-712 SafeOp, validAfter 0, validUntil 0 (no expiry)"
            : "EIP-191 signature of the UserOperation hash",
          `UserOperation hash ${userOpHash}`,
          ...describePlans(data.plans),
          `Atomic execution calldata ${operation.callData}`,
          `--quote ${prepared.quote} --max-fee ${maxFeeWei}`,
        ],
      };
    },
    async send(input, ctx) {
      if (ctx.reviewedAction !== input)
        throw Error(
          "accounts:tx requires host review in handlers.module before signing",
        );
      const action = structuredClone(input);
      if ("preview" in action.data) throw Error("Cannot submit a preview");
      const expected = userOperation.describe(action);
      const serialize = (value: unknown) =>
        JSON.stringify(value, (_, v) =>
          typeof v === "bigint" ? String(v) : v,
        );
      if (serialize(expected) !== serialize(action.description))
        throw Error("UserOperation review changed");
      const { prepared, signer, signOnly, signatures, plans } = action.data;
      const { rpc, bundler } = clients(
        ctx.getPublicClient(action.chainId),
        ctx.bundlerTransports?.[action.chainId],
      );
      for (const plan of plans) await prepareSmartAccountTransaction(rpc, plan);
      if (signatures.length)
        await (await authorization(rpc, prepared)).checkOthers(
          signatures,
          signer,
        );
      const signature = await signUserOperation(
        rpc,
        prepared,
        ctx.walletClient,
        signer,
        ctx.signal,
      );
      if (signOnly) {
        const { quote, maxFeeWei, signers, userOpHash } = prepared;
        ctx.report.exact?.(
          "Signed only. Share with trusted co-signers only.",
          `--signers [${signers.join(" ")}] --quote ${quote} --max-fee ${maxFeeWei} --signatures [${signature}]`,
        );
        return { signature, quote, maxFeeWei, signers, userOpHash };
      }
      const hash = await sendUserOperation(
        rpc,
        prepared,
        [...signatures, signature],
        bundler,
        ctx.signal,
        plans,
      );
      ctx.report.note(words`Submitted UserOperation ${hash}`);
      const receipt = await waitForUserOperation(rpc, prepared, bundler, {
        signal: ctx.signal,
      });
      ctx.onSent?.(receipt.transactionHash);
      // A transaction may include unrelated operations. Even a capture on
      // an enclosing block must never see that bundle as this action's events.
      return {
        status: receipt.status,
        transactionHash: receipt.transactionHash,
        blockNumber: receipt.blockNumber,
        logs: [],
      };
    },
    async simulate({ chainId, from, data }, ctx) {
      if (ctx.chainId !== chainId) throw Error("Wrong fork chain");
      ctx.report.warn(
        "Execution-only preview. EntryPoint validation, gas settlement and bundler acceptance are untested.",
      );
      if (!("preview" in data) && data.signOnly)
        throw Error("A sign-only request cannot execute on the fork");
      const { profile, callData } =
        "preview" in data
          ? data.preview
          : {
              profile: data.prepared.profile,
              callData: data.prepared.operation.callData,
            };
      const gas =
        "preview" in data ? 30000000n : data.prepared.operation.callGasLimit;
      await ctx.checkpoint();
      try {
        const result = await ctx.call({
          caller: profile.entryPoint,
          to: from,
          data: callData,
          value: 0n,
          gas,
          isStatic: false,
        });
        if (!result.success)
          throw new RevertError(
            result.error ?? "UserOperation execution reverted",
            result.returnData,
          );
        await ctx.commit();
        return {
          status: "success",
          transactionHash: ctx.transactionHash,
          gasUsed: result.gasUsed,
          logs: result.logs.map((log, logIndex) => ({ ...log, logIndex })),
        };
      } catch (error) {
        await ctx.revert();
        throw error;
      }
    },
  },
);

// sim:fork dispatches through the global action definition. Only an action
// collected inside this reader's simulation may query its pinned session.
type NativeAction = ModuleAction<NativeIntent>;
const previews = new WeakMap<
  NativeAction,
  { action: NativeAction; config: NativeConfig; signal?: AbortSignal }
>();
export function stageNativePreview(
  action: NativeAction,
  config: NativeConfig,
  signal?: AbortSignal,
) {
  previews.set(action, { action: structuredClone(action), config, signal });
}

export const nativeFrames = defineAction<NativeIntent>(
  "accounts",
  "nativeFrames",
  {
    describe({ chainId, from, data }) {
      checkIntent(data);
      if (chainId !== 31337 || from !== data.account)
        throw Error("Wrong local Frames account or chain");
      return {
        requireReview: true,
        title: `Pay from ${from} via local Frames`,
        detail: `Chain 31337 · session ${data.sessionId}`,
        meta: `Fee cap ${data.maxFeeWei} wei`,
        steps: data.calls.map(({ to, value }, i) => ({
          label: `Payment ${i + 1}`,
          call: { to, value: BigInt(value), data: "0x" as const },
        })),
        notes: [
          data.validator
            ? `Validator ${data.validator}`
            : data.signers
              ? `Owners ${data.signers.join(", ")}`
              : "Installed single signer",
        ],
      };
    },
    async simulate(action, ctx) {
      const staged = previews.get(action);
      previews.delete(action);
      if (!staged || ctx.chainId !== 31337 || !same(staged.action, action))
        throw Error("Missing or stale local Frames preview");
      const { config, signal } = staged;
      signal?.throwIfAborted();
      const { info, execution, digest, signers, intent, gasLimits } =
        await rehearse(config, staged.action.data, signal);
      signal?.throwIfAborted();
      if (BigInt(info.revision) !== ctx.blockNumber)
        throw Error("Local Frames session revision differs from the fork");
      ctx.report.warn(
        "Unsigned preview against the current local Frames session. Fork edits are ignored. The fork and session remain unchanged.",
      );
      ctx.report.note(
        words`Session ${info.sessionId}, revision ${info.revision}, wallet ${info.account}, nonce ${info.nonce}`,
      );
      ctx.report.note(
        words`Signers ${signers.join(", ")} · fee cap ${intent.maxFeeWei} wei`,
      );
      for (const call of intent.calls)
        ctx.report.note(words`Pay ${call.value} wei to ${call.to}`);
      ctx.report.note(
        words`Frame gas limits (execution/state) ${gasLimits.map((g) => `${g.execution}/${g.state}`).join(", ")}`,
      );
      ctx.report.note(words`Predicted outcome ${execution} · digest ${digest}`);
      if (execution === "reverted")
        throw new RevertError(
          "Predicted rollback. Inclusion would still charge the fee and consume the nonce.",
        );
      return {
        status: "success",
        transactionHash: ctx.transactionHash,
        logs: [],
      };
    },
    async send() {
      throw Error("Trusted local Frames host approval required");
    },
  },
);
export const actions = { userOperation, nativeFrames };
