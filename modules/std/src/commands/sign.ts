import type { WalletAction } from "@evmcrispr/sdk";
import {
  bytes as asBytes,
  assertTypedDataIntegers,
  defineCommand,
  ErrorException,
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
  outputs: [{ name: "signature", type: "bytes", description: "The signature" }],
  outputWasFirst: (rest, has) => rest > 0 || has("typed"),
  async run(
    module: Std,
    { message: messageArg },
    { opts, interpreters, report, output },
  ) {
    const typedDataJSON = opts.typed?.value;
    if ((typedDataJSON === undefined) === (messageArg === undefined))
      throw new ErrorException("sign takes a message, or --typed");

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

    output("signature", asBytes(signature));
  },
});
