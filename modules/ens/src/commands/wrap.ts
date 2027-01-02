import {
  defineCommand,
  ErrorException,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { smartAbiParameters } from "@evmcrispr/sdk/onchain";
import { labelhash, toHex, zeroAddress } from "viem";
import { normalize, packetToBytes } from "viem/ens";
import type Ens from "..";
import {
  baseRegistrarMap,
  nameWrapperMap,
  registryMap,
  requireAddress,
} from "../addresses";
import { refuseV2 } from "../ethRegistry";
import { PARENT_CANNOT_CONTROL, validateFusePrereqs } from "../fuses";
import { assertSupportedChain, eth2LDLabel, isEth2LD } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "wrap",
  experimental: true,
  description: "Wrap an ENS name in the NameWrapper.",
  args: [
    { name: "name", type: "string", description: "ENS name (e.g. mydao.eth)" },
  ],
  opts: [
    {
      name: "resolver",
      type: "address",
      runtime: true,
      description: "Resolver of the wrapped name",
    },
    {
      name: "fuses",
      type: "number",
      description:
        "Owner-controlled fuses to burn while wrapping (.eth second-level names only; use @ens:fuses)",
    },
  ],
  async run(module: Ens, { name: { value: name } }, { opts, report }) {
    const chainId = await module.getChainId();
    assertSupportedChain(chainId);
    await refuseV2(await module.getClient(), chainId, name, "ens:wrap");
    const nameWrapper = requireAddress(nameWrapperMap, chainId, "NameWrapper");
    const owner = await module.getSender();
    const resolver = unwrap(opts.resolver) ?? zeroAddress;
    const task = report.task(phrase("Wrap $name", { name }));

    if (isEth2LD(name)) {
      const label = eth2LDLabel(name);
      const fuses = Number(opts.fuses ?? 0);
      // parent-cannot-control is burned automatically when wrapping .eth 2LDs
      if (fuses) validateFusePrereqs(fuses, PARENT_CANNOT_CONTROL);
      // The NameWrapper wraps on receipt of the registrant NFT
      // (onERC721Received), so no prior approval is needed.
      return task.send(
        "wrap the name",
        encodeAction(
          requireAddress(baseRegistrarMap, chainId, "BaseRegistrar"),
          "safeTransferFrom(address,address,uint256,bytes)",
          [
            owner,
            nameWrapper,
            Num.fromBigInt(BigInt(labelhash(label))),
            smartAbiParameters(
              module,
              [
                { type: "string" },
                { type: "address" },
                { type: "uint16" },
                { type: "address" },
              ],
              [label, owner, fuses, resolver],
            ),
          ],
        ),
        { noun: "wrap" },
      );
    }

    if (opts.fuses !== undefined) {
      throw new ErrorException(
        "--fuses only applies when wrapping .eth second-level names; burn fuses on other names with ens:set-fuses after wrapping",
      );
    }

    return task
      .send(
        "let the NameWrapper manage your names",
        encodeAction(
          requireAddress(registryMap, chainId, "registry"),
          "setApprovalForAll(address,bool)",
          [nameWrapper, true],
        ),
        { noun: "approval", leaves: "The approval stays" },
      )
      .send(
        "wrap the name",
        encodeAction(nameWrapper, "wrap(bytes,address,address)", [
          toHex(packetToBytes(normalize(name))),
          owner,
          resolver,
        ]),
        { noun: "wrap" },
      );
  },
});
