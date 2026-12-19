import { expect, it } from "bun:test";
import { encodeAbiParameters, stringToHex } from "viem";
import type AragonOSx from "../../src";
import { setupData } from "../../src/utils/psp";

const inputs = [{ name: "count", type: "uint256" }];
const published = stringToHex("ipfs://bafy");
const data = (json: () => Promise<unknown>, params: unknown[]) =>
  setupData(
    { ipfsResolver: { json } } as unknown as AragonOSx,
    published,
    (setup) => setup?.prepareInstallation?.inputs,
    params,
  );
const unreachable = async () => {
  throw new Error("Couldn't fetch it.");
};

it("encodes the parameters as the plugin's metadata describes them", async () => {
  const json = async () => ({
    pluginSetup: { prepareInstallation: { inputs } },
  });
  expect(await data(json, ["5"])).toBe(
    encodeAbiParameters([{ type: "uint256" }], [5n]),
  );
});

it("says the metadata could not be read, not that there are no parameters", async () => {
  await expect(data(unreachable, ["5"])).rejects.toThrow(
    "couldn't read which parameters this plugin setup takes: Couldn't fetch it.",
  );
  await expect(data(async () => ({}), ["5"])).rejects.toThrow(
    "this plugin setup takes no parameters",
  );
});

it("needs no metadata without parameters", async () => {
  expect(await data(unreachable, [])).toBe("0x");
});
