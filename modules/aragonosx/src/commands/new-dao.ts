import { address, defineCommand, phrase } from "@evmcrispr/sdk";
import { getAddress, isAddress, zeroAddress } from "viem";
import type AragonOSx from "..";
import { DAO_FACTORY_ABI } from "../abis";
import { getDeployment, type KnownRepo } from "../addresses";

import { abiAction } from "../utils/encode";
import { toMetadataBytes } from "../utils/metadata";
import { resolveVersion, setupData } from "../utils/psp";
import { resolveRepoAddress } from "../utils/repos";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Plugin setup and predicted DAO bindings require concrete initialization inputs.",
  },
  name: "new-dao",
  description: "Create a new Aragon OSx DAO with an initial governance plugin.",
  args: [
    {
      name: "plugin",
      type: "repo",
      description: "Governance plugin repo (e.g. admin, token-voting)",
    },
    {
      name: "params",
      type: "any",
      rest: true,
      description: "Plugin setup parameters",
    },
  ],
  opts: [
    {
      name: "subdomain",
      type: "string",
      description: "ENS subdomain to register (e.g. `mydao` for mydao.dao.eth)",
    },
    {
      name: "dao-uri",
      type: "string",
      description: "DAO URI (EIP-4824)",
    },
    {
      name: "metadata",
      type: "string",
      description: "DAO metadata (conventionally an IPFS URI)",
    },
    {
      name: "version",
      type: "string",
      description: "Plugin version as <release>.<build> (default latest)",
    },
  ],
  outputs: [
    { name: "dao", type: "address", description: "The address the DAO gets" },
  ],
  async run(
    module: AragonOSx,
    { plugin: repoArg, params = [] },
    { opts, report, output },
  ) {
    const repo = String(repoArg);

    const deployment = await getDeployment(module);
    const client = await module.getClient();

    const repoAddress = await resolveRepoAddress(module, repo);
    const version = await resolveVersion(
      module,
      repoAddress,
      opts.version?.value,
    );
    const data = await setupData(
      module,
      version.buildMetadata,
      (setup) => setup?.prepareInstallation?.inputs,
      params as any[],
    );

    const daoSettings = {
      trustedForwarder: zeroAddress,
      daoURI: opts["dao-uri"]?.value ?? "",
      subdomain: opts.subdomain?.value ?? "",
      metadata: toMetadataBytes(opts.metadata?.value),
    };
    const pluginSettings = [
      {
        pluginSetupRef: {
          versionTag: version.tag,
          pluginSetupRepo: repoAddress,
        },
        data,
      },
    ];

    const {
      result: [daoAddress, installedPlugins],
    } = await client.simulateContract({
      address: deployment.daoFactory,
      abi: DAO_FACTORY_ABI,
      functionName: "createDao",
      args: [daoSettings, pluginSettings],
      account: await module.getSender(),
    });

    output("dao", address(daoAddress));

    // Pre-cache the predicted DAO so a later `connect $variable` in the same
    // script works without waiting for indexing.
    const repoSubdomain = isAddress(repo)
      ? (Object.entries(deployment.repos ?? {}).find(
          ([, address]) => address.toLowerCase() === repo.toLowerCase(),
        )?.[0] as KnownRepo | undefined)
      : (repo as KnownRepo);
    module.setCachedDao(await module.getChainId(), daoAddress, {
      address: getAddress(daoAddress),
      subdomain: opts.subdomain?.value,
      plugins: installedPlugins.map((installed) => ({
        address: getAddress(installed.plugin),
        repoSubdomain,
        repoAddress,
        versionTag: version.tag,
        helpers: [...installed.preparedSetupData.helpers],
      })),
    });

    return report
      .task(phrase("Create the DAO $address", { address: daoAddress }))
      .send(
        "create the DAO",
        abiAction(deployment.daoFactory, DAO_FACTORY_ABI, "createDao", [
          daoSettings,
          pluginSettings,
        ]),
        { noun: "creation" },
      );
  },
});
