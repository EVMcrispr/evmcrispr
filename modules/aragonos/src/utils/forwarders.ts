import type { Action, Module, TransactionAction } from "@evmcrispr/sdk";
import {
  ErrorInvalid,
  encodeAction,
  NodeType,
  rethrowUnanswered,
} from "@evmcrispr/sdk";
import {
  buildApprovalActions,
  constraint,
  constrainWord,
  encodeAssertParam,
  getSmartCompileContext,
  type Live,
  type SmartAmount,
  smartReadOutput,
  snapshotSmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address, PublicClient } from "viem";
import { parseAbi, toHex, zeroAddress } from "viem";
import { encodeSmartCallScript } from "./evmscripts";

export const FORWARDER_TYPES = {
  NOT_IMPLEMENTED: 0,
  NO_CONTEXT: 1,
  WITH_CONTEXT: 2,
};

export const isForwarder = async (
  address: Address,
  client: PublicClient,
): Promise<boolean> => {
  try {
    return await client.readContract({
      address,
      abi: parseAbi(forwarderABI),
      functionName: "isForwarder",
    });
  } catch (err) {
    rethrowUnanswered(err);
    return false;
  }
};

export const getForwarderFee = async (
  address: Address,
  client: PublicClient,
): Promise<readonly [Address, bigint] | undefined> => {
  // If it fails we assume app is not a payable forwarder
  try {
    return await client.readContract({
      address,
      abi: parseAbi(forwarderABI),
      functionName: "forwardFee",
    });
  } catch (err) {
    rethrowUnanswered(err);
    return;
  }
};

export const getForwarderType = async (
  address: Address,
  client: PublicClient,
): Promise<number> => {
  // If it fails then we assume app implements an aragonos older version forwarder
  try {
    return await client.readContract({
      address,
      abi: parseAbi(forwarderABI),
      functionName: "forwarderType",
    });
  } catch (err) {
    rethrowUnanswered(err);
    return FORWARDER_TYPES.NO_CONTEXT;
  }
};

export const forwarderABI = [
  "function forward(bytes evmCallScript) public",
  "function isForwarder() external pure returns (bool)",
  "function canForward(address sender, bytes evmCallScript) public view returns (bool)",
  "function forwardFee() external view returns (address, uint256)",
  "function forwarderType() external pure returns (uint8)",
] as const;

export const batchForwarderActions = async (
  module: Module,
  forwarderActions: TransactionAction[],
  forwarders: Address[],
  context?: string,
  checkForwarder = true,
): Promise<Action[]> => {
  let script: string | Live;
  let value: SmartAmount = 0n;
  const actions: Action[] = [];

  const client = await module.getClient();

  const smart = getSmartCompileContext(module);
  for (const [index, forwarderAddress] of forwarders.entries()) {
    script = encodeSmartCallScript(module, forwarderActions);

    if (checkForwarder && !(await isForwarder(forwarderAddress, client))) {
      throw new ErrorInvalid(`app ${forwarderAddress} is not a forwarder`);
    }

    const fee = await getForwarderFee(forwarderAddress, client);

    if (fee && (smart || fee[1] !== 0n)) {
      const [feeTokenAddress, quotedFee] = fee;
      // We wrap from the inside out. Only the last call is made by the
      // sender. CallsScript cannot pass ETH or spend the sender's allowance.
      if (index !== forwarders.length - 1)
        throw new ErrorInvalid(
          `cannot pay a fee to inner forwarder ${forwarderAddress}`,
        );
      if (smart) {
        const token = smartReadOutput(
          module,
          forwarderAddress,
          "forwardFee() returns (address,uint256)",
          [],
          0,
        );
        await smart.interpreters.batchContext!.smartState!.append(
          module,
          {
            type: NodeType.CommandExpression,
            name: "forwarder fee token",
            args: [],
            opts: [],
          },
          {
            actions: [
              {
                to: smart.core,
                data: encodeAssertParam(
                  constrainWord(
                    smart,
                    token.param,
                    constraint("Eq", BigInt(feeTokenAddress)),
                  ),
                  "forwarder fee token changed",
                ),
              },
            ],
          },
        );
      }
      const feeAmount = smart
        ? await snapshotSmartAmount(
            module,
            smartReadOutput(
              module,
              forwarderAddress,
              "forwardFee() returns (address,uint256)",
              [],
              1,
            ),
          )
        : quotedFee;

      // Check if fees are in ETH
      if (feeTokenAddress === zeroAddress) {
        value = feeAmount;
      } else {
        actions.push(
          ...(await buildApprovalActions(
            module,
            feeTokenAddress,
            await module.getSender(),
            forwarderAddress,
            feeAmount,
          )),
        );
      }
    }

    if (
      (await getForwarderType(forwarderAddress, client)) ===
      FORWARDER_TYPES.WITH_CONTEXT
    ) {
      if (!context) {
        throw new ErrorInvalid(`context option missing`);
      }
      forwarderActions = [
        encodeAction(forwarderAddress, "forward(bytes,bytes)", [
          script,
          toHex(context),
        ]),
      ];
    } else {
      forwarderActions = [
        encodeAction(forwarderAddress, "forward(bytes)", [script]),
      ];
    }
  }
  if (value) {
    const action = forwarderActions[forwarderActions.length - 1];
    if (action.plannedCall) action.plannedCall.value = value;
    else if (typeof value === "bigint") action.value = value;
  }
  return [...actions, ...forwarderActions];
};
