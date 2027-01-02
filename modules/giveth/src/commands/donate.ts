import type { TransactionAction } from "@evmcrispr/sdk";
import {
  chainLabel,
  defineCommand,
  described,
  ErrorException,
  encodeAction,
  Num,
  phrase,
  tokenAmount,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  parseAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { erc20Abi, formatUnits, maxUint256, zeroAddress } from "viem";
import type Giveth from "..";
import { DONATION_HANDLER, GIVETH_TIP_SLUG } from "../addresses";
import { tipAmount } from "../utils/amounts";
import { givethLogin } from "../utils/auth";
import type { DonationRecord } from "../utils/graphql";
import {
  fetchProject,
  getRecipientAddress,
  recordDonation,
} from "../utils/graphql";
import { projectSlugs } from "../utils/projectSlugs";
import { saveOnGiveth } from "../utils/record";
import { type DonationResult, sendNow } from "../utils/tx";

function parseAmounts(value: unknown, count: number): bigint[] {
  if (Array.isArray(value)) {
    if (value.length !== count) {
      throw new ErrorException(
        `<amounts> length (${value.length}) does not match <projects> length (${count})`,
      );
    }
    return value.map((amount) => parseAmount(amount));
  }
  const amount = parseAmount(value);
  return Array.from({ length: count }, () => amount);
}

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "donate",
  description:
    "Donate to Giveth projects and record the donation in Giveth's database (project totals, GIVbacks). A single project gets a direct wallet transfer; several projects ([amounts] to [slugs]) donate through the DonationHandler contract in one transaction. Signs you in to Giveth (SIWE) and sends the transactions immediately to report their hashes, so it cannot be batched. The zero address (@token(ETH), @token(XDAI)...) donates the chain's native token.",
  batchable: false,
  args: [
    {
      name: "amount",
      type: ["array", "number"],
      description:
        "Donation amount in token base units, or one amount per project (a single amount with several projects donates that amount to each)",
    },
    {
      name: "token",
      type: "address",
      description:
        "Token to donate (use @token(SYM); the native token resolves to the zero address)",
    },
    { name: "to", type: "keyword" },
    {
      name: "projects",
      type: ["array", "giveth-project"],
      description: "Giveth project URL slug, or several slugs",
    },
  ],
  opts: [
    {
      name: "tip",
      type: "number",
      fractional: true,
      description:
        "Extra donation to Giveth itself as a percentage of the total amount (0-100), added on top",
    },
    {
      name: "anonymous",
      type: "bool",
      description: "Hide your identity on the recorded donation",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
    {
      name: "no-approve",
      type: "bool",
      description: "Skip the automatic allowance check and approve action",
      deprecated: "Write `--allowance keep` instead.",
    },
  ],
  completions: allowanceCompletions(),
  async run(
    module: Giveth,
    { amount, token: { value: token }, projects },
    { opts, interpreters, report },
  ) {
    const viaContract = Array.isArray(projects);
    const slugs = projectSlugs(viaContract ? projects : [projects]);
    if (!viaContract && Array.isArray(amount)) {
      throw new ErrorException(
        "<amount> must be a single number when donating to a single project",
      );
    }
    const amounts = parseAmounts(amount, slugs.length);
    const total = amounts.reduce((a, b) => a + b, 0n);
    const tip = opts.tip === undefined ? 0n : tipAmount(total, Num(opts.tip));
    if (total + tip > maxUint256)
      throw new ErrorException(
        "The donation total including the tip must fit in a uint256",
      );
    const anonymous = opts.anonymous === true;

    const chainId = await module.getChainId();
    const handler = DONATION_HANDLER[chainId];
    if (viaContract && !handler) {
      throw new ErrorException(
        `the Giveth donation handler is not deployed on ${chainLabel(chainId)}`,
      );
    }

    const { actionCallback } = interpreters;
    if (!actionCallback) {
      throw new ErrorException(
        "donate requires an execution context with wallet access",
      );
    }

    const boosted = await Promise.all(
      slugs.map((slug) => fetchProject(module, slug)),
    );
    if (new Set(boosted.map((p) => p.id)).size !== boosted.length)
      throw new ErrorException(
        "<projects> resolve to the same Giveth project more than once",
      );
    const recipients = boosted.map((p) => getRecipientAddress(p, chainId));
    const tipProject =
      tip > 0n ? await fetchProject(module, GIVETH_TIP_SLUG) : undefined;
    const tipRecipient = tipProject
      ? getRecipientAddress(tipProject, chainId)
      : undefined;

    const native = token === zeroAddress;
    let tokenSymbol: string;
    let tokenDecimals: number;
    if (native) {
      const chain = await module.getChain();
      tokenSymbol = chain?.nativeCurrency?.symbol ?? "ETH";
      tokenDecimals = chain?.nativeCurrency?.decimals ?? 18;
    } else {
      const client = await module.getClient();
      [tokenSymbol, tokenDecimals] = await Promise.all([
        client.readContract({
          address: token as Address,
          abi: erc20Abi,
          functionName: "symbol",
        }),
        client.readContract({
          address: token as Address,
          abi: erc20Abi,
          functionName: "decimals",
        }),
      ]);
    }
    const human = (wei: bigint) => Number(formatUnits(wei, tokenDecimals));

    // Inside a simulation the transactions only exist on the fork — skip the
    // sign-in and never report them to Giveth's database.
    const simulation = interpreters.simulation === true;

    // Sign in before moving funds so a failed login aborts the donation.
    const jwt = simulation ? undefined : await givethLogin(module, report);

    const task = report.task(
      slugs.length === 1
        ? phrase("Donate $amount to $project", {
            amount: tokenAmount(token, total),
            project: slugs[0],
          })
        : phrase("Donate $amount to $count projects", {
            amount: tokenAmount(token, total),
            count: slugs.length,
          }),
    );
    const asDonation = (action: TransactionAction) =>
      described(action, "donate", {
        noun: "donation",
        leaves: "The donation was sent",
      });

    let result: DonationResult;
    if (!viaContract) {
      const recipient = recipients[0]!;
      const sendTo = (dest: Address, value: bigint): TransactionAction =>
        native
          ? { to: dest, value }
          : encodeAction(token, "transfer(address,uint256)", [
              dest,
              Num.fromBigInt(value),
            ]);
      result = await sendNow(
        task,
        [asDonation(sendTo(recipient, total))],
        chainId,
        tipRecipient
          ? described(sendTo(tipRecipient, tip), "tip Giveth", { noun: "tip" })
          : undefined,
      );
    } else {
      const allRecipients = [...recipients];
      const allAmounts = [...amounts];
      if (tipRecipient) {
        allRecipients.push(tipRecipient);
        allAmounts.push(tip);
      }
      const grandTotal = total + tip;
      const datas = allRecipients.map(() => "0x");

      const approvals = (await approvalsFor(
        module,
        {
          token,
          owner: await module.getConnectedAccount(true),
          spender: handler,
          amount: grandTotal,
        },
        opts,
      )) as TransactionAction[];

      const action = native
        ? allRecipients.length === 1
          ? encodeAction(
              handler,
              "donateETH(address,uint256,bytes)",
              [allRecipients[0]!, Num.fromBigInt(allAmounts[0]!), "0x"],
              { value: grandTotal },
            )
          : encodeAction(
              handler,
              "donateManyETH(uint256,address[],uint256[],bytes[])",
              [
                Num.fromBigInt(grandTotal),
                allRecipients,
                allAmounts.map(Num.fromBigInt),
                datas,
              ],
              { value: grandTotal },
            )
        : allRecipients.length === 1
          ? encodeAction(
              handler,
              "donateERC20(address,address,uint256,bytes)",
              [token, allRecipients[0]!, Num.fromBigInt(allAmounts[0]!), "0x"],
            )
          : encodeAction(
              handler,
              "donateManyERC20(address,uint256,address[],uint256[],bytes[])",
              [
                token,
                Num.fromBigInt(grandTotal),
                allRecipients,
                allAmounts.map(Num.fromBigInt),
                datas,
              ],
            );
      result = await sendNow(task, [...approvals, asDonation(action)], chainId);
      if (tipRecipient) result.tipTxHash = result.txHash;
    }
    const { txHash, tipTxHash, tipFailure } = result;
    if (tipFailure && (!jwt || module.context.signal?.aborted))
      throw tipFailure.error;
    if (!tipFailure) task.done("Donated");

    if (jwt === undefined) {
      report.note("simulation: donation not recorded in Giveth's database");
      return;
    }

    const records: DonationRecord[] = boosted.map((project, i) => ({
      txHash,
      chainId,
      amount: human(amounts[i]!),
      tokenSymbol,
      tokenAddress: token as Address,
      projectId: project.id,
      anonymous,
      useDonationBox: tipTxHash ? true : undefined,
    }));
    if (tipProject && tipTxHash) {
      records.push({
        txHash: tipTxHash,
        chainId,
        amount: human(tip),
        tokenSymbol,
        tokenAddress: token as Address,
        projectId: tipProject.id,
        anonymous,
        useDonationBox: true,
        relevantDonationTxHash: tipTxHash !== txHash ? txHash : undefined,
      });
    }

    const failures = await saveOnGiveth(
      report,
      { title: "Save the donation on Giveth", kept: "The donation was sent" },
      records.map((record, i) => ({
        label:
          i < boosted.length
            ? phrase("Donation to $project", { project: slugs[i] })
            : "Tip to Giveth",
        save: () => recordDonation(module, jwt, record),
      })),
    );
    if (tipFailure) throw tipFailure.error;
    if (failures.length > 0) {
      throw new ErrorException(
        `the donation was sent on-chain (${txHash}) but recording ${failures.length} donation(s) in Giveth's database failed: ${failures[0]}`,
      );
    }
  },
});
