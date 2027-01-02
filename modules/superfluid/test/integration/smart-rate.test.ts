import "../setup";
import { describe, expect, it } from "bun:test";
import {
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { withNexus } from "../../../../packages/test-utils/src/onchain/smart-account";
import { CFA_FORWARDER, SOME_ADDRESS, XDAIX } from "../fixtures";

describe("Superfluid > an operator's rate in a batch", () => {
  for (const smart of [false, true])
    it(`changes the permissions alone with --allowance keep (${smart ? "smart" : "ordinary"})`, async () => {
      const client = getPublicClient();
      const printed: string[] = [];
      const grant = `superfluid:grant-flow-operator ${XDAIX} to ${SOME_ADDRESS}`;
      const run = async (account: `0x${string}`) => {
        await new Interpreter(evml.registry, {
          account,
          chainId: client.chain!.id,
          transports: getTransports(),
          onOutput: (text) => printed.push(text),
        }).interpret(`load superfluid
load sim
sim:fork --using revm (
  sim:set-balance @me 100e18
  batch ${smart ? "!" : ""}(
    ${grant} --permissions "create,delete" --allowance 200
    ${grant} --permissions create --allowance keep
  )
  set [$may $rate] @get(${CFA_FORWARDER} "getFlowOperatorPermissions(address,address,address)(uint8,int96)" ${XDAIX} @me ${SOME_ADDRESS})
  print $may
  print $rate
  batch ${smart ? "!" : ""}(
    ${grant} --allowance keep
  )
  set [$all $left] @get(${CFA_FORWARDER} "getFlowOperatorPermissions(address,address,address)(uint8,int96)" ${XDAIX} @me ${SOME_ADDRESS})
  print $all
  print $left
)`);
      };
      if (smart) await withNexus(client, getWalletClients()[0], run);
      else await run(`0x${"1234".padStart(40, "0")}`);
      expect(printed.map(Number)).toEqual([1, 200, 7, 200]);
    }, 60000);
});
