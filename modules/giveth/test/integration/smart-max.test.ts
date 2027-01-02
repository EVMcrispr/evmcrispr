import "../setup";
import { describe, expect, it } from "bun:test";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  CORE_ADDRESS,
} from "@evmcrispr/sdk/onchain";
import {
  COLLECTIONS_ADDRESS,
  EXPRESSIONS_ADDRESS,
  OPERATIONS_ADDRESS,
} from "@evmcrispr/sdk/onchain/compiler";
import { getTransports, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  ASSERTIONS_RUNTIME_BYTECODE,
  COLLECTIONS_RUNTIME_BYTECODE,
  EXPRESSIONS_RUNTIME_BYTECODE,
  OPERATIONS_RUNTIME_BYTECODE,
} from "../../../../packages/test-utils/src/onchain/assertions-bytecode";
import artifacts from "../../../../packages/test-utils/src/onchain/fixtures/erc8211.json";
import {
  GGIV,
  GIV,
  GIV_OPTIMISM,
  GIVPOWER_LM,
  GIVPOWER_LM_OPTIMISM,
  TOKEN_DISTRO,
} from "../fixtures";

const CODE = {
  [COMPOSABLE_EXECUTOR_ADDRESS]: artifacts.executor,
  [COMPOSABLE_STORAGE_ADDRESS]: artifacts.storage,
  [CORE_ADDRESS]: ASSERTIONS_RUNTIME_BYTECODE,
  [OPERATIONS_ADDRESS]: OPERATIONS_RUNTIME_BYTECODE,
  [COLLECTIONS_ADDRESS]: COLLECTIONS_RUNTIME_BYTECODE,
  [EXPRESSIONS_ADDRESS]: EXPRESSIONS_RUNTIME_BYTECODE,
};

/** Each way GIV is staked, with an account that holds plenty of it. */
const CHAINS = {
  gnosis: {
    giv: GIV,
    lm: GIVPOWER_LM,
    holder: TOKEN_DISTRO,
    staked: `${GGIV}::{balanceOf(address)(uint256) $safe}`,
  },
  optimism: {
    giv: GIV_OPTIMISM,
    lm: GIVPOWER_LM_OPTIMISM,
    holder: GIVPOWER_LM_OPTIMISM,
    staked: `${GIVPOWER_LM_OPTIMISM}::{depositTokenBalance(address)(uint256) $safe}`,
  },
};

/** What a smart block of a Safe locks and unstakes with `max`, which is
 *  decided when it runs. */
for (const [chain, { giv, lm, holder, staked }] of Object.entries(CHAINS))
  describe(`Giveth > max in a smart block > ${chain}`, () => {
    /** Runs `body` with a Safe, `$safe`, that holds 500 GIV. Gives what the
     *  Safe has staked, locked and in its balance after it. */
    async function after(body: string): Promise<number[]> {
      const printed: string[] = [];
      await new Interpreter(evml.registry, {
        account: TEST_ACCOUNT_ADDRESS,
        chainId: 100,
        transports: getTransports(),
        onOutput: (text) => printed.push(text),
      }).interpret(`load giveth
load safe
load sim
sim:fork --using revm --on ${chain} (
  ${Object.entries(CODE)
    .map(([address, code]) => `sim:set-code ${address} ${code}`)
    .join("\n  ")}
  sim:set-balance @me 100e18
  sim:set-balance ${holder} 1e18
  safe:new @me --salt 8787 -> ProxyCreation(address indexed,address) [$safe]
  switch --as ${holder} (
    exec ${giv} "transfer(address,uint256)" $safe 500e18
  )
  ${body}
  print @num(${staked} / 1e18)
  print @num(${lm}::{userLocks(address)(uint256) $safe} / 1e18)
  print @num(${giv}::{balanceOf(address)(uint256) $safe} / 1e18)
)`);
      // Unwrapping gGIV also pays the rewards, less than one GIV.
      return printed.slice(-3).map((n) => Math.floor(Number(n)));
    }

    it("locks what the same block staked", async () => {
      expect(
        await after(`safe:execute $safe !(
    giveth:stake max
    giveth:lock max 26
  )`),
      ).toEqual([500, 500, 0]);
    }, 60000);

    it("locks and unstakes only what is not locked", async () => {
      const partly = `safe:execute $safe (
    giveth:stake 300e18
    giveth:lock 100e18 1
  )`;
      expect(
        await after(`${partly}
  safe:execute $safe !(
    giveth:lock max 2
  )`),
      ).toEqual([300, 300, 200]);
      expect(
        await after(`${partly}
  safe:execute $safe !(
    giveth:unstake max
  )`),
      ).toEqual([100, 100, 400]);
    }, 60000);

    it("does nothing when all of it is locked", async () => {
      expect(
        await after(
          `safe:execute $safe (
    giveth:stake 300e18
    giveth:lock max 1
  )
  safe:execute $safe !(
    giveth:lock max 2
    giveth:unstake max
  )`,
        ),
      ).toEqual([300, 300, 200]);
    }, 60000);

    it("counts a lock that is over until it is unlocked", async () => {
      const over = `safe:execute $safe (
    giveth:stake 300e18
    giveth:lock max 1
  )
  set $round @giveth:round
  wait 5w`;
      expect(
        await after(`${over}
  safe:execute $safe !(
    giveth:unstake max
  )`),
      ).toEqual([300, 300, 200]);
      expect(
        await after(`${over}
  safe:execute $safe !(
    giveth:unlock @num($round + 1) $safe
    giveth:unstake max
  )`),
      ).toEqual([0, 0, 500]);
    }, 60000);

    it("counts what was staked after the block was written", async () => {
      // The calls are made with 300 staked and run with 400.
      expect(
        await after(`safe:execute $safe (
    giveth:stake 300e18
  )
  safe:propose-offline $safe --nonce 2 !(
    giveth:lock max 26
  ) => [$proposal]
  safe:execute $safe (
    giveth:stake 100e18
  )
  safe:execute $safe $proposal`),
      ).toEqual([400, 400, 100]);
    }, 60000);

    it("has @giveth:lockable! for the same amount", async () => {
      expect(
        await after(`safe:execute $safe !(
    giveth:stake max
    giveth:lock 100e18 1
    assert [@giveth:lockable!($safe) == 400e18]
    giveth:lock @calc!(@giveth:lockable!($safe) // 2) 1
  )`),
      ).toEqual([500, 300, 0]);
    }, 60000);
  });
