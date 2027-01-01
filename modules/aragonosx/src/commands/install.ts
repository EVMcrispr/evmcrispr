import { address, defineCommand, ErrorException, phrase } from "@evmcrispr/sdk";
import { getAddress, isAddress } from "viem";
import type AragonOSx from "..";
import { getDeployment, type KnownRepo } from "../addresses";
import { abiAction } from "../utils/encode";
import {
  hashHelpers,
  PSP_ABI,
  resolveVersion,
  setupData,
  withRootGrant,
} from "../utils/psp";
import { resolveRepoAddress } from "../utils/repos";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Plugin setup preparation and permission diffs require concrete repository inputs.",
  },
  name: "install",
  description:
    "Install a plugin into the connected DAO via the Plugin Setup Processor.",
  args: [
    {
      name: "repo",
      type: "repo",
      description: "Plugin repo subdomain or address",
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
      name: "version",
      type: "string",
      description: "Version to install as <release>.<build> (default latest)",
    },
  ],
  outputs: [
    {
      name: "plugin",
      type: "address",
      description: "The address the plugin gets",
    },
  ],
  async run(
    module: AragonOSx,
    { repo: repoArg, params = [] },
    { opts, interpreters, report, output },
  ) {
    const repo = String(repoArg);

    const batchName = interpreters.batchContext?.name;
    if (batchName !== "propose" && batchName !== "act") {
      throw new ErrorException(
        'install must be used within a "propose" or "act" command: only the DAO itself can apply an installation',
      );
    }

    const dao = module.requireCurrentDAO("install");
    const deployment = await getDeployment(module);
    const psp = deployment.pluginSetupProcessor;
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

    const pluginSetupRef = {
      versionTag: version.tag,
      pluginSetupRepo: repoAddress,
    };

    const {
      result: [pluginAddress, preparedSetupData],
    } = await client.simulateContract({
      address: psp,
      abi: PSP_ABI,
      functionName: "prepareInstallation",
      args: [dao.address, { pluginSetupRef, data }],
      account: dao.address,
    });

    output("plugin", address(pluginAddress));

    // Register the predicted plugin so later commands in the same script can
    // reference it by subdomain (and instance index).
    const repoSubdomain = isAddress(repo)
      ? Object.entries(deployment.repos ?? {}).find(
          ([, address]) => address.toLowerCase() === repo.toLowerCase(),
        )?.[0]
      : repo;
    dao.plugins.push({
      address: getAddress(pluginAddress),
      repoSubdomain: repoSubdomain as KnownRepo | undefined,
      repoAddress,
      versionTag: version.tag,
      helpers: [...preparedSetupData.helpers],
    });

    return report
      .task(
        phrase("Install the plugin $plugin at $address", {
          plugin: repo,
          address: pluginAddress,
        }),
      )
      .send(
        "install the plugin",
        [
          abiAction(psp, PSP_ABI, "prepareInstallation", [
            dao.address,
            { pluginSetupRef, data },
          ]),
          ...withRootGrant(dao.address, psp, [
            abiAction(psp, PSP_ABI, "applyInstallation", [
              dao.address,
              {
                pluginSetupRef,
                plugin: pluginAddress,
                permissions: preparedSetupData.permissions,
                helpersHash: hashHelpers(preparedSetupData.helpers),
              },
            ]),
          ]),
        ],
        { noun: "installation" },
      );
  },
});
