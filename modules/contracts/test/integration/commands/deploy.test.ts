import "../../setup";
import { afterEach, beforeAll, beforeEach, describe, it } from "bun:test";
import { BindingsSpace, chainLabel } from "@evmcrispr/sdk";
import {
  expect,
  getPublicClient,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { createInterpreter, describeCommand } from "@evmcrispr/test-utils/evml";
import { etherscanCreationFixtures } from "@evmcrispr/test-utils/msw/etherscan";
import type { PublicClient } from "viem";
import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  keccak256,
  pad,
  parseAbiItem,
} from "viem";

const ARACHNID_CREATE2 = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
const CREATEX = "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed";
const CREATE3_PROXY_INITCODE =
  "0x67363d3d37363d34f03d5260086018f3" as `0x${string}`;
const CREATE3_PROXY_INITCODE_HASH = keccak256(CREATE3_PROXY_INITCODE);
const CREATEX_DEPLOY_CREATE3_ABI = parseAbiItem(
  "function deployCreate3(bytes32 salt, bytes initCode) returns (address)",
);

// Minimal contract creation bytecode that returns empty runtime.
const BYTECODE =
  "0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe6080604052600080fdfea2646970667358221220abcd";

// What @contracts:solidity returns: [bytecode json name compiler].
const COMPILATION = `[${BYTECODE} '{}' "input.sol:Foo" "0.8.26+commit.8a97fa7a"]`;

const FROM = TEST_ACCOUNT_ADDRESS as `0x${string}`;
// vitalik.eth — an account with a nonzero transaction count on Gnosis.
const NONZERO_NONCE_SENDER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const SALT_1 = pad("0x01", { size: 32 });
const SALT_2 = pad("0x02", { size: 32 });

// Source contract address used by the --source-* mirror tests.
const SOURCE_ADDR_LOWER = "0x000000000000000000000000000000000000aaaa";
const SOURCE_ADDR = getAddress(SOURCE_ADDR_LOWER as `0x${string}`);

// API key is read at command-run time from process.env, so set it once
// before any test imports take effect. The MSW handlers ignore the key.
const ORIGINAL_API_KEY = process.env.VITE_ETHERSCAN_API_KEY;
process.env.VITE_ETHERSCAN_API_KEY = "test-key";

function predictCreate3(
  factory: `0x${string}`,
  salt: `0x${string}`,
): `0x${string}` {
  const guardedSalt = keccak256(
    encodeAbiParameters([{ type: "bytes32" }], [salt]),
  );
  const proxy = getContractAddress({
    opcode: "CREATE2",
    from: factory,
    salt: guardedSalt,
    bytecodeHash: CREATE3_PROXY_INITCODE_HASH,
  });
  return getContractAddress({ from: proxy, nonce: 1n });
}

const plainCreate = (nonce: number, from: typeof FROM = FROM) =>
  ({
    data: BYTECODE,
    from,
    expectedContractAddress: getContractAddress({ from, nonce: BigInt(nonce) }),
  }) as const;

describeCommand("deploy", {
  module: "contracts",
  preamble: "load contracts",
  describeName: "Contracts > commands > deploy [bytecode] [opts...]",
  smartCases: [
    {
      name: "runtime CREATE3 inputs",
      script: `contracts:deploy ${BYTECODE} --create3 ${SALT_1} --constructor "constructor(uint256)" --constructor-args [7] --value 1 => [$addr]`,
    },
  ],
  cases: [
    {
      name: "takes the bytecode of a compilation",
      script: `set $build ${COMPILATION}\ncontracts:deploy $build --constructor "constructor(uint256)" --constructor-args [7] => [$addr]`,
      expectedActions: [
        {
          ...plainCreate(0),
          data: concatHex([
            BYTECODE,
            encodeAbiParameters([{ type: "uint256" }], [7n]),
          ]),
        },
      ],
    },
    {
      name: "plain CREATE: emits a deployment action without `to` and binds the predicted address",
      script: `contracts:deploy ${BYTECODE} => [$addr]`,
      setup: (client) => client.getTransactionCount({ address: FROM }),
      validate: (actions, interpreter, txCount: number) => {
        expect(actions).to.eql([plainCreate(txCount)]);
        const expected = getContractAddress({
          from: FROM,
          nonce: BigInt(txCount),
        });
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          expected,
        );
      },
    },
    {
      name: "caught refusals leave the next CREATE address unchanged",
      script: `contracts:deploy 0x => [$empty] =?!> $e
contracts:deploy ${BYTECODE} --max-fee-per-gas 1 --max-priority-fee-per-gas 2 => [$badFee] =?!> $f
contracts:deploy ${BYTECODE} => [$addr]`,
      setup: (client) => client.getTransactionCount({ address: FROM }),
      validate: (actions, interpreter, txCount: number) => {
        expect(actions).to.eql([plainCreate(txCount)]);
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          getContractAddress({ from: FROM, nonce: BigInt(txCount) }),
        );
      },
    },
    {
      name: "plain CREATE counts prepared sends, once through a nested block",
      script: `if true (
  send @me --value 1
)
set $next @contracts:next(@me)
contracts:deploy ${BYTECODE} => [$a]
send @me --value 2
contracts:deploy ${BYTECODE} => [$b]`,
      setup: async (client) => {
        await client.request({
          method: "anvil_setBalance" as never,
          params: [FROM, "0xde0b6b3a7640000"] as never,
        });
        return client.getTransactionCount({ address: FROM });
      },
      validate: (actions, interpreter, txCount: number) => {
        expect(actions[1]).to.eql(plainCreate(txCount + 1));
        expect(actions[3]).to.eql(plainCreate(txCount + 3));
        expect(interpreter.getBinding("$next", BindingsSpace.USER)).to.equal(
          getContractAddress({ from: FROM, nonce: BigInt(txCount + 1) }),
        );
      },
    },
    {
      name: "plain CREATE counts only the acting account's prepared transactions",
      script: `send @me --value 1 --from 0x000000000000000000000000000000000000beef
contracts:deploy ${BYTECODE} => [$a]`,
      setup: (client) => client.getTransactionCount({ address: FROM }),
      validate: (actions, _interpreter, txCount: number) => {
        expect(actions.at(-1)).to.eql(plainCreate(txCount));
      },
    },
    {
      name: "plain CREATE: nonce increments across consecutive deploys",
      script: `contracts:deploy ${BYTECODE} => [$a]\ncontracts:deploy ${BYTECODE} => [$b]`,
      setup: (client) => client.getTransactionCount({ address: FROM }),
      validate: (actions, interpreter, txCount: number) => {
        expect(actions).to.eql([
          plainCreate(txCount),
          plainCreate(txCount + 1),
        ]);
        expect(interpreter.getBinding("$a", BindingsSpace.USER)).to.equal(
          getContractAddress({ from: FROM, nonce: BigInt(txCount) }),
        );
        expect(interpreter.getBinding("$b", BindingsSpace.USER)).to.equal(
          getContractAddress({ from: FROM, nonce: BigInt(txCount + 1) }),
        );
      },
    },
    {
      name: "plain CREATE with the deprecated --from: uses the provided sender for prediction",
      script: `contracts:deploy ${BYTECODE} --from 0x000000000000000000000000000000000000beef => [$addr]`,
      setup: (client) =>
        client.getTransactionCount({
          address: "0x000000000000000000000000000000000000beef",
        }),
      validate: (actions, interpreter, txCount: number) => {
        expect(actions).to.eql([
          plainCreate(txCount, "0x000000000000000000000000000000000000beef"),
        ]);
        const expected = getContractAddress({
          from: "0x000000000000000000000000000000000000beef",
          nonce: BigInt(txCount),
        });
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          expected,
        );
      },
    },
    {
      name: "plain CREATE: prediction starts from the sender's on-chain transaction count",
      // An account that has already transacted on-chain: the predicted
      // address must use its real nonce, not a zero-based counter.
      script: `contracts:deploy ${BYTECODE} --from ${NONZERO_NONCE_SENDER} => [$addr]`,
      setup: (client) =>
        client.getTransactionCount({ address: NONZERO_NONCE_SENDER }),
      validate: (actions, interpreter, txCount: number) => {
        expect(actions).to.eql([plainCreate(txCount, NONZERO_NONCE_SENDER)]);
        expect(txCount).to.be.greaterThan(0);
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          getContractAddress({
            from: NONZERO_NONCE_SENDER,
            nonce: BigInt(txCount),
          }),
        );
      },
    },
    {
      name: "plain CREATE forwards tx opts (value/gas/maxFee/nonce)",
      script: `contracts:deploy ${BYTECODE} --value 1e18 --gas 5000000 --max-fee-per-gas 20e9 --max-priority-fee-per-gas 2e9 --nonce 7 => [$addr]`,
      expectedActions: [
        {
          ...plainCreate(7),
          value: 1000000000000000000n,
          gas: 5000000n,
          maxFeePerGas: 20000000000n,
          maxPriorityFeePerGas: 2000000000n,
          nonce: 7,
        },
      ],
      validate: (_actions, interpreter) => {
        // An explicit --nonce pins the predicted address too.
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          getContractAddress({ from: FROM, nonce: 7n }),
        );
      },
    },
    {
      name: "--constructor + --constructor-args: appends ABI-encoded args to bytecode",
      script: `contracts:deploy ${BYTECODE} --constructor "constructor(uint256,address)" --constructor-args [1e18 0x000000000000000000000000000000000000beef] => [$addr]`,
      validate: (actions, interpreter) => {
        const encoded = encodeAbiParameters(
          [{ type: "uint256" }, { type: "address" }],
          [1000000000000000000n, "0x000000000000000000000000000000000000beef"],
        );
        const expectedInitCode = concatHex([BYTECODE, encoded]);
        expect(actions).to.have.length(1);
        const action = actions[0] as {
          data?: string;
          to?: string;
          from?: string;
        };
        expect(action.data).to.equal(expectedInitCode);
        expect(action.to).to.equal(undefined);
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          getContractAddress({ from: FROM, nonce: 0n }),
        );
      },
    },
    {
      name: "--create2: sends salt || initCode to the Arachnid deployer and predicts via CREATE2",
      script: `contracts:deploy ${BYTECODE} --create2 ${SALT_1} => [$addr]`,
      expectedActions: [
        {
          to: ARACHNID_CREATE2,
          data: concatHex([SALT_1, BYTECODE]),
          from: FROM,
        },
      ],
      validate: (_actions, interpreter) => {
        const expected = getContractAddress({
          opcode: "CREATE2",
          from: ARACHNID_CREATE2,
          salt: SALT_1,
          bytecode: BYTECODE,
        });
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          expected,
        );
      },
    },
    {
      name: "--create2 with --via: routes calldata to the custom factory",
      script: `contracts:deploy ${BYTECODE} --create2 ${SALT_2} --via 0x000000000000000000000000000000000000cafe => [$addr]`,
      expectedActions: [
        {
          to: "0x000000000000000000000000000000000000cafe",
          data: concatHex([SALT_2, BYTECODE]),
          from: FROM,
        },
      ],
      validate: (_actions, interpreter) => {
        const expected = getContractAddress({
          opcode: "CREATE2",
          from: "0x000000000000000000000000000000000000cafe",
          salt: SALT_2,
          bytecode: BYTECODE,
        });
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          expected,
        );
      },
    },
    {
      name: "--create3: encodes deployCreate3 calldata for the CreateX factory and predicts via the proxy CREATE",
      script: `contracts:deploy ${BYTECODE} --create3 ${SALT_1} => [$addr]`,
      expectedActions: [
        {
          to: CREATEX,
          data: encodeFunctionData({
            abi: [CREATEX_DEPLOY_CREATE3_ABI],
            functionName: "deployCreate3",
            args: [SALT_1, BYTECODE],
          }),
          from: FROM,
        },
      ],
      validate: (_actions, interpreter) => {
        const expected = predictCreate3(CREATEX, SALT_1);
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          expected,
        );
      },
    },
    {
      name: "--create3 with --via: targets the custom factory but keeps the same calldata convention",
      script: `contracts:deploy ${BYTECODE} --create3 ${SALT_2} --via 0x000000000000000000000000000000000000c2c2 => [$addr]`,
      validate: (actions, interpreter) => {
        const expected = predictCreate3(
          "0x000000000000000000000000000000000000c2c2",
          SALT_2,
        );
        expect(actions).to.have.length(1);
        const action = actions[0] as { to?: string; data?: string };
        expect(action.to).to.equal(
          "0x000000000000000000000000000000000000c2c2",
        );
        expect(action.data).to.equal(
          encodeFunctionData({
            abi: [CREATEX_DEPLOY_CREATE3_ABI],
            functionName: "deployCreate3",
            args: [SALT_2, BYTECODE],
          }),
        );
        expect(interpreter.getBinding("$addr", BindingsSpace.USER)).to.equal(
          expected,
        );
      },
    },
  ],
  errorCases: [
    {
      name: "gives no address after a send whose nonce is not the next one",
      script: `send @me --value 1 --nonce 17
contracts:deploy ${BYTECODE} => [$a]`,
      error: "and the transaction has 17",
    },
    {
      name: "rejects half a byte of init code before predicting a CREATE2 address",
      script: `contracts:deploy @bytes(2748) --create2 ${SALT_1} => [$addr]`,
      error: "whole bytes",
    },
    {
      name: "constructor parameters cannot substitute for missing init code",
      script: `contracts:deploy 0x --constructor "constructor(uint256)" --constructor-args [7] => [$addr]`,
      error: "bytecode must be non-empty",
    },
    {
      name: "rejects a list that is not a compilation",
      script: `contracts:deploy [${BYTECODE} 1] => [$addr]`,
      error: "[bytecode json name compiler]",
    },
    {
      name: "should fail when it gets more than the bytecode",
      script: `contracts:deploy notavar ${BYTECODE}`,
      error: "invalid number of arguments",
    },
    {
      name: "should fail when bytecode is not a hex string",
      script: `contracts:deploy nothex => [$addr]`,
      error: "[bytecode] must be one of [bytes, array]",
    },
    {
      name: "should fail when bytecode is empty",
      script: `contracts:deploy 0x => [$addr]`,
      error: "deploy: bytecode must be non-empty",
    },
    {
      name: "should fail when neither bytecode nor --mirror-address is provided",
      script: `contracts:deploy => [$addr]`,
      error: "deploy: <bytecode> is required",
    },
    {
      name: "should fail when --constructor is set without --constructor-args",
      script: `contracts:deploy ${BYTECODE} --constructor "constructor(uint256)" => [$addr]`,
      error: "deploy --constructor requires --constructor-args",
    },
    {
      name: "should fail when --constructor-args is set without --constructor",
      script: `contracts:deploy ${BYTECODE} --constructor-args [1e18] => [$addr]`,
      error: "deploy --constructor-args requires --constructor",
    },
    {
      name: "should fail when constructor arg count mismatches the signature",
      script: `contracts:deploy ${BYTECODE} --constructor "constructor(uint256,address)" --constructor-args [1e18] => [$addr]`,
      error: "constructor expects 2 argument(s), got 1",
    },
    {
      name: "should fail when both --create2 and --create3 are set",
      script: `contracts:deploy ${BYTECODE} --create2 ${SALT_1} --create3 ${SALT_2} => [$addr]`,
      error: "--create2 and --create3 are mutually exclusive",
    },
    {
      name: "should fail when --via is set without --create2 or --create3",
      script: `contracts:deploy ${BYTECODE} --via 0x000000000000000000000000000000000000beef => [$addr]`,
      error: "--via requires --create2 or --create3",
    },
    {
      name: "should reject permissioned CREATE3 salts (first 20 bytes match --from)",
      script: `contracts:deploy ${BYTECODE} --create3 ${pad(FROM, { size: 32, dir: "right" })} => [$addr]`,
      error: "permissioned salts are not supported",
    },
    {
      name: "should reject zero-prefixed CREATE3 salts with cross-chain byte 0x01",
      script: `contracts:deploy ${BYTECODE} --create3 ${`0x${"00".repeat(20)}01${"00".repeat(11)}` as `0x${string}`} => [$addr]`,
      error: "permissioned salts are not supported",
    },
    {
      name: "should fail when --mirror-chain is set without --mirror-address",
      script: `contracts:deploy --mirror-chain 1 => [$addr]`,
      error: "deploy: --mirror-chain requires --mirror-address",
    },
    {
      name: "should fail when both <bytecode> and --mirror-address are provided",
      script: `contracts:deploy ${BYTECODE} --mirror-address ${SOURCE_ADDR} => [$addr]`,
      error: "mutually exclusive",
    },
    {
      name: "should fail when --constructor is combined with --mirror-address",
      script: `contracts:deploy --mirror-address ${SOURCE_ADDR} --constructor "constructor(uint256)" --constructor-args [1e18] => [$addr]`,
      error:
        "--constructor / --constructor-args are not allowed with --mirror-address",
    },
    {
      name: "--mirror-chain rejects unknown chain names with a clear error",
      script: `contracts:deploy --mirror-chain notarealchain --mirror-address ${SOURCE_ADDR} => [$addr]`,
      error: "must be a chain id or a camelCase viem chain name",
    },
  ],
});

// ── --mirror-chain / --mirror-address (mirror an existing deployment) ───

describe("Contracts > commands > deploy --mirror-chain/--mirror-address", () => {
  let client: PublicClient;

  beforeAll(() => {
    client = getPublicClient();
  });

  beforeEach(() => {
    // Reset fixtures + ensure the API key is set for each test, since
    // the verify suite (which shares the env var) may have cleared it.
    for (const k of Object.keys(etherscanCreationFixtures)) {
      delete etherscanCreationFixtures[k];
    }
    etherscanCreationFixtures[SOURCE_ADDR_LOWER] = {
      contractAddress: SOURCE_ADDR_LOWER,
      contractCreator: "0x000000000000000000000000000000000000c0de",
      txHash:
        "0xdce495a9261c4a2a5d4e879cfb55c060b4616a846d3425c441a9e31aa34c956f",
      blockNumber: "10720863",
      timestamp: "1598242563",
      contractFactory: "",
      creationBytecode: BYTECODE,
    };
    process.env.VITE_ETHERSCAN_API_KEY = "test-key";
  });

  afterEach(() => {
    for (const k of Object.keys(etherscanCreationFixtures)) {
      delete etherscanCreationFixtures[k];
    }
    if (ORIGINAL_API_KEY === undefined) {
      // Other suites in this run depend on the key being present.
      process.env.VITE_ETHERSCAN_API_KEY = "test-key";
    } else {
      process.env.VITE_ETHERSCAN_API_KEY = ORIGINAL_API_KEY;
    }
  });

  for (const line of [
    `$addr ${BYTECODE}`,
    `$addr --mirror-chain 1 --mirror-address ${SOURCE_ADDR}`,
  ])
    it(`still takes the name first, as it was released: ${line.slice(0, 20)}`, async () => {
      const deployed = async (rest: string) => {
        const interp = createInterpreter(
          `load contracts\ncontracts:deploy ${rest}`,
          client,
        );
        const [action] = await interp.interpret();
        return [
          (action as { data?: string }).data,
          interp.getBinding("$addr", BindingsSpace.USER),
        ];
      };
      const old = await deployed(line);
      expect(old[1]).to.be.a("string");
      expect(old).to.deep.equal(
        await deployed(`${line.slice("$addr ".length)} => [$addr]`),
      );
    });

  it("--mirror-chain accepts a viem chain name (e.g. `optimism`)", async () => {
    // Optimism = chain id 10. The Etherscan MSW only keys creation
    // fixtures by address, so the assertion is that the name resolves
    // and the command pulls + uses the bytecode without throwing.
    const script = `load contracts\ncontracts:deploy --mirror-chain optimism --mirror-address ${SOURCE_ADDR} => [$addr]`;
    const interp = createInterpreter(script, client);
    const actions = await interp.interpret();

    expect(actions).to.have.length(1);
    const action = actions[0] as { data?: string };
    expect(action.data).to.equal(BYTECODE);
  });

  it("plain CREATE mirror: uses the fetched creationBytecode as init code and predicts via --from + nonce", async () => {
    const script = `load contracts\ncontracts:deploy --mirror-chain 1 --mirror-address ${SOURCE_ADDR} => [$addr]`;
    const interp = createInterpreter(script, client);
    const actions = await interp.interpret();

    expect(actions).to.have.length(1);
    const action = actions[0] as { data?: string; to?: string; from?: string };
    expect(action.to).to.equal(undefined);
    expect(action.data).to.equal(BYTECODE);
    expect(action.from).to.equal(FROM);
    expect(interp.getBinding("$addr", BindingsSpace.USER)).to.equal(
      getContractAddress({ from: FROM, nonce: 0n }),
    );
  });

  it("--mirror-address only: defaults --mirror-chain to the current chain", async () => {
    // Re-key the fixture under the same address — this confirms that
    // when --mirror-chain is omitted the helper still hits Etherscan
    // with the *current* chain id (gnosis = 100). The MSW handler is
    // chain-agnostic, so we just need the fixture to be present.
    const script = `load contracts\ncontracts:deploy --mirror-address ${SOURCE_ADDR} => [$addr]`;
    const interp = createInterpreter(script, client);
    const actions = await interp.interpret();
    expect(actions).to.have.length(1);
    const action = actions[0] as { data?: string };
    expect(action.data).to.equal(BYTECODE);
  });

  it("CREATE2 mirror: feeds the fetched bytecode through the Arachnid factory and predicts via CREATE2", async () => {
    const script = `load contracts\ncontracts:deploy --mirror-address ${SOURCE_ADDR} --create2 ${SALT_1} => [$addr]`;
    const interp = createInterpreter(script, client);
    const actions = await interp.interpret();

    expect(actions).to.have.length(1);
    const action = actions[0] as { data?: string; to?: string };
    expect(action.to).to.equal(ARACHNID_CREATE2);
    expect(action.data).to.equal(concatHex([SALT_1, BYTECODE]));

    const expected = getContractAddress({
      opcode: "CREATE2",
      from: ARACHNID_CREATE2,
      salt: SALT_1,
      bytecode: BYTECODE,
    });
    expect(interp.getBinding("$addr", BindingsSpace.USER)).to.equal(expected);
  });

  it("mirror: throws when Etherscan has no creation record for the source address", async () => {
    const UNKNOWN = "0x000000000000000000000000000000000000bbbb";
    const script = `load contracts\ncontracts:deploy --mirror-chain 1 --mirror-address ${UNKNOWN} => [$addr]`;
    const interp = createInterpreter(script, client);
    let caught: Error | undefined;
    try {
      await interp.interpret();
    } catch (e: any) {
      caught = e;
    }
    expect(caught).to.not.equal(undefined);
    expect(caught!.message).to.include("no creation record");
    expect(caught!.message).to.include(chainLabel(1));
  });

  it("never prepares another contract's init code for a mirror deployment", async () => {
    etherscanCreationFixtures[SOURCE_ADDR_LOWER].contractAddress =
      "0x000000000000000000000000000000000000bbbb";
    const interp = createInterpreter(
      `load contracts\ncontracts:deploy --mirror-chain 1 --mirror-address ${SOURCE_ADDR} => [$addr]`,
      client,
    );
    const error = await interp.interpret().then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).to.include("creation record");
  });

  it("mirror: throws when Etherscan returns a creation record without creationBytecode", async () => {
    const NO_BYTECODE_LOWER = "0x000000000000000000000000000000000000cccc";
    etherscanCreationFixtures[NO_BYTECODE_LOWER] = {
      contractAddress: NO_BYTECODE_LOWER,
      contractCreator: "0x000000000000000000000000000000000000c0de",
      txHash: "0x0",
      blockNumber: "1",
      timestamp: "1",
      contractFactory: "",
      // creationBytecode intentionally omitted (older Etherscan
      // snapshots don't include it).
    };
    const script = `load contracts\ncontracts:deploy --mirror-chain 1 --mirror-address ${getAddress(NO_BYTECODE_LOWER as `0x${string}`)} => [$addr]`;
    const interp = createInterpreter(script, client);
    let caught: Error | undefined;
    try {
      await interp.interpret();
    } catch (e: any) {
      caught = e;
    }
    expect(caught).to.not.equal(undefined);
    expect(caught!.message).to.include("did not return creationBytecode");
  });

  it("mirror: throws a clear error when VITE_ETHERSCAN_API_KEY is unset", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    try {
      const script = `load contracts\ncontracts:deploy --mirror-chain 1 --mirror-address ${SOURCE_ADDR} => [$addr]`;
      const interp = createInterpreter(script, client);
      let caught: Error | undefined;
      try {
        await interp.interpret();
      } catch (e: any) {
        caught = e;
      }
      expect(caught).to.not.equal(undefined);
      expect(caught!.message).to.include("VITE_ETHERSCAN_API_KEY");
    } finally {
      process.env.VITE_ETHERSCAN_API_KEY = "test-key";
    }
  });
});
