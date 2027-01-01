import "../../setup";
import { test } from "bun:test";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import { createInterpreter, describeHelper } from "@evmcrispr/test-utils/evml";

const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
const SPENDER = "0x44fA8E6f47987339850636F88629646662444217";

test("gas estimates run as the effective sender, including an override", async () => {
  const client = getPublicClient();
  const at = "0x0000000000000000000000000000000000007b32";
  for (const override of [undefined, SPENDER] as const) {
    const interp = createInterpreter(
      `set $gas @gas.estimate(${at} "onlySender()")`,
      client,
    );
    if (override) interp.evm.setSender(override);
    const sender = override ?? (await interp.evm.getConnectedAccount());
    // CALLER must be the expected sender or the estimate reverts.
    await client.request({
      method: "anvil_setCode",
      params: [at, `0x3373${sender.slice(2)}14601d575f5ffd5b00`],
    } as never);
    await interp.interpret();
  }
});

describeHelper("@gas.estimate", {
  describeName: "Std > helpers > @gas.estimate(address, signature, params?)",
  cases: [
    {
      name: "answers the gas a call takes",
      input: `@gas.estimate(${WXDAI} "approve(address,uint256)" ${SPENDER} 1)`,
      validate: (result) => {
        // A transaction, its calldata and one new slot.
        expect(Number(result)).to.be.greaterThan(41_000);
        expect(Number(result)).to.be.lessThan(100_000);
      },
    },
  ],
  errorCases: [
    {
      name: "says so when the call would revert",
      input: `@gas.estimate(${WXDAI} "transfer(address,uint256)" ${SPENDER} 1000000000000e18)`,
      error: "gas estimation failed",
    },
  ],
});
