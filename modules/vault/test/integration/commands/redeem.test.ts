import "../../setup";
import { BindingsSpace, Num } from "@evmcrispr/sdk";
import { expect, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import { decodeFunctionData, parseAbi } from "viem";
import {
  CENTRIFUGE_JTRSY_VAULT,
  SDAI,
  SOME_ADDRESS,
  WXDAI,
  ZERO_ADDRESS,
} from "../../fixtures";

const vaultAbi = parseAbi([
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
]);

const SHARES = 50n * 10n ** 18n;

function decodeRedeem(action: any) {
  return decodeFunctionData({ abi: vaultAbi, data: action.data });
}

describeCommand("redeem", {
  describeName: "Vault > commands > redeem <shares|max> of <vault>",
  module: "vault",
  preamble: "load vault",
  cases: [
    {
      name: "redeems an explicit amount of shares to the connected account",
      script: `vault:redeem 50e18 of ${SDAI}`,
      validate: (actions) => {
        expect(actions).to.have.length(1);
        const action = actions[0] as any;
        expect((action.to as string).toLowerCase()).to.eq(SDAI.toLowerCase());
        const { functionName, args = [] } = decodeRedeem(action);
        expect(functionName).to.eq("redeem");
        expect(args[0]).to.eq(SHARES);
        expect((args[1] as string).toLowerCase()).to.eq(
          TEST_ACCOUNT_ADDRESS.toLowerCase(),
        );
        expect((args[2] as string).toLowerCase()).to.eq(
          TEST_ACCOUNT_ADDRESS.toLowerCase(),
        );
      },
    },
    {
      name: "sends the redeemed assets to --to, burning the callers shares",
      script: `vault:redeem 50e18 of ${SDAI} --to ${SOME_ADDRESS}`,
      validate: (actions) => {
        const { args = [] } = decodeRedeem(actions[0]);
        expect((args[1] as string).toLowerCase()).to.eq(
          SOME_ADDRESS.toLowerCase(),
        );
        expect((args[2] as string).toLowerCase()).to.eq(
          TEST_ACCOUNT_ADDRESS.toLowerCase(),
        );
      },
    },
    {
      name: "counts for `max` what the lines before deposit, by command or by `exec`",
      setup: (client) =>
        client.request({
          method: "anvil_setBalance" as never,
          params: [TEST_ACCOUNT_ADDRESS, "0x56bc75e2d63100000"] as never,
        }),
      script: `exec ${WXDAI} "deposit()" --value 80e18
vault:deposit 40e18 into ${SDAI}
exec ${WXDAI} "approve(address,uint256)" ${SDAI} 40e18
exec ${SDAI} "deposit(uint256,address)" 40e18 @me
set $shares @get(${SDAI} "balanceOf(address)(uint256)" @me)
vault:redeem max of ${SDAI}
set $left @get(${SDAI} "balanceOf(address)(uint256)" @me)
set $back @get(${WXDAI} "balanceOf(address)(uint256)" @me)`,
      validate: (actions, interpreter) => {
        expect(actions).to.have.length(6);
        const { args = [] } = decodeRedeem(actions[5]);
        const read = (name: string) =>
          Num(interpreter.getBinding(name, BindingsSpace.USER)).toBigInt();
        expect(args[0]).to.eq(read("$shares"));
        expect(read("$left")).to.eq(0n);
        // All of it came back, but for what the shares round down.
        expect(read("$back") > 80n * 10n ** 18n - 10n).to.eq(true);
      },
    },
    {
      name: "counts shares and allowance after the earlier calls of a batch",
      setup: (client) =>
        client.request({
          method: "anvil_setBalance" as never,
          params: [TEST_ACCOUNT_ADDRESS, "0x56bc75e2d63100000"] as never,
        }),
      script: `batch (
  exec ${WXDAI} "deposit()" --value 90e18
  exec ${WXDAI} "approve(address,uint256)" ${SDAI} 60e18
  vault:deposit 45e18 into ${SDAI}
  vault:deposit 45e18 into ${SDAI}
  vault:redeem max of ${SDAI}
)`,
      validate: (actions) => {
        const calls = (actions[0] as { actions: { data: string }[] }).actions;
        // Each deposit adds what it spends to the 60.
        expect(calls.map(({ data }) => data.slice(0, 10))).to.eql([
          "0xd0e30db0",
          "0x095ea7b3",
          "0x095ea7b3",
          "0x6e553f65",
          "0x095ea7b3",
          "0x6e553f65",
          "0xba087652",
        ]);
        for (const i of [2, 4])
          expect(BigInt(`0x${calls[i].data.slice(74)}`)).to.eq(
            105n * 10n ** 18n,
          );
        const { args = [] } = decodeRedeem(calls[6] as never);
        // A share is worth more than one WXDAI.
        expect((args[0] as bigint) > 0n).to.eq(true);
        expect((args[0] as bigint) < 90n * 10n ** 18n).to.eq(true);
      },
    },
  ],
  errorCases: [
    {
      name: "should reject barewords other than `max`",
      script: `vault:redeem everything of ${SDAI}`,
      error: "must be a number or the keyword `max`",
    },
    {
      name: "should fail `max` when there is nothing to redeem",
      script: `vault:redeem max of ${SDAI}`,
      error: "nothing to redeem",
    },
    {
      name: "should reject the zero address as a vault",
      script: `vault:redeem 50e18 of ${ZERO_ADDRESS}`,
      error: "native token has no vault",
    },
    {
      name: "should fail `max` on addresses that are not ERC-4626 vaults",
      script: `vault:redeem max of ${SOME_ADDRESS}`,
      error: "does not look like an ERC-4626 vault",
    },
    {
      name: "should reject a wrong keyword",
      script: `vault:redeem 50e18 from ${SDAI}`,
      error: 'expected keyword "of"',
    },
    {
      name: "should point to vault:request-redeem on ERC-7540 asynchronous vaults",
      script: `switch mainnet
vault:redeem 100e6 of ${CENTRIFUGE_JTRSY_VAULT}`,
      error: "use vault:request-redeem",
    },
  ],
  docCases: [
    {
      description: "Redeem 50 sDAI shares for WXDAI on Gnosis",
      code: "vault:redeem 50e18 of 0xaf204776c7245bF4147c2612BF6e5972Ee483701",
    },
    {
      description:
        "Exit a vault completely with `max`, previewed inside a fork simulation",
      code: `load sim

sim:fork --using anvil (
  sim:set-balance @me 200e18
  exec 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d deposit() --value 100e18
  vault:deposit 100e18 into 0xaf204776c7245bF4147c2612BF6e5972Ee483701
  vault:redeem max of 0xaf204776c7245bF4147c2612BF6e5972Ee483701
)`,
      preamble: "load vault",
    },
  ],
});
