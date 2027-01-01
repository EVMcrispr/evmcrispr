import "../../setup";
import { beforeAll, describe, it } from "bun:test";
import { type Action, isWalletAction } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  expect,
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import {
  boxListener,
  describeCommand,
  evml,
  Interpreter,
  progressOf,
  withoutBlocks,
} from "@evmcrispr/test-utils/evml";
import { installSelectorMock } from "@evmcrispr/test-utils/onchain";
import type { WalletClient } from "viem";
import {
  decodeFunctionData,
  encodeAbiParameters,
  hashDomain,
  maxUint256,
  parseAbi,
  parseAbiParameters,
  recoverTypedDataAddress,
  serializeSignature,
  toFunctionSelector,
  toHex,
} from "viem";
import { gnosis } from "viem/chains";
import { GNO, SDAI, SOME_ADDRESS, WXDAI } from "../../fixtures";

const PERMIT_ABI = parseAbi([
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
]);

describeCommand("permit", {
  describeName:
    "Token > commands > permit <amount> <token> for <spender> [--deadline <ts>]",
  module: "token",
  preamble: "load token",
  errorCases: [
    {
      name: "should fail when no execution context is available",
      script: `token:permit 100e18 ${GNO} for ${SOME_ADDRESS}`,
      error: "requires an execution context with wallet access",
    },
  ],
});

describe("Token > commands > permit > with wallet", () => {
  let walletClient: WalletClient;

  beforeAll(() => {
    walletClient = getWalletClients()[0];
  });

  /** Interpreter wired to a wallet that answers eth_signTypedData_v4,
   *  capturing the typed data the command asked to sign. */
  function createRunner(signer = walletClient.account!) {
    const account = walletClient.account!;
    const evm = new Interpreter(evml.registry, {
      account: account.address,
      transports: getTransports(),
    });
    evm.switchChainId(gnosis.id);

    let typedData: any;
    const actionCallback = async (action: Action) => {
      if (isWalletAction(action) && action.method === "eth_signTypedData_v4") {
        typedData = JSON.parse(action.params[1]);
        return walletClient.signTypedData({
          account: signer,
          domain: typedData.domain,
          types: { Permit: typedData.types.Permit },
          primaryType: "Permit",
          message: {
            ...typedData.message,
            value: BigInt(typedData.message.value),
            nonce: BigInt(typedData.message.nonce),
            deadline: BigInt(typedData.message.deadline),
          },
        });
      }
      // Transaction actions are inspected via interpret()'s return value
      return undefined;
    };

    return { account, evm, actionCallback, getTypedData: () => typedData };
  }

  for (const [amount, deadline, reason] of [
    ["-1", "", "uint256"],
    [String(maxUint256 + 1n), "", "uint256"],
    ["1", "--deadline -1", "uint256"],
    ["1", `--deadline ${maxUint256 + 1n}`, "uint256"],
    ["1", "--deadline 1", "passed"],
  ] as const) {
    it(`refuses an unusable permit before signing (${amount} ${deadline})`, async () => {
      const { evm, actionCallback, getTypedData } = createRunner();
      const message = await evm
        .interpret(
          `load token\ntoken:permit ${amount} ${GNO} for ${SOME_ADDRESS} ${deadline}`,
          actionCallback,
        )
        .then(
          () => "",
          (e) => e.message,
        );
      expect(getTypedData()).to.equal(undefined);
      expect(message).to.include(reason);
    });
  }

  it("does not submit a signature from a different wallet account", async () => {
    const { evm, actionCallback } = createRunner(
      getWalletClients()[1].account!,
    );
    let submitted = false;
    const message = await evm
      .interpret(
        `load token\ntoken:permit 1 ${GNO} for ${SOME_ADDRESS}`,
        async (action) => {
          if (!isWalletAction(action)) submitted = true;
          return actionCallback(action);
        },
      )
      .then(
        () => "",
        (e) => e.message,
      );
    expect(submitted).to.equal(false);
    expect(message).to.include("signature");
  });

  it("is one box: the signature, then the transaction", async () => {
    const { account, actionCallback } = createRunner();
    const boxes: Entry[] = [];
    const evm = new Interpreter(evml.registry, {
      account: account.address,
      transports: getTransports(),
      onEntry: boxListener((box) => boxes.push(box)),
    });
    evm.switchChainId(gnosis.id);
    await evm.interpret(
      `load token\ntoken:permit 100e18 ${GNO} for ${SOME_ADDRESS}`,
      async (action) => {
        if (!isWalletAction(action)) return { status: "success" };
        return actionCallback(action);
      },
    );
    expect(new Set(boxes.map((box) => box.id)).size).to.eq(1);
    expect(boxes[0].title).to.eq(`Permit 100 GNO to ${SOME_ADDRESS}`);
    const details = boxes.map((box) => [
      withoutBlocks(box.detail),
      progressOf(box)[0],
    ]);
    expect(details).to.deep.include([
      `Signature: Waiting for wallet…\n\nToken \`${GNO}\``,
      0,
    ]);
    expect(details).to.deep.include(["Waiting for wallet…", 1]);
    expect(boxes.at(-1)).to.deep.include({
      state: "done",
      detail: "Permitted",
    });
    expect(progressOf(boxes.at(-1)!)).to.eql([2, 2]);
  });

  it("should encode a valid permit call for an EIP-2612 token exposing version()", async () => {
    const { account, evm, actionCallback, getTypedData } = createRunner();
    const expiry = (await getPublicClient().getBlock()).timestamp + 86400n;

    const actions = await evm.interpret(
      `load token
token:permit 100e18 ${GNO} for ${SOME_ADDRESS} --deadline ${expiry}`,
      actionCallback,
    );

    expect(actions).to.have.length(1);
    const action = actions[0] as { to: string; data: `0x${string}` };
    expect(action.to).to.equal(GNO);

    const typedData = getTypedData();
    expect(typedData.domain).to.eql({
      name: "Gnosis Token on xDai",
      version: "1",
      chainId: 100,
      verifyingContract: GNO,
    });

    const { functionName, args } = decodeFunctionData({
      abi: PERMIT_ABI,
      data: action.data,
    });
    expect(functionName).to.equal("permit");
    const [owner, spender, value, deadline, v, r, s] = args;
    expect(owner).to.equal(account.address);
    expect(spender).to.equal(SOME_ADDRESS);
    expect(value).to.equal(100000000000000000000n);
    expect(deadline).to.equal(expiry);

    // The v/r/s encoded on-chain must recover to the connected account
    const recovered = await recoverTypedDataAddress({
      domain: typedData.domain,
      types: { Permit: typedData.types.Permit },
      primaryType: "Permit",
      message: {
        ...typedData.message,
        value: BigInt(typedData.message.value),
        nonce: BigInt(typedData.message.nonce),
        deadline: BigInt(typedData.message.deadline),
      },
      signature: serializeSignature({ r, s, v: BigInt(v) }),
    });
    expect(recovered).to.equal(account.address);
  });

  /** A token whose own signing domain names `contract` on `chainId`. */
  async function tokenSigningFor(
    token: `0x${string}`,
    contract: `0x${string}`,
    chainId: bigint,
    nonce = 0n,
  ) {
    const domain = {
      name: "Gnosis Token on xDai",
      version: "1",
      chainId,
      verifyingContract: contract,
    } as const;
    const word = (value: bigint) => toHex(value, { size: 32 });
    await installSelectorMock(getPublicClient(), token, [
      { selector: toFunctionSelector("nonces(address)"), data: word(nonce) },
      {
        selector: toFunctionSelector("DOMAIN_SEPARATOR()"),
        data: hashDomain({
          domain,
          types: {
            EIP712Domain: [
              { name: "name", type: "string" },
              { name: "version", type: "string" },
              { name: "chainId", type: "uint256" },
              { name: "verifyingContract", type: "address" },
            ],
          },
        }),
      },
      {
        selector: toFunctionSelector("eip712Domain()"),
        data: encodeAbiParameters(
          parseAbiParameters(
            "bytes1, string, string, uint256, address, bytes32, uint256[]",
          ),
          ["0x0f", domain.name, "1", chainId, contract, word(0n), []],
        ),
      },
    ]);
  }

  const FAKE = "0x00000000000000000000000000000000000F4Ce1";
  it("does not submit a permit which expired while signing", async () => {
    const client = getPublicClient();
    const deadline = (await client.getBlock()).timestamp + 120n;
    const { evm, actionCallback } = createRunner();
    let submitted = false;
    const error = await evm
      .interpret(
        `load token\ntoken:permit 1 ${GNO} for ${SOME_ADDRESS} --deadline ${deadline}`,
        async (action) => {
          if (isWalletAction(action)) {
            await client.request({
              method: "evm_setNextBlockTimestamp" as any,
              params: [Number(deadline + 1n)] as any,
            });
            await client.request({ method: "evm_mine" as any });
          } else submitted = true;
          return actionCallback(action);
        },
      )
      .then(
        () => "",
        (e) => e.message,
      );
    expect(submitted).to.equal(false);
    expect(error).to.include("deadline");
  });

  it("stops if another permit used the nonce during the wallet prompt", async () => {
    await tokenSigningFor(FAKE, FAKE, 100n);
    const { evm, actionCallback } = createRunner();
    let submitted = false;
    const error = await evm
      .interpret(
        `load token\ntoken:permit 1 ${FAKE} for ${SOME_ADDRESS}`,
        async (action) => {
          if (isWalletAction(action)) {
            await tokenSigningFor(FAKE, FAKE, 100n, 1n);
            await getPublicClient().request({ method: "evm_mine" as any });
          } else submitted = true;
          return actionCallback(action);
        },
      )
      .then(
        () => "",
        (e) => e.message,
      );
    expect(submitted).to.equal(false);
    expect(error).to.include("nonce changed");
  });
  for (const [what, contract, chainId, says] of [
    ["another contract", GNO, 100n, `is of ${GNO} on Gnosis`],
    ["another chain", FAKE, 1n, `is of ${FAKE} on Ethereum`],
  ] as const)
    it(`refuses a token that names ${what} as its signing domain`, async () => {
      await tokenSigningFor(FAKE, contract, chainId);
      const { evm, actionCallback, getTypedData } = createRunner();
      const refused = await evm
        .interpret(
          `load token\ntoken:permit 100e18 ${FAKE} for ${SOME_ADDRESS}`,
          actionCallback,
        )
        .catch((err) => String(err.message));
      expect(refused).to.include(says);
      expect(refused).to.include("the permit was not signed");
      expect(getTypedData()).to.equal(undefined);
    });

  it("signs for a token that names itself on this chain", async () => {
    await tokenSigningFor(FAKE, FAKE, 100n);
    const { evm, actionCallback, getTypedData } = createRunner();
    await evm.interpret(
      `load token\ntoken:permit 100e18 ${FAKE} for ${SOME_ADDRESS}`,
      actionCallback,
    );
    expect(getTypedData().domain.verifyingContract).to.equal(FAKE);
  });

  it("should default the deadline to max uint256", async () => {
    const { evm, actionCallback } = createRunner();

    const actions = await evm.interpret(
      `load token
token:permit 100e18 ${GNO} for ${SOME_ADDRESS}`,
      actionCallback,
    );

    const { args } = decodeFunctionData({
      abi: PERMIT_ABI,
      data: (actions[0] as { data: `0x${string}` }).data,
    });
    expect(args[3]).to.equal(maxUint256);
  });

  it("should resolve the domain through eip712Domain() (EIP-5267)", async () => {
    const { evm, actionCallback, getTypedData } = createRunner();

    const actions = await evm.interpret(
      `load token
token:permit 100e18 ${SDAI} for ${SOME_ADDRESS}`,
      actionCallback,
    );

    expect(actions).to.have.length(1);
    const typedData = getTypedData();
    expect(typedData.domain).to.eql({
      name: "Savings xDAI",
      version: "1",
      chainId: 100,
      verifyingContract: SDAI,
    });
  });

  it("should reject tokens without EIP-2612 support", async () => {
    const { evm, actionCallback } = createRunner();

    let error: Error | undefined;
    try {
      await evm.interpret(
        `load token
token:permit 100e18 ${WXDAI} for ${SOME_ADDRESS}`,
        actionCallback,
      );
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message ?? "").to.include("does not support EIP-2612");
  });
});
