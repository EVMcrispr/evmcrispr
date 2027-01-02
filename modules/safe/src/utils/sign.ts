import type {
  CommandReport,
  NodesInterpreters,
  Report,
  Task,
  WalletAction,
} from "@evmcrispr/sdk";
import { chainName, ErrorException, type Phrase, phrase } from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import {
  type Hex,
  hashTypedData,
  isAddressEqual,
  recoverAddress,
  type TypedDataDefinition,
} from "viem";
import type Safe from "..";
import { normalizeSafeSignature, stringifySafeTransaction } from "./offline";
import {
  kindLabel,
  type SafeSignable,
  signableHashes,
  signableTypedData,
} from "./signables";

/** What a Safe message says, whole, and its hashes. It is shown even when a
 *  task asks for its signature: that has one line and shortens a text. A
 *  transaction shows nothing: its progress is in its task, and a
 *  gated command refuses a blocking finding with an error. */
export function logSafeSignable(report: Report, signable: SafeSignable): void {
  if (signable.kind === "transaction") return;
  const hashes = signableHashes(signable);
  const content =
    signable.content === undefined
      ? "Content:          signing bytes of another Safe's transaction or message"
      : typeof signable.content === "string"
        ? `Text:             ${JSON.stringify(signable.content)}`
        : "Content:          EIP-712 typed data";
  report.exact(
    phrase("Safe message (safe $safe, chain $chain)", {
      safe: signable.safe,
      chain: chainName(signable.chainId),
    }),
    [
      content,
      `Domain hash:      ${hashes.domainHash}`,
      `Message hash:     ${hashes.messageHash}`,
      `SafeMessage hash: ${hashes.finalHash}`,
    ].join("\n"),
  );
}

/** "Safe transaction 0x…": the title of an item's box. */
export const signableTitle = (signable: SafeSignable): string =>
  `${kindLabel(signable)} ${signableHashes(signable).finalHash}`;

/** The task that signs `signable` and goes on with the signature. */
export const signatureTask = (
  report: CommandReport,
  signable: SafeSignable,
): Task =>
  report.task(phrase("Sign $signable", { signable: signableTitle(signable) }));

/** Asks the wallet in `task`, and returns its answer. */
async function ask(
  { actionCallback, dispatch }: NodesInterpreters,
  action: WalletAction,
  { commandName, task }: Pick<SignatureRequest, "commandName" | "task">,
  say?: (status: Phrase) => Phrase,
): Promise<unknown> {
  if (!actionCallback || !dispatch)
    throw new ErrorException(
      `${commandName} requires an execution context with wallet access`,
    );
  return task.ask("sign", action, { uncounted: true, say });
}

export interface SignatureRequest {
  commandName: string;
  executionPlan?: SmartBatchPlan;
  /** What the request shows in. */
  task: Task;
  /** The owner Safe the wallet signs for, when it is not itself an owner of
   *  the Safe in the task's title. */
  through?: Address;
}

export function typedRequest(
  sender: Address,
  payload: string,
  executionPlan?: SmartBatchPlan,
): WalletAction {
  return {
    type: "wallet",
    method: "eth_signTypedData_v4",
    params: [sender, payload],
    ...(executionPlan ? { executionPlan } : {}),
  };
}

export function safeRequest(
  sender: Address,
  signable: SafeSignable,
  executionPlan?: SmartBatchPlan,
) {
  return typedRequest(
    sender,
    stringifySafeTransaction(signableTypedData(signable)),
    executionPlan,
  );
}

/** Ask the connected wallet for its EIP-712 signature over a Safe transaction
 *  or Safe message. Its task shows the hashes a hardware wallet shows. */
export async function requestSafeSignature(
  module: Safe,
  interpreters: NodesInterpreters,
  signable: SafeSignable,
  { commandName, executionPlan, task, through }: SignatureRequest,
): Promise<{ owner: Address; signature: Hex }> {
  const { domainHash, messageHash } = signableHashes(signable);
  const say = (status: Phrase) =>
    phrase(
      "$asOwner$status\n\nDomain hash `$domainHash`\n\nMessage hash `$messageHash`",
      {
        asOwner: through
          ? phrase("As an owner of Safe $through. ", { through })
          : "",
        status,
        domainHash,
        messageHash,
      },
    );
  const sender = await module.getConnectedAccount(true);
  const signature = normalizeSafeSignature(
    await ask(
      interpreters,
      safeRequest(sender, signable, executionPlan),
      { commandName, task },
      say,
    ),
  );
  const owner = await recoverAddress({
    hash: signableHashes(signable).finalHash,
    signature,
  });
  if (!isAddressEqual(owner, sender))
    throw new ErrorException(
      "wallet signature does not match the connected account",
    );
  return { owner, signature };
}

/** Ask the connected wallet for its EIP-712 signature over other typed data
 *  (a Safe Transaction Service delegate registration). */
export async function requestTypedDataSignature(
  module: Safe,
  interpreters: NodesInterpreters,
  typedData: {
    types: Record<string, { name: string; type: string }[]>;
    primaryType: string;
    domain: Record<string, unknown>;
    message: Record<string, unknown>;
  },
  request: Pick<SignatureRequest, "commandName" | "task">,
): Promise<{ signer: Address; signature: Hex }> {
  const signer = await module.getConnectedAccount(true);
  const signature = normalizeSafeSignature(
    await ask(
      interpreters,
      typedRequest(signer, JSON.stringify(typedData)),
      request,
    ),
  );
  const recovered = await recoverAddress({
    hash: hashTypedData(typedData as unknown as TypedDataDefinition),
    signature,
  });
  if (!isAddressEqual(recovered, signer))
    throw new ErrorException(
      "wallet signature does not match the connected account",
    );
  return { signer, signature };
}
