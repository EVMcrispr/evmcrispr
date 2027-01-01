import { describe, expect, it } from "bun:test";
import { readPhrase } from "@evmcrispr/sdk/host";
import type { AbiFunction, Hex, Log } from "viem";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  keccak256,
  pad,
  parseAbi,
  toFunctionSelector,
  toHex,
} from "viem";
import { arbitrum, base, mainnet } from "viem/chains";
import {
  arbWithdrawalStage,
  buildArbWithdrawalClaim,
  getArbWithdrawalStatus,
} from "../../src/adapters/lib/arbWithdrawal";
import {
  buildOpWithdrawalClaim,
  getOpWithdrawalStatus,
  opWithdrawalStage,
} from "../../src/adapters/lib/opWithdrawal";
import { ARB_OUTBOX, OP_ROUTES } from "../../src/addresses";
import { NotClaimableYet } from "../../src/utils/wait";

// What a withdrawal's status, box and claim say at each point of its life.
// The chains are mocked by what their contracts answer; the proofs
// themselves are tested on real withdrawals (withdrawals-recorded.test.ts).

const HASH = `0x${"12".repeat(32)}` as Hex;
const ALICE = "0x00000000000000000000000000000000000A11cE";
const GAME = "0x9318a81C1D69164035819bb60dCFef744409Ff05";
const REGISTRY = "0x0000000000000000000000000000000000004e65";
const ROLLUP = "0x0000000000000000000000000000000000004011";
const DAY = 86_400;
const NOW = Math.floor(Date.now() / 1000);

type Answers = Record<
  string,
  unknown | ((args: readonly unknown[]) => unknown)
>;

/** A chain whose contracts answer `answers`, by function name; a function
 *  without an answer reverts, as a contract that does not have it. */
const chain = (abi: readonly unknown[], answers: Answers, rpc: Answers = {}) =>
  custom(
    {
      async request({ method, params }: { method: string; params: any[] }) {
        if (method in rpc) {
          const answer = rpc[method];
          return typeof answer === "function" ? answer(params) : answer;
        }
        if (method !== "eth_call") throw new Error(`not mocked: ${method}`);
        const data = params[0].data as Hex;
        const item = (abi as AbiFunction[]).find(
          (x) =>
            x.type === "function" &&
            toFunctionSelector(x) === data.slice(0, 10),
        );
        if (!item || !(item.name in answers))
          throw Object.assign(new Error("execution reverted"), { code: 3 });
        const { args = [] } = decodeFunctionData({ abi: [item], data });
        const answer = answers[item.name];
        return encodeFunctionResult({
          abi: [item],
          functionName: item.name,
          result: (typeof answer === "function"
            ? answer(args as readonly unknown[])
            : answer) as never,
        });
      },
    },
    // What it refuses, it refuses for good: nothing to wait for.
    { retryCount: 0 },
  );

const moduleOn = (transports: Record<number, ReturnType<typeof custom>>) => {
  const client = createPublicClient({
    chain: mainnet,
    transport: transports[mainnet.id],
  });
  return {
    getChainId: async () => mainnet.id,
    getClient: async () => client,
    getTransport: (id: number) => transports[id],
  } as any;
};
const failure = (run: Promise<unknown>) =>
  run.then(
    () => {
      throw new Error("expected it to fail");
    },
    (err: Error) => err,
  );
const sent = { dstChainId: 1, format: String };
const said = async (stage: Promise<{ detail: any; over?: number }>) => {
  const { detail, ...rest } = await stage;
  return { ...rest, detail: await readPhrase(detail, {} as any) };
};

describe("Bridges > a withdrawal from Base, at each point", () => {
  const abi = parseAbi([
    "function finalizedWithdrawals(bytes32) view returns (bool)",
    "function successfulMessages(bytes32) view returns (bool)",
    "function numProofSubmitters(bytes32) view returns (uint256)",
    "function proofSubmitters(bytes32, uint256) view returns (address)",
    "function provenWithdrawals(bytes32, address) view returns (address, uint64)",
    "function proofMaturityDelaySeconds() view returns (uint256)",
    "function anchorStateRegistry() view returns (address)",
    "function disputeGameFinalityDelaySeconds() view returns (uint256)",
    "function checkWithdrawal(bytes32, address) view",
    "function isGameProper(address) view returns (bool)",
    "function createdAt() view returns (uint64)",
    "function status() view returns (uint8)",
    "function resolvedAt() view returns (uint64)",
    "function expectedResolution() view returns (uint64)",
    "function disputeGameFactory() view returns (address)",
  ]);
  const withdrawal = {
    nonce: 1n,
    sender: ALICE,
    target: ALICE,
    value: 25n * 10n ** 17n,
    gasLimit: 21_000n,
    data: "0x",
  } as const;
  const tuple = [
    { type: "uint256" },
    { type: "address" },
    { type: "address" },
    { type: "uint256" },
    { type: "uint256" },
    { type: "bytes" },
  ] as const;
  const withdrawalHash = keccak256(
    encodeAbiParameters(tuple, [
      withdrawal.nonce,
      withdrawal.sender,
      withdrawal.target,
      withdrawal.value,
      withdrawal.gasLimit,
      withdrawal.data,
    ]),
  );
  const passed = parseAbi([
    "event MessagePassed(uint256 indexed nonce, address indexed sender, address indexed target, uint256 value, uint256 gasLimit, bytes data, bytes32 withdrawalHash)",
  ]);
  const receipt = {
    transactionHash: HASH,
    blockHash: HASH,
    blockNumber: "0x10",
    status: "0x1",
    type: "0x2",
    logs: [
      {
        address: "0x4200000000000000000000000000000000000016",
        topics: encodeEventTopics({
          abi: passed,
          args: { nonce: 1n, sender: ALICE, target: ALICE },
        }),
        data: encodeAbiParameters(
          [
            { type: "uint256" },
            { type: "uint256" },
            { type: "bytes" },
            { type: "bytes32" },
          ],
          [withdrawal.value, withdrawal.gasLimit, "0x", withdrawalHash],
        ),
        blockNumber: "0x10",
        logIndex: "0x0",
        transactionIndex: "0x0",
        transactionHash: HASH,
        blockHash: HASH,
        removed: false,
      },
    ],
  };
  const PROVEN = NOW - DAY;
  /** Proven a day ago, by Alice. */
  const proven: Answers = {
    finalizedWithdrawals: false,
    numProofSubmitters: 1n,
    proofSubmitters: ALICE,
    provenWithdrawals: [GAME, BigInt(PROVEN)],
    proofMaturityDelaySeconds: BigInt(2 * DAY),
    anchorStateRegistry: REGISTRY,
    disputeGameFinalityDelaySeconds: 0n,
    isGameProper: true,
    createdAt: BigInt(PROVEN - 600),
    status: 0,
    resolvedAt: 0n,
    disputeGameFactory: GAME,
  };
  const on = (answers: Answers) =>
    moduleOn({
      [mainnet.id]: chain(abi, answers),
      [base.id]: chain([], {}, { eth_getTransactionReceipt: receipt }),
    });

  it.each([
    { transactionHash: withdrawalHash },
    { status: "0x0" },
    { logs: [{ ...receipt.logs[0], address: GAME }] },
    { logs: [receipt.logs[0], { ...receipt.logs[0], logIndex: "0x1" }] },
  ])(
    "does not finalize an inconsistent or ambiguous withdrawal %#",
    async (change) => {
      const module = moduleOn({
        [mainnet.id]: chain(abi, { ...proven, checkWithdrawal: undefined }),
        [base.id]: chain(
          [],
          {},
          { eth_getTransactionReceipt: { ...receipt, ...change } },
        ),
      });
      expect(await getOpWithdrawalStatus(module, base.id, HASH)).toBe(
        "unknown",
      );
      await expect(
        buildOpWithdrawalClaim(module, base.id, HASH),
      ).rejects.toThrow();
    },
  );

  it("distinguishes finalization from successful cross-domain delivery", async () => {
    const sender = "0x4200000000000000000000000000000000000007";
    const data = "0xd764ad0b1234";
    const hash = keccak256(
      encodeAbiParameters(tuple, [
        1n,
        sender,
        ALICE,
        withdrawal.value,
        withdrawal.gasLimit,
        data,
      ]),
    );
    const message = {
      ...receipt.logs[0],
      topics: encodeEventTopics({
        abi: passed,
        args: { nonce: 1n, sender, target: ALICE },
      }),
      data: encodeAbiParameters(
        [
          { type: "uint256" },
          { type: "uint256" },
          { type: "bytes" },
          { type: "bytes32" },
        ],
        [withdrawal.value, withdrawal.gasLimit, data, hash],
      ),
    };
    const withRelay = (answers: Answers) =>
      moduleOn({
        [mainnet.id]: chain(abi, { ...proven, ...answers }),
        [base.id]: chain(
          [],
          {},
          { eth_getTransactionReceipt: { ...receipt, logs: [message] } },
        ),
      });
    const module = withRelay({
      finalizedWithdrawals: true,
      successfulMessages: false,
    });
    expect(await getOpWithdrawalStatus(module, base.id, HASH)).toBe("failed");
    expect(
      await said(opWithdrawalStage(module, base.id, HASH, sent)),
    ).toMatchObject({ end: "failed" });
    expect(
      await getOpWithdrawalStatus(
        withRelay({ finalizedWithdrawals: true }),
        base.id,
        HASH,
      ),
    ).toBe("unknown");
    expect(
      await getOpWithdrawalStatus(
        withRelay({
          finalizedWithdrawals: true,
          successfulMessages: ([id]: readonly unknown[]) =>
            id === keccak256(data),
        }),
        base.id,
        HASH,
      ),
    ).toBe("done");
    const plan = await buildOpWithdrawalClaim(
      withRelay({ checkWithdrawal: undefined }),
      base.id,
      HASH,
    );
    expect(plan.actions[0]).toMatchObject({
      receiptCheck: { address: ALICE, eventIdentifier: keccak256(data) },
    });
  });

  it("finalized: done, with what was received", async () => {
    const module = on({ ...proven, finalizedWithdrawals: true });
    expect(await getOpWithdrawalStatus(module, base.id, HASH)).toBe("done");
    expect(
      await said(opWithdrawalStage(module, base.id, HASH, sent)),
    ).toMatchObject({
      over: 3,
      end: "done",
      detail: "Finalized. 2.5 ETH received",
    });
    expect(
      (await failure(buildOpWithdrawalClaim(module, base.id, HASH))).message,
    ).toBe("this withdrawal has already been finalized");
  });

  it("proof the portal accepts: finalizes with it, whoever claims", async () => {
    const module = on({ ...proven, checkWithdrawal: undefined });
    expect(await getOpWithdrawalStatus(module, base.id, HASH)).toBe(
      "claimable",
    );
    expect(
      await said(opWithdrawalStage(module, base.id, HASH, sent)),
    ).toMatchObject({
      over: 2,
      detail: "Proven. Run `bridges:claim` on Ethereum to finalize it",
    });
    const claim = await buildOpWithdrawalClaim(module, base.id, HASH);
    expect(claim).toMatchObject({
      amount: "2.5 ETH",
      before: 3,
      step: { does: "finalize it", noun: "finalization" },
    });
    const [action] = claim.actions as { to: string; data: Hex }[];
    expect(action.to).toBe(OP_ROUTES[base.id].portal);
    expect(
      decodeFunctionData({
        abi: parseAbi([
          "struct WithdrawalTransaction { uint256 nonce; address sender; address target; uint256 value; uint256 gasLimit; bytes data; }",
          "function finalizeWithdrawalTransactionExternalProof(WithdrawalTransaction tx, address proofSubmitter)",
        ]),
        data: action.data,
      }).args,
    ).toEqual([withdrawal, ALICE]);
  });

  it("proof still waiting: says from when it can be finalized", async () => {
    const until = NOW + 3 * DAY;
    const module = on({ ...proven, expectedResolution: BigInt(until) });
    expect(await getOpWithdrawalStatus(module, base.id, HASH)).toBe("pending");
    const stage = await said(opWithdrawalStage(module, base.id, HASH, sent));
    expect(stage.detail).toStartWith("Proven. It can be finalized from ");
    const err = (await failure(
      buildOpWithdrawalClaim(module, base.id, HASH),
    )) as NotClaimableYet;
    expect(err).toBeInstanceOf(NotClaimableYet);
    expect(err.message).toContain("it can be finalized from");
    // Its game resolves after the proof matures, a day from now.
    expect(err.wait?.eta?.until).toBe(until);
  });

  it("proof whose game gives no date: says when the proof matures", async () => {
    const module = on(proven);
    const stage = await said(opWithdrawalStage(module, base.id, HASH, sent));
    expect(stage.detail).toStartWith("Proven. Its proof matures on ");
    expect(
      (await failure(buildOpWithdrawalClaim(module, base.id, HASH))).message,
    ).toContain("its dispute game does not say when it resolves");
  });

  it("proof whose game was lost: ready to prove again", async () => {
    const module = on({ ...proven, status: 1 });
    expect(await getOpWithdrawalStatus(module, base.id, HASH)).toBe(
      "claimable",
    );
    expect(
      await said(opWithdrawalStage(module, base.id, HASH, sent)),
    ).toMatchObject({
      over: 1,
      detail: "Ready to prove. Run `bridges:claim` on Ethereum",
    });
  });

  it("is unknown when Ethereum does not answer, or no withdrawal is there", async () => {
    expect(await getOpWithdrawalStatus(on({}), base.id, HASH)).toBe("unknown");
    expect(await getOpWithdrawalStatus(on(proven), mainnet.id, HASH)).toBe(
      "unknown",
    );
    const none = moduleOn({
      [mainnet.id]: chain(abi, proven),
      [base.id]: chain(
        [],
        {},
        { eth_getTransactionReceipt: { ...receipt, logs: [] } },
      ),
    });
    expect(
      (await failure(buildOpWithdrawalClaim(none, base.id, HASH))).message,
    ).toContain("starts no withdrawal from Base");
  });
});

describe("Bridges > a withdrawal from Arbitrum, at each point", () => {
  const abi = parseAbi([
    "struct AssertionNode { uint64 firstChildBlock; uint64 secondChildBlock; uint64 createdAtBlock; bool isFirstChild; uint8 status; bytes32 configHash; }",
    "function isSpent(uint256) view returns (bool)",
    "function rollup() view returns (address)",
    "function latestConfirmed() view returns (bytes32)",
    "function getAssertion(bytes32) view returns (AssertionNode)",
    "function confirmPeriodBlocks() view returns (uint64)",
    "function roots(bytes32) view returns (bytes32)",
    "function constructOutboxProof(uint64 size, uint64 leaf) view returns (bytes32 send, bytes32 root, bytes32[] proof)",
  ]);
  const created = parseAbi([
    "struct GlobalState { bytes32[2] bytes32Vals; uint64[2] u64Vals; }",
    "struct AssertionState { GlobalState globalState; uint8 machineStatus; bytes32 endHistoryRoot; }",
    "struct ConfigData { bytes32 wasmModuleRoot; uint256 requiredStake; address challengeManager; uint64 confirmPeriodBlocks; uint64 nextInboxPosition; }",
    "struct BeforeStateData { bytes32 prevPrevAssertionHash; bytes32 sequencerBatchAcc; ConfigData configData; }",
    "struct AssertionInputs { BeforeStateData beforeStateData; AssertionState beforeState; AssertionState afterState; }",
    "event AssertionCreated(bytes32 indexed assertionHash, bytes32 indexed parentAssertionHash, AssertionInputs assertion, bytes32 afterInboxBatchAcc, uint256 inboxMaxCount, bytes32 wasmModuleRoot, uint256 requiredStake, address challengeManager, uint64 confirmPeriodBlocks)",
  ]);
  const word = (n: number) => pad(toHex(n));
  const CONFIRMED = word(0xc0);
  const ROOT = word(0x400);
  const POSITION = 100n;
  const HEAD = 10_000;
  /** An assertion made at `block`, up to the L2 block `l2Block`. */
  const assertion = (block: number, hash: Hex, l2Block: Hex) => {
    const state = (value: Hex) => ({
      globalState: {
        bytes32Vals: [value, word(0)] as const,
        u64Vals: [0n, 0n] as const,
      },
      machineStatus: 1,
      endHistoryRoot: word(0),
    });
    return {
      address: ROLLUP,
      topics: encodeEventTopics({
        abi: created,
        args: { assertionHash: hash, parentAssertionHash: word(1) },
      }),
      data: encodeAbiParameters(created[0].inputs.slice(2), [
        {
          beforeStateData: {
            prevPrevAssertionHash: word(0),
            sequencerBatchAcc: word(0),
            configData: {
              wasmModuleRoot: word(0),
              requiredStake: 0n,
              challengeManager: ALICE,
              confirmPeriodBlocks: 0n,
              nextInboxPosition: 0n,
            },
          },
          beforeState: state(word(0)),
          afterState: state(l2Block),
        },
        word(0),
        0n,
        word(0),
        0n,
        ALICE,
        0n,
      ] as never),
      blockNumber: toHex(block),
      logIndex: "0x0",
      transactionIndex: "0x0",
      transactionHash: HASH,
      blockHash: HASH,
      removed: false,
    };
  };
  const l2ToL1 = parseAbi([
    "event L2ToL1Tx(address caller, address indexed destination, uint256 indexed hash, uint256 indexed position, uint256 arbBlockNum, uint256 ethBlockNum, uint256 timestamp, uint256 callvalue, bytes data)",
  ]);
  const logs = [
    {
      address: "0x0000000000000000000000000000000000000064",
      topics: encodeEventTopics({
        abi: l2ToL1,
        args: { destination: ALICE, hash: 1n, position: POSITION },
      }),
      data: encodeAbiParameters(
        [
          { type: "address" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "bytes" },
        ],
        [ALICE, 1n, 2n, 3n, 10n ** 18n, "0x"],
      ),
    },
  ] as unknown as Log[];

  /** Arbitrum where the L2 block of the confirmed assertion had sent
   *  `confirmed` messages, and those of the ones made since `made`. */
  const on = (
    confirmed: number,
    made: number[] = [],
    answers: Answers = {},
  ) => {
    const all = [
      assertion(5_000, CONFIRMED, word(0x1000)),
      ...made.map((_, i) =>
        assertion(6_000 + i * 100, word(0xd0 + i), word(0x1001 + i)),
      ),
    ];
    const counts = new Map(
      [confirmed, ...made].map((count, i) => [word(0x1000 + i), count]),
    );
    return moduleOn({
      [mainnet.id]: chain(
        abi,
        {
          isSpent: false,
          rollup: ROLLUP,
          latestConfirmed: CONFIRMED,
          getAssertion: {
            firstChildBlock: 0n,
            secondChildBlock: 0n,
            createdAtBlock: 5_000n,
            isFirstChild: true,
            status: 2,
            configHash: word(0),
          },
          confirmPeriodBlocks: 45_818n,
          roots: word(1),
          ...answers,
        },
        {
          eth_getLogs: ([{ fromBlock, toBlock }]: any) =>
            all.filter(
              (log) =>
                BigInt(log.blockNumber) >= BigInt(fromBlock) &&
                BigInt(log.blockNumber) <= BigInt(toBlock),
            ),
          eth_getBlockByNumber: {
            number: toHex(HEAD),
            timestamp: toHex(NOW),
            transactions: [],
          },
        },
      ),
      [arbitrum.id]: chain(
        abi,
        {
          constructOutboxProof: [word(0), answers.root ?? ROOT, [word(7)]],
        },
        {
          eth_getBlockByHash: ([hash]: any) => ({
            sendCount: toHex(counts.get(hash)!),
            sendRoot: ROOT,
          }),
        },
      ),
    });
  };

  it("executed: done, and not claimed twice", async () => {
    const module = on(200, [], { isSpent: true });
    expect(await getArbWithdrawalStatus(module, logs)).toBe("done");
    expect(await said(arbWithdrawalStage(module, logs, sent))).toMatchObject({
      over: 2,
      end: "done",
      detail: "Received 1 ETH",
    });
    expect(
      (await failure(buildArbWithdrawalClaim(module, arbitrum.id, logs)))
        .message,
    ).toBe("this withdrawal has already been executed");
  });

  it("confirmed: executes it on the Outbox, with the proof", async () => {
    // The last message an assertion covers is the one before its count.
    const module = on(101);
    expect(await getArbWithdrawalStatus(module, logs)).toBe("claimable");
    expect(await said(arbWithdrawalStage(module, logs, sent))).toMatchObject({
      over: 1,
      detail: "Ready to claim. Run `bridges:claim` on Ethereum",
    });
    const claim = await buildArbWithdrawalClaim(module, arbitrum.id, logs);
    expect(claim.amount).toBe("1 ETH");
    const [action] = claim.actions as { to: string; data: Hex }[];
    expect(action.to).toBe(ARB_OUTBOX);
    expect(
      decodeFunctionData({
        abi: parseAbi([
          "function executeTransaction(bytes32[] proof, uint256 index, address l2Sender, address to, uint256 l2Block, uint256 l1Block, uint256 l2Timestamp, uint256 value, bytes data)",
        ]),
        data: action.data,
      }).args,
    ).toEqual([
      [word(7)],
      POSITION,
      ALICE,
      ALICE,
      1n,
      2n,
      3n,
      10n ** 18n,
      "0x",
    ]);
  });

  it("not confirmed while the count stops right before it", async () => {
    expect(await getArbWithdrawalStatus(on(100), logs)).toBe("pending");
  });

  it("refuses a proof against a root the Outbox does not know", async () => {
    for (const answers of [{ roots: word(0) }, { root: word(0x666) }])
      expect(
        (
          await failure(
            buildArbWithdrawalClaim(on(101, [], answers), arbitrum.id, logs),
          )
        ).message,
      ).toContain("Outbox does not know");
  });

  it("not confirmed: dated from the first assertion that covers it", async () => {
    // The second and the third cover message 100; the second was first.
    const module = on(50, [100, 150, 200]);
    expect(await getArbWithdrawalStatus(module, logs)).toBe("pending");
    const err = (await failure(
      buildArbWithdrawalClaim(module, arbitrum.id, logs),
    )) as NotClaimableYet;
    expect(err).toBeInstanceOf(NotClaimableYet);
    expect(err.wait?.eta?.until).toBe(NOW + (6_100 + 45_818 + 20 - HEAD) * 12);
    const stage = await said(arbWithdrawalStage(module, logs, sent));
    expect(stage.detail).toStartWith(
      "Sent. `bridges:claim` can receive it on Ethereum from around ",
    );
  });

  it("not covered yet: a full period after the next assertion", async () => {
    const err = (await failure(
      buildArbWithdrawalClaim(on(50, [60]), arbitrum.id, logs),
    )) as NotClaimableYet;
    expect(err.wait?.eta?.until).toBe(NOW + (45_818 + 75 + 20) * 12);
  });

  it("gives no date when Ethereum does not say the period", async () => {
    const module = on(50, [60], {
      confirmPeriodBlocks: () => {
        throw new Error("execution reverted");
      },
    });
    const stage = await said(arbWithdrawalStage(module, logs, sent));
    expect(stage.detail).toBe(
      "Sent. `bridges:claim` can receive it on Ethereum once the rollup confirms it",
    );
  });

  it("is only claimed from Arbitrum, and only when it started one", async () => {
    expect(await getArbWithdrawalStatus(on(101), [])).toBe("unknown");
    expect(
      (await failure(buildArbWithdrawalClaim(on(101), base.id, logs))).message,
    ).toContain("can only be claimed from Arbitrum");
    expect(
      (await failure(buildArbWithdrawalClaim(on(101), arbitrum.id, [])))
        .message,
    ).toContain("starts no Arbitrum withdrawal");
  });
});
