import type {
  BlockExpressionNode,
  NodesInterpreters,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  collectBlock,
  ErrorException,
  isHexString,
  isString,
  Num,
  unseenBy,
} from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import {
  compileSmartBatch,
  hasRuntimeValue,
  lowerSmartBatch,
  verifySmartDeployment,
  withoutReservations,
  withoutSmartCompileContext,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { isAddressEqual } from "viem";
import type Safe from "..";
import { looksLikeTypedData } from "./hashes";
import { parseSafeJson, safeUint } from "./offline";
import { joinBatch } from "./pending";
import {
  parseSafeSignable,
  type SafeMessageContent,
  type SafeSignable,
} from "./signables";

export * from "./guards";
export * from "./hashes";
export * from "./multisend";
export * from "./reads";
export * from "./safeTx";
export * from "./txService";
export * from "./zodiac";

const smartPlans = new WeakMap<TransactionAction[], SmartBatchPlan>();
export const smartPlanFor = (actions?: TransactionAction[]) =>
  actions && smartPlans.get(actions);

/** 32 bytes of hex: a safeTxHash, or a safeMessageHash with `--message`. */
export const SAFE_TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/** What a Safe command's main argument names. The command name says where
 *  the result goes; this says what it acts on. */
export type SafeInput =
  | { kind: "block"; block: BlockExpressionNode }
  | { kind: "nonce"; nonce: bigint }
  | { kind: "txHash"; hash: `0x${string}` }
  | { kind: "messageHash"; hash: `0x${string}` }
  /** Safe transaction or Safe message JSON of this Safe. */
  | { kind: "signable"; signable: SafeSignable }
  /** Safe transaction or Safe message JSON of another Safe: this Safe signs
   *  it as a nested owner. */
  | { kind: "nested"; parent: SafeSignable }
  /** A new Safe message: EIP-191 text or EIP-712 typed data. */
  | { kind: "content"; content: SafeMessageContent };
export type SafeInputKind = SafeInput["kind"];

const INPUT_LABELS: Record<SafeInputKind, string> = {
  block: "a command block",
  nonce: "a nonce",
  txHash: "a safeTxHash",
  messageHash: "a safeMessageHash (with --message)",
  signable: "Safe transaction or Safe message JSON",
  nested: "another Safe's transaction or message JSON",
  content: "a message (text or EIP-712 typed data)",
};

export const classifySafeInput = (
  value: unknown,
  {
    chainId,
    safe,
    message,
  }: { chainId: number; safe: Address; message?: boolean },
): SafeInput => {
  if (value && typeof value === "object" && "type" in value) {
    if (message)
      throw new ErrorException("--message only applies to a 32-byte hash");
    return { kind: "block", block: value as BlockExpressionNode };
  }
  if (
    value instanceof Num ||
    typeof value === "bigint" ||
    typeof value === "number"
  ) {
    if (message)
      throw new ErrorException("--message only applies to a 32-byte hash");
    return { kind: "nonce", nonce: safeUint(value, "nonce") };
  }
  if (!isString(value))
    throw new ErrorException("Expected a Safe message, hash, nonce or block");
  const content = String(value);
  if (isHexString(value) && SAFE_TX_HASH.test(content))
    return {
      kind: message ? "messageHash" : "txHash",
      hash: content as `0x${string}`,
    };
  if (message)
    throw new ErrorException("--message only applies to a 32-byte hash");
  let parsed: unknown;
  if (content.trim().startsWith("{")) {
    try {
      parsed = parseSafeJson(content);
    } catch (e) {
      if (e instanceof ErrorException) throw e;
      throw new ErrorException(
        `argument looks like JSON but could not be parsed: ${(e as Error).message}`,
      );
    }
  }
  if (parsed === undefined) return { kind: "content", content };
  if (parsed && typeof parsed === "object" && "kind" in parsed) {
    const signable = parseSafeSignable(parsed, chainId);
    return isAddressEqual(signable.safe, safe)
      ? { kind: "signable", signable }
      : { kind: "nested", parent: signable };
  }
  if (looksLikeTypedData(parsed))
    return { kind: "content", content: parsed as SafeMessageContent };
  throw new ErrorException(
    "unrecognized JSON: expected Safe transaction or Safe message JSON, or EIP-712 typed data",
  );
};

/** Throw unless `input` is one of `accepted`, naming what the command takes. */
export function acceptSafeInput<K extends SafeInputKind>(
  input: SafeInput,
  accepted: readonly K[],
  commandName: string,
): asserts input is Extract<SafeInput, { kind: K }> {
  if ((accepted as readonly SafeInputKind[]).includes(input.kind)) return;
  const labels = accepted.map((k) => INPUT_LABELS[k]);
  throw new ErrorException(
    `${commandName} accepts ${labels.length > 1 ? `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}` : labels[0]}, not ${INPUT_LABELS[input.kind]}`,
  );
}

export const toBigInt = (value: unknown): bigint => {
  if (value instanceof Num) return value.toBigInt();
  if (typeof value === "bigint") return value;
  return BigInt(String(value));
};

/**
 * Interpret the trailing block of `safe:propose` / `safe:execute` with the
 * target Safe pushed as the module's current Safe context, and collect the
 * inner transaction actions.
 */
export const interpretSafeBlock = (
  ...args: Parameters<typeof buildSafeBlock>
): Promise<TransactionAction[]> =>
  args[5]?.sentWithEnclosing
    ? buildSafeBlock(...args)
    : withoutReservations(args[0], () => buildSafeBlock(...args));

const buildSafeBlock = async (
  module: Safe,
  safe: Address,
  block: BlockExpressionNode,
  commandName: string,
  interpreters: NodesInterpreters,
  options: {
    salt?: `0x${string}`;
    /** The block's calls are sent with whatever encloses the command (an
     *  execution inside a batch): what it collects is pending for the rest
     *  of that batch. A proposal is sent later, on its own. */
    sentWithEnclosing?: boolean;
  } = {},
): Promise<TransactionAction[]> => {
  let actions: TransactionAction[];
  let pushed = false;
  const smartBatch = !!interpreters.batchContext?.smartState;
  if (block.smart && smartBatch)
    throw new ErrorException(
      `a smart block cannot sit inside a smart batch: write ${commandName} ${safe} (...) with an ordinary block here, or take ${commandName} ${safe} !(...) out of the batch`,
    );
  try {
    if (block.smart) {
      const plan = await compileSmartBatch(module, block, interpreters, {
        name: commandName,
        account: safe,
        route: "delegatecall",
        salt: options.salt,
        blockInitializer: async () => {
          module.pushSafe(safe);
          pushed = true;
        },
      });
      if (plan.steps.length)
        await verifySmartDeployment(await module.getClient(), plan);
      const lowered = lowerSmartBatch(plan);
      smartPlans.set(lowered, plan);
      return lowered;
    }
    // Inside a smart batch the block is still an ordinary one: it is built
    // now into the fixed transaction the Safe executes, not compiled.
    actions = await withoutSmartCompileContext(module, () =>
      collectBlock(module, block, interpreters, {
        name: commandName,
        sender: safe,
        // Safe commands work unprefixed inside the block (like aragonos
        // connect); std commands (`exec`, `batch`, …) resolve via the usual
        // std fallback since no safe command shadows them.
        blockInitializer: async () => {
          module.pushSafe(safe);
          pushed = true;
        },
        onContext: (context) => {
          if (options.sentWithEnclosing)
            joinBatch(unseenBy(interpreters), context);
        },
      }),
    );
    // The Safe's transaction is hashed, reviewed and signed now: it cannot
    // hold a value the smart batch only resolves when it runs.
    // An assertion's compiler metadata can describe a read even though
    // the transaction sent to the Assertions core is already fully encoded.
    if (
      smartBatch &&
      actions.some(({ to, data, value, plannedCall }) =>
        hasRuntimeValue([to, data, value, plannedCall]),
      )
    )
      throw new ErrorException(
        `${commandName} builds the Safe's transaction when the script is built, so its block cannot use a value the enclosing smart batch resolves on-chain; a Safe block that needs one is a smart block of its own, ${commandName} ${safe} !(...), outside the batch`,
      );
  } finally {
    if (pushed) module.popSafe();
  }

  return actions;
};
