import type { Action } from "@evmcrispr/sdk";
import {
  address,
  chainLabel,
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
} from "@evmcrispr/sdk";
import type { Address } from "viem";

import { encodePacked, keccak256, parseAbi } from "viem";
import type AragonOS from "..";
import { _aragonEns } from "../helpers/aragonEns";
import { ARAGON_REGISTRARS, DAO_FACTORIES } from "../utils";

const registerAragonId = async (
  module: AragonOS,
  name: string,
  owner: string,
): Promise<Action> => {
  const chainId = await module.getChainId();

  if (!ARAGON_REGISTRARS.has(chainId)) {
    throw new ErrorException(
      `no Aragon registrar was found on ${chainLabel(chainId)}`,
    );
  }

  return encodeAction(
    ARAGON_REGISTRARS.get(chainId)!,
    "register(bytes32 _subnode, address _owner)",
    [keccak256(encodePacked(["string"], [name])), owner],
  );
};

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "DAO name registration and deterministic configuration are prepared at build time.",
  },
  name: "new-dao",
  description: "Create a new Aragon DAO and register it with an ENS name.",
  args: [
    { name: "daoName", type: "string", description: "ENS name for the DAO" },
  ],
  outputs: [
    { name: "dao", type: "address", description: "The address the DAO gets" },
  ],
  outputWasFirst: true,
  async run(
    module: AragonOS,
    { daoName: { value: daoName } },
    { report, output },
  ) {
    const provider = await module.getClient();

    const bareTemplateRepoAddr: Address = (await _aragonEns(
      `bare-template.aragonpm.eth`,
      provider,
      module.getConfigBinding("ensResolver"),
    ))!;

    const client = await module.getClient();

    const bareTemplateAddr = (
      await client.readContract({
        abi: parseAbi([
          "function getLatest() public view returns (uint16[3] semanticVersion, address contractAddress, bytes contentURI)",
        ]),
        address: bareTemplateRepoAddr,
        functionName: "getLatest",
      })
    )[1];

    const daoFactory = DAO_FACTORIES.get(await module.getChainId());
    if (!daoFactory) {
      throw new ErrorException("network not supported");
    }
    const newDaoAddress = await module.reserveNextAddress(daoFactory);

    output("dao", address(newDaoAddress));

    const registerName = await registerAragonId(module, daoName, newDaoAddress);

    return report
      .task(
        phrase("Create the DAO $name at $address", {
          name: daoName,
          address: newDaoAddress,
        }),
      )
      .send(
        "create the DAO",
        encodeAction(bareTemplateAddr!, "newInstance()", []),
        { noun: "creation" },
      )
      .send("register its name", registerName, { noun: "registration" });
  },
});
