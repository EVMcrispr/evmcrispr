import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import {
  inspectErc8286,
  inspectProtocolMigration,
  pinAccountReads,
  readAccountCode,
} from "@evmcrispr/sdk/onchain/compiler";
import { getAddress, getContractAddress, keccak256 } from "viem";
import type Frames from "..";
import { referenceAccountHash } from "../addresses";
import {
  frameAccount8286Abi,
  frameAccount8286HelperRuntime,
} from "../contracts/artifacts";
import { checkedDirect, deployed, referenceScheme } from "../reference-checks";

export default defineHelper<Frames>({
  name: "inspect",
  description:
    "Read ERC-8286 frame modes, route, installed validators and reference signers as JSON.",
  returnType: "string",
  batchable: false,
  args: [
    { name: "address", type: "address", description: "Account address" },
    {
      name: "validator",
      type: "address",
      optional: true,
      description:
        "Check this validator even if the account cannot enumerate validators",
    },
  ],
  async run(module, { address, validator }) {
    const snapshot = await pinAccountReads(
      await module.getClient(),
      await module.getChainId(),
      module.context.signal,
    );
    const code = await readAccountCode(snapshot, address);
    const report = await inspectErc8286(snapshot, address, validator, { code });
    const migration = await inspectProtocolMigration(snapshot, address, code);
    const reference = report.accountCodeHash === referenceAccountHash(address);
    let executorCount: string | null = null;
    if (reference) {
      // The pinned runtime embeds this exact helper. Reuse the account hash
      // already read for ERC-8286, never the observed delegation target hash.
      const helper = getContractAddress({ from: address, nonce: 1n });
      if (
        !(await deployed(
          snapshot.client,
          helper,
          keccak256(frameAccount8286HelperRuntime),
        ))
      )
        throw new ErrorException("Missing reference account helper code");
      try {
        executorCount = (
          await snapshot.client.readContract({
            address,
            abi: frameAccount8286Abi,
            functionName: "executorCount",
          })
        ).toString();
      } catch {
        snapshot.signal?.throwIfAborted();
      }
    }
    const validators = await Promise.all(
      report.validators.map(async (pin) => {
        const scheme = referenceScheme(pin.address);
        if (!reference || !pin.installed || !scheme) return pin;
        if (!(await checkedDirect(snapshot.client, pin.address, "validator")))
          return pin;
        const config = await snapshot.client.readContract({
          address,
          abi: frameAccount8286Abi,
          functionName: "validatorConfig",
          args: [pin.address],
        });
        if (
          /^0x0+$/i.test(config) ||
          !(
            scheme === "leanSPHINCS"
              ? /^0x[\da-f]{72}$/i
              : /^0x0{24}[\da-f]{40}$/i
          ).test(config)
        )
          throw new ErrorException("Invalid reference signer configuration");
        const signer =
          scheme === "leanSPHINCS"
            ? config
            : getAddress(`0x${config.slice(-40)}`);
        return { ...pin, scheme, signer };
      }),
    );
    snapshot.signal?.throwIfAborted();
    const inventory = validators.map((pin) => ({
      address: pin.address,
      installed: pin.installed,
      scheme: "scheme" in pin ? pin.scheme : null,
      signer: "signer" in pin ? pin.signer : null,
    }));
    const installed = inventory.filter((pin) => pin.installed);
    const uncertain =
      !reference ||
      !report.enumerationComplete ||
      !installed.length ||
      validators.some(
        (pin) =>
          pin.installed !== pin.enumerated ||
          (pin.installed && !("scheme" in pin)),
      );
    const classical = installed.some((pin) => pin.scheme === "secp256k1")
      ? "present"
      : uncertain || executorCount !== "0"
        ? "unknown"
        : "none-observed";
    if (!reference)
      migration.blockers.push(
        "Verify account, validator and helper runtimes before relying on signer claims.",
      );
    if (uncertain)
      migration.blockers.push("Identify and test all installed validators.");
    if (executorCount !== "0")
      migration.blockers.push("Audit executors that can call as the account.");
    if (classical === "present")
      migration.blockers.push(
        "A secp256k1 validator retains classical authority.",
      );
    migration.blockers.push(
      "Rehearse recovery and check ERC-1271 and permit signatures before removing an old key.",
    );
    const account = {
      address,
      reference,
      validators: inventory,
      executorCount,
      classical,
      recovery: "unknown",
      fallbackSignatures: "unknown",
      upgrades: "unknown",
    };
    return JSON.stringify(
      { ...report, validators, migration: { ...migration, account } },
      null,
      2,
    );
  },
});
