import {
  address,
  chainLabel,
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { zeroAddress } from "viem";
import type AragonOS from "..";
import { MINIME_TOKEN_FACTORIES } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "new-token",
  primaryCall: 0,
  description:
    "Create a new MiniMe token with configurable name, symbol, and decimals.",
  args: [
    { name: "name", type: "string", runtime: true, description: "Token name" },
    {
      name: "symbol",
      type: "string",
      runtime: true,
      description: "Token symbol",
    },
    {
      name: "controller",
      type: "address",
      runtime: true,
      description: "Token controller address",
    },
    {
      name: "decimals",
      type: "number",
      runtime: true,
      description: "Decimal places",
      optional: true,
    },
    {
      name: "transferable",
      type: "bool",
      runtime: true,
      description: "Whether the token is transferable",
      optional: true,
    },
  ],
  outputs: [
    {
      name: "token",
      type: "address",
      description: "The address the token gets",
    },
  ],
  outputWasFirst: true,
  async run(
    module: AragonOS,
    {
      name: nameArg,
      symbol: symbolArg,
      controller: controllerArg,
      decimals = 18,
      transferable = true,
    },
    { report, output },
  ) {
    const name = unwrap(nameArg);
    const symbol = unwrap(symbolArg);
    const controller = unwrap(controllerArg);

    const chainId = await module.getChainId();

    if (!MINIME_TOKEN_FACTORIES.has(chainId)) {
      throw new ErrorException(
        `no MiniMeTokenFactory was found on ${chainLabel(chainId)}`,
      );
    }

    const factoryAddr = MINIME_TOKEN_FACTORIES.get(chainId)!;
    // Validate the creation arguments before publishing an address or
    // consuming a nonce. A refusal capture can continue with another token.
    const create = encodeAction(
      factoryAddr,
      "createCloneToken(address,uint,string,uint8,string,bool) returns (address)",
      [zeroAddress, 0, name, decimals, symbol, transferable],
    );
    const newTokenAddress = await module.reserveNextAddress(factoryAddr);

    output("token", address(newTokenAddress));

    return report
      .task(
        phrase("Create the token $token at $address", {
          token: symbol,
          address: newTokenAddress,
        }),
      )
      .send("create the token", create, { noun: "creation" })
      .send(
        "set its controller",
        encodeAction(newTokenAddress, "changeController(address)", [
          controller,
        ]),
        { noun: "handover" },
      );
  },
});
