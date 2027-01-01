import type { WalletAction } from "@evmcrispr/sdk";
import {
  bytes as asBytes,
  assertTypedDataIntegers,
  defineCommand,
  ErrorException,
  NodeType,
  outsideText,
  type Phrase,
  phrase,
} from "@evmcrispr/sdk";

import {
  getTypesForEIP712Domain,
  hashDomain,
  hashStruct,
  stringToHex,
} from "viem";
import type Std from "..";

const { VariableIdentifier } = NodeType;

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "sign",
  description: "Sign a message or typed data with the connected wallet.",
  batchable: false,
  args: [
    { name: "variable", type: "variable", description: "Variable name" },
    {
      name: "message",
      type: "string",
      description: "Plain-text message to sign",
      optional: true,
    },
  ],
  opts: [
    {
      name: "typed",
      type: "string",
      description: "EIP-712 typed data JSON string",
    },
  ],
  async run(
    module: Std,
    { message: messageArg },
    { opts, node, interpreters, report },
  ) {
    const typedDataJSON = opts.typed?.value;
    const [varNode] = node.args;

    if (varNode.type !== VariableIdentifier) {
      throw new ErrorException(
        "expected a variable identifier as first argument",
      );
    }

    // If --typed is provided, only 1 arg needed; otherwise 2
    if (typedDataJSON !== undefined && node.args.length !== 1) {
      throw new ErrorException(
        "sign --typed expects exactly 1 argument (the variable name)",
      );
    }
    if (typedDataJSON === undefined && node.args.length !== 2) {
      throw new ErrorException(
        "sign expects exactly 2 arguments (variable and message)",
      );
    }

    const { actionCallback, dispatch } = interpreters;
    if (!actionCallback || !dispatch) {
      throw new ErrorException(
        "sign requires an execution context with wallet access",
      );
    }

    if (interpreters.simulation)
      throw new ErrorException(
        "sign cannot request wallet signatures during simulation",
      );
    const varName = varNode.value;
    let action: WalletAction;
    let title: Phrase | "Sign a message" = "Sign a message";
    let hashes: Phrase | undefined;

    if (typedDataJSON !== undefined) {
      // Both the hardware-wallet hashes and a host's review must see the
      // exact integers the script supplied, including inside arrays.
      const typed = JSON.parse(typedDataJSON);
      assertTypedDataIntegers(typedDataJSON);
      const types = {
        EIP712Domain: getTypesForEIP712Domain({ domain: typed.domain ?? {} }),
        ...typed.types,
      };
      const domainHash = hashDomain({
        domain: typed.domain ?? {},
        types,
      });
      const messageHash =
        typed.primaryType === "EIP712Domain"
          ? domainHash
          : hashStruct({
              data: typed.message,
              primaryType: typed.primaryType,
              types,
            });
      title = phrase("Sign $type", {
        type: outsideText(String(typed.primaryType), 64),
      });
      // What a hardware wallet shows, to compare.
      hashes = phrase(
        "Domain hash `$domainHash`\n\nMessage hash `$messageHash`",
        { domainHash, messageHash },
      );
      const account = await module.getConnectedAccount();
      action = {
        type: "wallet",
        method: "eth_signTypedData_v4",
        params: [account, typedDataJSON],
      };
    } else {
      const account = await module.getConnectedAccount();
      action = {
        type: "wallet",
        method: "personal_sign",
        params: [stringToHex(messageArg!.value), account],
      };
    }

    const task = report.task(title);
    const signature = (await task.ask("sign it", action, {
      say: (status) =>
        hashes ? phrase("$status\n\n$hashes", { status, hashes }) : status,
    })) as string;
    task.done("Signed");

    module.setVariable(varName, asBytes(signature));
  },
});
