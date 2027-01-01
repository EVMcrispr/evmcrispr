import { expect, it } from "bun:test";
import type { ModuleAction } from "@evmcrispr/sdk";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
} from "@evmcrispr/sdk/onchain";
import { createEvml } from "@evmcrispr/test-utils/evml";
import {
  decodeProofFrameTransaction,
  hashProofFrameTransaction,
  type ProofFrameReview,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  type Hex,
  keccak256,
  padHex,
  parseAbi,
  toFunctionSelector,
  zeroHash,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import composable from "../../../../packages/test-utils/src/onchain/fixtures/erc8211.json";
import Frames, * as frameModule from "../../src";

const account = "0x1111111111111111111111111111111111111111";
const validator = "0x2222222222222222222222222222222222222222";
const target = "0x3333333333333333333333333333333333333333";
const signer = privateKeyToAccount(generatePrivateKey());
const cap = "9007199254740993";
const options = `--account ${account} --max-fee ${cap} --gas 500000 --max-priority-fee-per-gas 1`;
const call = `exec ${target} "add(uint256)" 7`;
const genesis = padHex("0xff");
const mixed = `${call}
batch (
  send ${target} --value 17
  exec ${target} "fail()"
  ${call}
)
exec ${target} "pair(address,address)" @me @sender`;

function fixture(route: 0 | 1 = 0) {
  const logs: string[] = [],
    output: string[] = [],
    events: string[] = [],
    sent: Hex[] = [];
  let approved: ModuleAction, reviewed: ProofFrameReview;
  const state = {
    nonce: "0x7",
    installed: true,
    single: true,
    executor: composable.executor,
    chain: "0x7a69",
    refuse: false,
    fail: false,
  };
  const transport = custom(
    {
      async request({ method, params }) {
        switch (method) {
          case "eth_chainId":
            if (state.chain === "bad")
              throw Error("https://rpc.invalid/SECRET");
            return state.chain;
          case "eth_blockNumber":
            return "0x12";
          case "eth_getBlockByNumber":
            return { number: "0x0", hash: genesis, timestamp: "0x1" };
          case "eth_getTransactionCount":
            if (params[0] === account && params[1] === "pending")
              return state.nonce;
            break;
          case "eth_getCode": {
            const addr = params[0].toLowerCase();
            if (addr === account) return "0x6000";
            if (addr === validator) return "0x6001";
            if (addr === COMPOSABLE_EXECUTOR_ADDRESS.toLowerCase())
              return state.executor;
            if (addr === COMPOSABLE_STORAGE_ADDRESS.toLowerCase())
              return composable.storage;
            break;
          }
          case "eth_call": {
            const data = params[0].data;
            if (params[0].to !== account) break;
            if (data === toFunctionSelector("accountId()"))
              return encodeAbiParameters(
                [{ type: "string" }],
                ["fixture.8286"],
              );
            if (data === toFunctionSelector("executionRoute()"))
              return route ? padHex("0x01") : zeroHash;
            if (data === toFunctionSelector("getFrameValidators()"))
              return "0x";
            if (
              data ===
                toFunctionSelector("supportsExecutionMode(bytes32)") +
                  zeroHash.slice(2) &&
              !state.single
            )
              return zeroHash;
            if (
              data.startsWith(
                toFunctionSelector("isModuleInstalled(uint256,address,bytes)"),
              ) &&
              !state.installed
            )
              return zeroHash;
            return padHex("0x01");
          }
        }
        throw Error(method);
      },
    },
    { retryCount: 0 },
  );
  const wallet = createWalletClient({ transport, account: signer });
  const host: frameModule.FrameAccountHost = {
    rpc: createPublicClient({ transport, cacheTime: 0 }),
    profiles: [
      {
        route,
        account,
        chainId: 31337,
        accountId: "fixture.8286",
        accountCodeHash: keccak256("0x6000"),
        encoding: route ? "packed" : "abi",
        defaultValidator: validator,
        validators: [
          {
            address: validator,
            codeHash: keccak256("0x6001"),
            context: "0x",
            signer: signer.address,
            validatorData: "0x1234",
          },
        ],
      },
    ],
    deployment: {
      profileId: proofFrameCandidate.id,
      specCommit: proofFrameCandidate.specCommit,
      fixtureRelease: "local-1",
      chainId: 31337n,
      genesisHash: genesis,
      fork: { name: "local", timestamp: 0n },
      verifiers: [proofFrameCandidate.provisionalVerifiers.secp256k1],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
    async rehearse(review) {
      events.push("rehearse");
      reviewed = review;
      return !state.refuse;
    },
    async provider(review) {
      events.push("sign");
      const sig = await signer.sign({ hash: review.sigHash });
      return [
        `0x0${Number.parseInt(sig.slice(-2), 16) - 27}${sig.slice(2, -2)}`,
      ];
    },
    async send(raw, review) {
      sent.push(raw);
      return review.txHash;
    },
    async wait(transactionHash) {
      return {
        transactionHash,
        payer: account,
        frames: reviewed.request.frames.map((frame, i) => {
          const status =
            state.fail && i === 4 ? 0 : state.fail && i === 5 ? 2 : 1;
          return {
            status,
            gasUsed: {
              execution:
                status === 2 ? 0n : i === 0 ? frame.limits.execution : 4000n,
              state: 0n,
            },
            logs: [],
          };
        }),
      };
    },
  };
  function run(
    body = call,
    opts = options,
    before?: (action: ModuleAction) => void,
    gate = true,
    configured = true,
  ) {
    const mod = configured ? frameModule.withFrameAccounts(host) : Frames;
    return createEvml()
      .use(mod)
      .with({
        chainId: 31337,
        transports: { 31337: transport },
        onLog: (s) => logs.push(s),
        onOutput: (s) => output.push(s),
      })
      .script(`load frames
frames:tx ${opts} (
${body}
)
print @me
print @sender`)
      .execute(wallet, {
        prepareChains: false,
        handlers: gate
          ? {
              module(action, ctx) {
                approved = structuredClone(action);
                before?.(action);
                return ctx.approveReviewed!(action);
              },
            }
          : undefined,
      });
  }
  return {
    host,
    state,
    events,
    sent,
    logs,
    output,
    run,
    description: () => approved.description,
    review: () => reviewed,
  };
}

for (const route of [0, 1] as const) {
  it(`route ${route} signs only the reviewed calls and maps every atomic outcome`, async () => {
    const f = fixture(route);
    f.state.fail = true;
    await expect(
      f.run(mixed, options + (route ? ` --validator ${validator}` : "")),
    ).rejects.toThrow(/reverted/i);
    expect(f.events).toEqual(["rehearse", "sign"]);
    const review = f.review();
    const tx = decodeProofFrameTransaction(f.sent[0]);
    expect(hashProofFrameTransaction(tx).signingPreimage).toBe(
      review.signingPreimage,
    );
    expect(tx.nonce).toBe(7n);
    expect(tx.fees).toEqual({
      maxFeeWei: 9007199254740993n,
      maxPriorityFeePerGasWei: 1n,
    });
    expect(tx.frames.map((f) => [f.mode, f.flags])).toEqual([
      [3, 0],
      [1, 3],
      [2, 0],
      [2, 4],
      [2, 4],
      [2, 0],
      [2, 0],
    ]);
    const selection = route
      ? encodePacked(["address", "bytes"], [validator, "0x1234"])
      : encodeAbiParameters(
          [{ type: "address" }, { type: "bytes" }],
          [validator, "0x1234"],
        );
    expect(tx.frames[1]).toMatchObject({
      target: null,
      data: encodeFunctionData({
        abi: parseAbi(["function verify(bytes)"]),
        functionName: "verify",
        args: [selection],
      }),
    });
    expect(tx.frames[3]).toMatchObject(
      route
        ? {
            target: account,
            valueWei: 0n,
            data: encodeFunctionData({
              abi: parseAbi(["function execute(bytes32,bytes)"]),
              functionName: "execute",
              args: [
                zeroHash,
                encodePacked(
                  ["address", "uint256", "bytes"],
                  [target, 17n, "0x"],
                ),
              ],
            }),
          }
        : { target, valueWei: 17n, data: "0x" },
    );
    const d = f.description();
    expect(d.requireReview).toBe(true);
    expect(d.steps[3].call).toEqual({ to: target, data: "0x", value: 17n });
    expect(d.steps[6].call?.data).toEqual(
      encodeFunctionData({
        abi: parseAbi(["function pair(address,address)"]),
        functionName: "pair",
        args: [account, account],
      }),
    );
    const text = JSON.stringify(d, (_, v) =>
      typeof v === "bigint" ? String(v) : v,
    );
    for (const word of [
      "fixture.8286",
      signer.address,
      validator,
      cap,
      "0x0301",
      "0x0300",
      review.txHash,
      review.sigHash,
      "secp256k1",
    ])
      expect(text).toContain(word);
    for (const [i, outcome] of [
      "rolled-back",
      "reverted",
      "skipped",
      "committed",
    ].entries())
      expect(f.logs.join("\n")).toMatch(
        new RegExp(`line ${[5, 6, 7, 9][i]}.*${outcome}`, "i"),
      );
    expect(d.steps[5].label).toMatch(/atomic/i);
  });
}
const smart = `batch !(
  exec ${target} "amount() returns (uint256)" -> [$amount]
  exec ${target} "add(uint256)" $amount
)`;
it("requires ERC-7579 single mode for protocol executor callbacks before signing", async () => {
  const f = fixture();
  f.state.single = false;
  await expect(f.run(smart)).rejects.toThrow(/ERC-7579 single/i);
  expect(f.events).toEqual([]);
});
it("permits direct protocol calls without ERC-7579 single mode", async () => {
  const f = fixture();
  f.state.single = false;
  const { executed } = await f.run(`${call}
batch !(
  send ${target} --value 0
)`);
  expect(executed).toHaveLength(1);
  const body = f.review().operations.slice(2);
  expect(body.map((op) => op.target)).toEqual([target, target]);
});
for (const route of [0, 1] as const) {
  it(`route ${route} preserves an authorized smart batch and scopes account names`, async () => {
    const f = fixture(route);
    const { executed } = await f.run(smart);
    expect(executed).toHaveLength(1);
    expect(f.output.map((s) => s.toLowerCase())).toEqual([
      signer.address.toLowerCase(),
      signer.address.toLowerCase(),
    ]);
    expect(f.description().steps[2].call?.to.toLowerCase()).toBe(
      COMPOSABLE_EXECUTOR_ADDRESS.toLowerCase(),
    );
    const text = f.description().notes.join(" ");
    for (const word of [
      "line 4",
      "line 5",
      target,
      toFunctionSelector("add(uint256)"),
      "runtime",
      "0x0201",
    ])
      expect(text).toContain(word);
    expect(f.logs.join(" ")).toMatch(/line 4.*line 5.*committed/i);
    expect(f.logs.join(" ")).toMatch(/preflight unavailable/i);
  });
}
it("keeps the configured path review-only until explicit host approval and rehearsal", async () => {
  const f = fixture();
  await expect(f.run(call, options, undefined, false)).rejects.toThrow(
    /review/i,
  );
  await expect(f.run(call, options, undefined, true, false)).rejects.toThrow(
    /profile|configured/i,
  );
  expect(f.events).toEqual([]);
  f.state.refuse = true;
  await expect(f.run()).rejects.toThrow(/rehearsal/i);
  expect(f.events).toEqual(["rehearse"]);
});
for (const extra of [
  "--max-fee-per-gas 1",
  "--mempool alt",
  `--paymaster ${target}`,
  "--gas 2",
]) {
  it(`refuses unsupported or ambiguous options ${extra}`, async () => {
    const f = fixture();
    await expect(f.run(call, `${options} ${extra}`)).rejects.toThrow();
    expect(f.events).toEqual([]);
  });
}
for (const change of [
  "nonce",
  "installed",
  "chain",
  "executor",
  "line",
  "value",
] as const) {
  it(`refuses a change to ${change} during review`, async () => {
    const f = fixture();
    await expect(
      f.run(change === "executor" ? smart : call, options, (action) => {
        if (change === "value" || change === "line")
          (action.data as { body: Record<string, unknown>[] }).body[0][change] =
            change === "value" ? 12n : 91;
        else if (change === "installed") f.state.installed = false;
        else f.state[change] = "0x01";
      }),
    ).rejects.toThrow();
    expect(f.events).toEqual([]);
  });
}
it("checks executor bytecode again after signing", async () => {
  const f = fixture();
  const sign = f.host.provider;
  f.host.provider = async (r) => {
    const proof = await sign(r);
    f.state.executor = "0x6001";
    return proof;
  };
  await expect(f.run(smart)).rejects.toThrow(/revalidation/);
  expect(f.events).toEqual(["rehearse", "sign"]);
  expect(f.sent).toEqual([]);
});
it("redacts a wallet endpoint failure before rehearsal", async () => {
  const f = fixture();
  const err = await f
    .run(call, options, () => {
      f.state.chain = "bad";
    })
    .catch((e) => e);
  expect(err.message).not.toContain("SECRET");
  expect(err.message).toMatch(/wallet/i);
  expect(f.events).toEqual([]);
});
for (const field of ["selection", "nonce"] as const) {
  it(`refuses modified ${field} even when the displayed review is intact`, async () => {
    const f = fixture();
    await expect(
      f.run(call, options, (a) => {
        const data = a.data as frameModule.ProofActionData;
        if (field === "nonce") data.nonce++;
        else data.selection.signer = target;
      }),
    ).rejects.toThrow(/review/i);
    expect(f.events).toEqual([]);
  });
}
for (const [what, body] of [
  ["verify", `frames:verify @me --approve both\n${call}`],
  ["post-verify", `${call}\nframes:post-verify (\n${call}\n)`],
  ["smart under default", `frames:default (\n${smart}\n)`],
]) {
  it(`refuses ${what} on the proof route`, async () => {
    const f = fixture();
    await expect(f.run(body)).rejects.toThrow(/verify|default/i);
    expect(f.events).toEqual([]);
  });
}
it("counts a lone SENDER linked by a preceding DEFAULT as atomic", async () => {
  const f = fixture(1);
  await f.run(`batch (
 frames:default (
   ${call}
 )
 ${call}
)`);
  expect(f.description().notes.join(" ")).toContain("0x0200");
  expect(
    f
      .review()
      .request.frames.slice(2)
      .map(({ mode, target, flags }) => [mode, target, flags]),
  ).toEqual([
    [0, target, 4],
    [2, account, 0],
  ]);
});
it("requires an explicit fee budget for a configured account", async () => {
  const f = fixture();
  await expect(f.run(call, `--account ${account}`)).rejects.toThrow(
    /--max-fee/,
  );
  expect(f.events).toEqual([]);
});
it("rejects a wrong genesis before the host rehearses or signs", async () => {
  const f = fixture();
  f.host.deployment.genesisHash = padHex("0x01");
  await expect(f.run()).rejects.toThrow(/genesis/i);
  expect(f.events).toEqual([]);
});
it("resolves an explicit validator on a packed account with no enumerable default", async () => {
  const f = fixture(1);
  const [profile] = f.host.profiles;
  delete profile.defaultValidator;
  await expect(f.run()).rejects.toThrow(/ambiguous/i);
  await expect(f.run(call, `${options} --validator ${target}`)).rejects.toThrow(
    /profile/i,
  );
  expect(f.events).toEqual([]);
  await f.run(call, `${options} --validator ${validator}`);
  expect(f.sent).toHaveLength(1);
});
it("rechecks nonce during rehearsal and after signing", async () => {
  for (const stage of ["rehearse", "provider"] as const) {
    const f = fixture();
    const invoke = f.host[stage];
    Object.assign(f.host, {
      [stage]: async (review: ProofFrameReview) => {
        const result = await invoke(review);
        f.state.nonce = "0x8";
        return result;
      },
    });
    await expect(f.run()).rejects.toThrow(/revalidation/);
    expect(f.events).toEqual(
      stage === "rehearse" ? ["rehearse"] : ["rehearse", "sign"],
    );
    expect(f.sent).toEqual([]);
  }
});
it("retries dropped bytes only and reports a successful signed preflight", async () => {
  const f = fixture();
  f.host.maxRetries = 1;
  const wait = f.host.wait;
  f.host.wait = async (hash) => (f.sent.length === 1 ? "dropped" : wait(hash));
  f.host.preflight = async () => true;
  await f.run();
  expect(f.events).toEqual(["rehearse", "sign"]);
  expect(f.sent).toEqual([expect.any(String), f.sent[0]]);
  expect(f.logs.join(" ")).toMatch(/preflight passed/i);
});
it("cannot shadow a configured account with a duplicate legacy option", async () => {
  const f = fixture();
  await expect(
    f.run(call, `--account ${target} --account ${account} --gas 50000`),
  ).rejects.toThrow(/duplicate/i);
  expect(f.events).toEqual([]);
});
for (const [option, unit] of [
  ["--max-fee", "total fee cap in wei"],
  ["--max-priority-fee-per-gas", "priority cap in wei per gas"],
  ["--gas", "gas limit"],
]) {
  it(`explains the units of a fractional ${option}`, async () => {
    const f = fixture();
    const invalid = options.replace(
      new RegExp(`${option} [0-9]+`),
      `${option} 0.5`,
    );
    await expect(f.run(call, invalid)).rejects.toThrow(
      new RegExp(`${option}.*${unit}`),
    );
    expect(f.events).toEqual([]);
  });
}

it("refuses a third-party pin claiming leanSPHINCS before review", async () => {
  const f = fixture();
  const key = padHex("0xff", { size: 36 });
  const [profile] = f.host.profiles;
  f.host.profiles = [
    {
      ...profile,
      validators: [
        {
          ...profile.validators[0],
          scheme: "leanSPHINCS",
          signer: key,
          validatorData: "0x",
        },
      ],
    },
  ];
  f.host.deployment.verifiers = [
    proofFrameCandidate.provisionalVerifiers.leanSPHINCS,
  ];
  f.host.leanSphincsPublicKey = () => key;
  f.host.verifyLeanSphincs = async () => false;
  await expect(f.run()).rejects.toThrow(/reference validator/i);
  expect(f.events).toEqual([]);
});

for (const [name, opts, reason] of [
  ["missing account", options.replace(`--account ${account}`, ""), /--account/],
  ["missing gas", options.replace("--gas 500000", ""), /--gas/],
  ["missing total cap", options.replace(`--max-fee ${cap}`, ""), /--max-fee/],
  [
    "missing priority cap",
    options.replace("--max-priority-fee-per-gas 1", ""),
    /--max-priority/,
  ],
  ["oversized gas", options.replace("500000", String(1n << 64n)), /--gas/],
  ["oversized cap", options.replace(cap, String(1n << 256n)), /--max-fee/],
  ["unknown account", options.replace(account, target), /profile/],
  [
    "negative state gas",
    `${options} --state-gas -1`,
    /--state-gas.*non-negative/,
  ],
  [
    "fractional state gas",
    `${options} --state-gas 1.5`,
    /--state-gas.*integer/,
  ],
  ["fractional cap", options.replace(cap, "0.5"), /--max-fee/],
  ["fractional priority", options.replace(/ 1$/, " 0.5"), /--max-priority/],
  [
    "obsolete paymaster data",
    `${options} --paymaster-data 0xab`,
    /paymaster-data/,
  ],
] as const) {
  it(`rejects ${name} before evaluating the block`, async () => {
    const f = fixture();
    await expect(f.run(`print 42\n${call}`, opts)).rejects.toThrow(reason);
    expect(f.output).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.sent).toEqual([]);
  });
}

it("requires a unique profile on the current chain before interpreting calls", async () => {
  const f = fixture();
  const profile = f.host.profiles[0];
  for (const profiles of [[{ ...profile, chainId: 1 }], [profile, profile]]) {
    f.host.profiles = profiles;
    await expect(f.run(`print 42\n${call}`)).rejects.toThrow(/profile/);
    expect(f.output).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.sent).toEqual([]);
  }
});

it("overrides the call gas and applies the block's state gas to ordinary and default frames", async () => {
  const f = fixture();
  await f.run(
    `${call} --gas 77000
frames:default (
 ${call}
)`,
    `${options} --state-gas 9000`,
  );
  expect(
    f
      .review()
      .request.frames.slice(2)
      .map(({ mode, limits }) => [mode, limits]),
  ).toEqual([
    [2, { execution: 77000n, state: 9000n }],
    [0, { execution: 500000n, state: 9000n }],
  ]);
});

it("does not review or submit an empty block", async () => {
  const f = fixture();
  const { executed } = await f.run("");
  expect(executed).toEqual([]);
  expect(f.events).toEqual([]);
  expect(f.sent).toEqual([]);
});
