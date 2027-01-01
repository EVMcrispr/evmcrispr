import "../../setup";
import { afterAll } from "bun:test";
import {
  expect,
  resetAnvil,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import {
  decodeFunctionData,
  encodeAbiParameters,
  keccak256,
  numberToHex,
  parseAbi,
} from "viem";
import {
  GARDEN,
  GIV,
  GIV_OPTIMISM,
  GIVPOWER_LM,
  GIVPOWER_LM_OPTIMISM,
  holdGiv,
} from "../../fixtures";

const stakingAbi = parseAbi([
  "function wrap(uint256 amount)",
  "function stake(uint256 amount)",
]);
const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
]);

// These tokens have `increaseAllowance`, so that is what is sent.
const allowanceAbi = [
  ...erc20Abi,
  ...parseAbi([
    "function increaseAllowance(address spender, uint256 addedValue) returns (bool)",
  ]),
];

const AMOUNT = 100n * 10n ** 18n;

// The sim:fork lifecycle case leaves its state on the shared anvil node;
// restore the pinned-block fork for later test files.
afterAll(async () => {
  await resetAnvil();
});

// GIV on Gnosis keeps its balances mapping at slot 3 (probed on-chain by
// matching keccak(holder, slot) storage against balanceOf, 2026-07-20).
const givBalanceSlot = keccak256(
  encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }],
    [TEST_ACCOUNT_ADDRESS, 3n],
  ),
);
const THOUSAND_GIV = numberToHex(1000n * 10n ** 18n, { size: 32 });

describeCommand("stake", {
  describeName: "Giveth > commands > stake <amount>",
  module: "giveth",
  preamble: "load giveth",
  cases: [
    {
      name: "wraps GIV into the GIVgarden on Gnosis with auto-approve",
      script: "giveth:stake 100e18",
      validate: (actions) => {
        expect(actions).to.have.length(2);
        const [approve, wrap] = actions as any[];

        expect(approve.to).to.eq(GIV);
        const approval = decodeFunctionData({
          abi: allowanceAbi,
          data: approve.data,
        });
        expect(approval.functionName).to.eq("increaseAllowance");
        expect(approval.args).to.eql([GARDEN, AMOUNT]);

        expect(wrap.to).to.eq(GARDEN);
        const { functionName, args } = decodeFunctionData({
          abi: stakingAbi,
          data: wrap.data,
        });
        expect(functionName).to.eq("wrap");
        expect(args).to.eql([AMOUNT]);
      },
    },
    {
      name: "skips the approve action with --allowance keep",
      script: "giveth:stake 100e18 --allowance keep",
      validate: (actions) => {
        expect(actions).to.have.length(1);
        expect((actions[0] as any).to).to.eq(GARDEN);
      },
    },
    {
      name: "does nothing on a zero amount",
      script: "giveth:stake 0",
      validate: (actions) => {
        expect(actions).to.have.length(0);
      },
    },
    {
      name: "resolves `max` against pending actions earlier in the script",
      // The 100 GIV are staked by then, and back in the wallet.
      setup: (client) => holdGiv(client, AMOUNT),
      script:
        "giveth:stake 100e18 --allowance keep\ngiveth:unstake 100e18\ngiveth:stake max",
      validate: (actions) => {
        expect(actions).to.have.length(4);
        const [, , approve, wrap] = actions as any[];
        expect(approve.to).to.eq(GIV);
        const approval = decodeFunctionData({
          abi: allowanceAbi,
          data: approve.data,
        });
        expect(approval.functionName).to.eq("increaseAllowance");
        // Unstaking also pays what was earned meanwhile.
        const [spender, amount] = approval.args as [string, bigint];
        expect(spender).to.eq(GARDEN);
        expect(amount > AMOUNT && amount < AMOUNT + 10n ** 15n).to.eq(true);
        expect(wrap.to).to.eq(GARDEN);
        const { functionName, args } = decodeFunctionData({
          abi: stakingAbi,
          data: wrap.data,
        });
        expect(functionName).to.eq("wrap");
        expect(args).to.eql([amount]);
      },
    },
    {
      name: "counts pending actions of the same batch for `max`",
      setup: (client) => holdGiv(client, 500n * 10n ** 18n),
      script: `batch (
  giveth:stake 500e18 --allowance keep
  giveth:lock max 26
)`,
      validate: (actions) => {
        expect(actions).to.have.length(1);
        const batched = actions[0] as any;
        expect(batched.type).to.eq("batched");
        expect(batched.actions).to.have.length(2);
        const lock = decodeFunctionData({
          abi: parseAbi(["function lock(uint256 amount, uint256 rounds)"]),
          data: batched.actions[1].data,
        });
        expect(lock.args).to.eql([500n * 10n ** 18n, 26n]);
      },
    },
    {
      name: "maxes out GIVpower with claim/stake max/lock max inside sim:fork",
      timeout: 120000,
      // The executing path: each command runs on the fork before the next,
      // so `max` resolves from real chain state instead of the ledger.
      script: `load sim
sim:fork --using anvil (
  sim:set-balance @me 10e18
  sim:set-storage-at ${GIV} ${givBalanceSlot} ${THOUSAND_GIV}
  giveth:claim
  giveth:stake max
  giveth:lock max 26
  sim:expect @bool(@giveth:staked() == 1000e18)
  sim:expect @bool(@giveth:stakable() == 0)
  sim:expect @bool(@giveth:lockable() == 0)
  sim:expect @bool(@giveth:givpower(@me) > 1000e18)
)`,
      validate: () => {
        // Reaching this point means the guardless max-out script staked and
        // locked the full balance on the fork without reverting.
      },
    },
    {
      name: "does not credit an ended lock twice when calculating max",
      timeout: 30000,
      script: `load sim
sim:fork --using revm (
  sim:set-balance @me 10e18
  sim:set-storage-at ${GIV} ${givBalanceSlot} ${THOUSAND_GIV}
  set $lockRound @num(@giveth:round + 1)
  set $before @giveth:staked()
  giveth:stake 1000e18
  giveth:lock 400e18 1
  wait 2419200
  batch (
    giveth:unlock $lockRound
    giveth:unlock $lockRound
    giveth:unstake max
  )
  sim:expect @bool(@giveth:staked() == $before)
)`,
      validate: () => {},
    },
    {
      name: "checks the upper bound on lock duration on the fork",
      timeout: 30000,
      script: `load sim
sim:fork --using revm (
  sim:set-balance @me 10e18
  sim:set-storage-at ${GIV} ${givBalanceSlot} ${THOUSAND_GIV}
  giveth:stake 1000e18
  exec ${GIVPOWER_LM} lock(uint256,uint256) 100e18 27 -?!> $failed
  sim:expect $failed
  giveth:lock 100e18 27 =?!> $refused
  sim:expect $refused
  giveth:lock 100e18 26
)`,
      validate: () => {},
    },
    {
      name: "runs a full stake/lock/unlock/unstake lifecycle inside sim:fork",
      timeout: 120000,
      script: `load sim
load token
sim:fork --using anvil (
  sim:set-balance @me 10e18
  sim:set-storage-at ${GIV} ${givBalanceSlot} ${THOUSAND_GIV}
  set $lockRound @num(@giveth:round + 1)
  giveth:stake 1000e18
  sim:expect @bool(@giveth:givpower(@me) == 1000e18)
  giveth:lock 400e18 1
  sim:expect @bool(@giveth:givpower(@me) > 1000e18)
  giveth:unstake 600e18
  wait 2419200
  giveth:unlock $lockRound
  giveth:unstake max
  sim:expect @bool(@balance(${GIV} @me) >= 1000e18)
)`,
      validate: () => {
        // Reaching this point means approve, wrap, lock, unlock, unwrap and
        // unwrap-max all executed on the fork without reverting, the lock
        // boosted GIVpower above the staked amount, and every GIV came back
        // (>= because withdrawing to zero auto-harvests accrued rewards).
      },
    },
  ],
  errorCases: [
    {
      name: "does not say what `max` is after a batch it cannot run",
      script: `batch (
  giveth:stake 500e18 --allowance keep
)
giveth:lock max 26`,
      error: "has no delegation that sends this batch",
    },
    {
      name: "should fail on chains without a GIVpower deployment",
      script: "switch mainnet\ngiveth:stake 100e18",
      error: "GIVpower is not deployed on Ethereum",
    },
    {
      name: "should fail on a negative amount",
      script: "giveth:stake -1",
      error: "must not be negative",
    },
    {
      name: "does not accept negative dust as zero",
      script: "giveth:stake -1/y",
      error: "must not be negative",
    },
    {
      name: "rejects amounts above uint256 before preparing approvals",
      script: `giveth:stake ${2n ** 256n}`,
      error: "must fit in a uint256",
    },
  ],
  docCases: [
    {
      description: "Stake 100 GIV for GIVpower (auto-approves)",
      code: "giveth:stake 100e18",
    },
    {
      description: "Stake every GIV in the wallet",
      code: "giveth:stake max",
    },
  ],
});

describeCommand("stake", {
  describeName: "Giveth > commands > stake > unipool flavor (Optimism)",
  module: "giveth",
  preamble: "load giveth\nswitch optimism",
  cases: [
    {
      name: "stakes GIV directly on the UnipoolGIVpower contract",
      script: "giveth:stake 100e18",
      validate: (actions) => {
        const txs = (actions as any[]).filter((a) => a.data);
        expect(txs).to.have.length(2);
        const [approve, stake] = txs;

        expect(approve.to).to.eq(GIV_OPTIMISM);
        const approval = decodeFunctionData({
          abi: allowanceAbi,
          data: approve.data,
        });
        expect(approval.functionName).to.eq("increaseAllowance");
        expect(approval.args).to.eql([GIVPOWER_LM_OPTIMISM, AMOUNT]);

        expect(stake.to).to.eq(GIVPOWER_LM_OPTIMISM);
        const { functionName, args } = decodeFunctionData({
          abi: stakingAbi,
          data: stake.data,
        });
        expect(functionName).to.eq("stake");
        expect(args).to.eql([AMOUNT]);
      },
    },
  ],
});
