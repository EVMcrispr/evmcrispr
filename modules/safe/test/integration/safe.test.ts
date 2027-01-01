import "../setup";
import { beforeAll, describe, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import {
  BindingsSpace,
  isTransactionAction,
  isWalletAction,
  truncateAddress,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  expect,
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import {
  boxListener,
  evml,
  Interpreter,
  progressOf,
} from "@evmcrispr/test-utils/evml";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import {
  concatHex,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  hashMessage,
  keccak256,
  parseAbi,
  sliceHex,
  toHex,
  zeroAddress,
} from "viem";
import { gnosis } from "viem/chains";
import {
  COMPATIBILITY_FALLBACK_HANDLER,
  DELAY_MASTERCOPIES,
  MODULE_PROXY_FACTORY,
  ROLES_MASTERCOPIES,
  SAFE_L2_SINGLETON,
  SAFE_MIGRATION,
  SAFE_PROXY_FACTORY,
  SCOPE_GUARD_MASTERCOPIES,
} from "../../src/addresses";
import type { SafeTx } from "../../src/utils";
import {
  encodeSetUp,
  getSafeTxHashes,
  getSafeTxTypedData,
  pickDeployedMastercopy,
  predictZodiacModuleAddress,
} from "../../src/utils";
import { safeInitializer } from "../../src/utils/deployment";
import { followTiming } from "../../src/utils/follow";
import { serviceState } from "../fixtures/msw-handlers";

const factoryAbi = parseAbi([
  "function proxyCreationCode() pure returns (bytes)",
]);

const safeAbi = parseAbi([
  "function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function isModuleEnabled(address module) view returns (bool)",
  "function changeThreshold(uint256 _threshold)",
  "function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)",
  "function domainSeparator() view returns (bytes32)",
  "function getMessageHash(bytes message) view returns (bytes32)",
  "function approveHash(bytes32 hashToApprove)",
]);

const delayAbi = parseAbi(["function txCooldown() view returns (uint256)"]);

describe("Safe > integration", () => {
  let client: PublicClient;
  let wallets: WalletClient[];
  let ownerA: Address;
  let ownerB: Address;
  let ownerC: Address;
  let ownerD: Address;
  let safe: Address;
  let delay: Address;
  const deploySalt = BigInt(Date.now());

  // Proposal boxes hold a real run until the Safe executes the proposal:
  // tests that only propose stop following once the script ends.
  const run = async (
    script: string,
    account?: Address,
    {
      onBox,
      follow = false,
    }: { onBox?: (s: Entry) => void; follow?: boolean } = {},
  ) => {
    const logs: string[] = [];
    const evm = new Interpreter(evml.registry, {
      account: account ?? ownerA,
      transports: getTransports(),
      onLog: (message: string) => logs.push(message),
      onEntry: onBox && boxListener(onBox),
      follow,
    });
    evm.switchChainId(gnosis.id);

    const actionCallback = async (action: Action) => {
      if (isTransactionAction(action)) {
        const from = action.from ?? account ?? ownerA;
        const wallet = wallets.find(
          (w) => w.account!.address.toLowerCase() === from.toLowerCase(),
        )!;
        const hash = await wallet.sendTransaction({
          account: wallet.account!,
          chain: gnosis,
          to: action.to,
          data: action.data,
          value: action.value,
          gas: 2_000_000n,
        });
        return client.waitForTransactionReceipt({ hash });
      }
      if (isWalletAction(action) && action.method === "eth_signTypedData_v4") {
        const [signer, json] = action.params as [Address, string];
        const typedData = JSON.parse(json);
        const wallet = wallets.find(
          (w) => w.account!.address.toLowerCase() === signer.toLowerCase(),
        )!;
        const m = typedData.message;
        if (typedData.primaryType === "Delegate")
          return (wallet.account as any).signTypedData({
            domain: typedData.domain,
            types: { Delegate: typedData.types.Delegate },
            primaryType: "Delegate",
            message: { ...m, totp: BigInt(m.totp) },
          });
        if (typedData.primaryType === "SafeMessage")
          return (wallet.account as any).signTypedData({
            domain: {
              chainId: BigInt(typedData.domain.chainId),
              verifyingContract: typedData.domain.verifyingContract,
            },
            types: { SafeMessage: typedData.types.SafeMessage },
            primaryType: "SafeMessage",
            message: m,
          });
        return (wallet.account as any).signTypedData({
          domain: {
            chainId: BigInt(typedData.domain.chainId),
            verifyingContract: typedData.domain.verifyingContract,
          },
          types: { SafeTx: typedData.types.SafeTx },
          primaryType: "SafeTx",
          message: {
            ...m,
            value: BigInt(m.value),
            operation: Number(m.operation),
            safeTxGas: BigInt(m.safeTxGas),
            baseGas: BigInt(m.baseGas),
            gasPrice: BigInt(m.gasPrice),
            nonce: BigInt(m.nonce),
          },
        });
      }
      throw new Error(`Unexpected action: ${JSON.stringify(action)}`);
    };

    await evm.interpret(script, actionCallback);
    return Object.assign(evm, { logs });
  };

  const getOwners = () =>
    client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getOwners",
    });
  const getThreshold = () =>
    client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getThreshold",
    });

  // Real v1.4.1 Safes from the canonical v1.4.1 factory on the fork.
  const factory141: Address = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
  const l2Singleton141: Address = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
  const handler141: Address = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";
  const createAbi = parseAbi([
    "function createProxyWithNonce(address,bytes,uint256) returns (address)",
  ]);
  const deploy141 = async (handler: Address, salt: bigint) => {
    const args = [
      l2Singleton141,
      safeInitializer([ownerA], 1n, handler),
      salt,
    ] as const;
    const { result } = await client.simulateContract({
      address: factory141,
      abi: createAbi,
      functionName: "createProxyWithNonce",
      args,
      account: ownerA,
    });
    await client.waitForTransactionReceipt({
      hash: await wallets[0].writeContract({
        address: factory141,
        abi: createAbi,
        functionName: "createProxyWithNonce",
        args,
        account: wallets[0].account!,
        chain: gnosis,
      }),
    });
    return result;
  };

  beforeAll(() => {
    followTiming.every = 200;
    client = getPublicClient();
    wallets = getWalletClients();
    [ownerA, ownerB, ownerC, ownerD] = wallets.map(
      (w) => w.account!.address,
    ) as Address[];
  });

  it("deploys a new Safe at a deterministic address", async () => {
    // Predict the address independently from the command's implementation:
    // the plain singleton with a SafeToL2Setup delegatecall, as Safe{Wallet}
    // creates Safes (canonical v1.5.0 addresses from safe-deployments).
    const plainSingleton: Address =
      "0xFf51A5898e281Db6DfC7855790607438dF2ca44b";
    const toL2Setup: Address = "0x900C7589200010D6C6eCaaE5B06EBe653bc2D82a";
    const initializer = encodeFunctionData({
      abi: safeAbi,
      functionName: "setup",
      args: [
        [ownerA],
        1n,
        toL2Setup,
        encodeFunctionData({
          abi: parseAbi(["function setupToL2(address l2Singleton)"]),
          args: [SAFE_L2_SINGLETON],
        }),
        COMPATIBILITY_FALLBACK_HANDLER,
        zeroAddress,
        0n,
        zeroAddress,
      ],
    });
    const creationCode = await client.readContract({
      address: SAFE_PROXY_FACTORY,
      abi: factoryAbi,
      functionName: "proxyCreationCode",
    });
    safe = getContractAddress({
      opcode: "CREATE2",
      from: SAFE_PROXY_FACTORY,
      salt: keccak256(
        concatHex([keccak256(initializer), toHex(deploySalt, { size: 32 })]),
      ),
      bytecode: concatHex([
        creationCode,
        toHex(BigInt(plainSingleton), { size: 32 }),
      ]),
    });

    await run(`load safe\nsafe:new ${ownerA} --salt ${deploySalt}`);

    expect(await client.getCode({ address: safe })).to.not.be.undefined;
    expect(await getOwners()).to.eql([ownerA]);
    expect(await getThreshold()).to.equal(1n);
    // Gnosis is not chain 1, so SafeToL2Setup moved it to the L2 singleton.
    expect(
      getAddress(
        sliceHex(
          (await client.getStorageAt({
            address: safe,
            slot: toHex(0n, { size: 32 }),
          })) as Hex,
          12,
          32,
        ),
      ),
    ).to.equal(SAFE_L2_SINGLETON);
  });

  it("executes a single-action block through execTransaction", async () => {
    await run(
      `load safe\nsafe:execute ${safe} (\n  safe:add-owner ${ownerB}\n) --allow-new-owners ${ownerB}`,
    );

    expect(await getOwners()).to.eql([ownerB, ownerA]);
    expect(await getThreshold()).to.equal(1n);
  });

  it("does not round a Delay cooldown or expiration into a disabled limit", async () => {
    const target = await deploy141(handler141, deploySalt + 301n);
    for (const [args, label] of [
      ["@num(1 / 2)", "<cooldown>"],
      ["3600 @num(-1 / 2)", "[expiration]"],
    ]) {
      const error = await run(
        `load safe\nsafe:propose-offline ${target} (\n  safe:install-delay ${args}\n) => [$tx]`,
      ).then(
        () => "",
        (e: Error) => e.message,
      );
      expect(error).to.include(`${label} must not round to zero`);
    }
  });

  it("executes a multi-action block via MultiSendCallOnly and installs a Delay modifier", async () => {
    const initializer = encodeSetUp(
      "address owner, address avatar, address target, uint256 cooldown, uint256 expiration",
      [safe, safe, safe, 3600n, 0n],
    );
    const mastercopy = await pickDeployedMastercopy(
      client,
      DELAY_MASTERCOPIES,
      "Delay modifier",
    );
    delay = predictZodiacModuleAddress(mastercopy, initializer, 0n);

    await run(
      `load safe\nsafe:execute ${safe} (\n  safe:add-owner ${ownerC}\n  safe:install-delay 3600\n) --allow-new-owners ${ownerC} --allow-new-modules ${delay}`,
    );

    expect(await getOwners()).to.eql([ownerC, ownerB, ownerA]);
    expect(await client.getCode({ address: delay })).to.not.be.undefined;
    expect(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "isModuleEnabled",
        args: [delay],
      }),
    ).to.be.true;
    expect(
      await client.readContract({
        address: delay,
        abi: delayAbi,
        functionName: "txCooldown",
      }),
    ).to.equal(3600n);
  });

  it("swaps an owner", async () => {
    await run(
      `load safe\nsafe:execute ${safe} (\n  safe:swap-owner ${ownerC} for ${ownerD}\n) --allow-new-owners ${ownerD} --allow-removed-owners ${ownerC}`,
    );

    expect(await getOwners()).to.eql([ownerD, ownerB, ownerA]);
  });

  it("removes an owner", async () => {
    await run(
      `load safe\nsafe:execute ${safe} (\n  safe:remove-owner ${ownerD}\n) --allow-removed-owners ${ownerD}`,
    );

    expect(await getOwners()).to.eql([ownerB, ownerA]);
  });

  it("disables a module", async () => {
    await run(
      `load safe\nsafe:execute ${safe} (\n  safe:disable-module ${delay}\n)`,
    );

    expect(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "isModuleEnabled",
        args: [delay],
      }),
    ).to.be.false;
  });

  it("reads Safe state through helpers", async () => {
    const evm = await run(
      [
        "load safe",
        `set $owners @safe:owners(${safe})`,
        `set $threshold @safe:threshold(${safe})`,
        `set $isOwner @safe:isOwner(${ownerB} ${safe})`,
        `set $isNotOwner @safe:isOwner(${ownerD} ${safe})`,
        `set $modules @safe:modules(${safe})`,
        `set $guard @safe:guard(${safe})`,
      ].join("\n"),
    );

    const { USER } = BindingsSpace;
    expect(evm.getBinding("$owners", USER)).to.eql([ownerB, ownerA]);
    expect(String(evm.getBinding("$threshold", USER))).to.equal("1");
    expect(evm.getBinding("$isOwner", USER)).to.be.true;
    expect(evm.getBinding("$isNotOwner", USER)).to.be.false;
    expect(evm.getBinding("$modules", USER)).to.eql([]);
    expect(evm.getBinding("$guard", USER)).to.equal(zeroAddress);
  });

  it("proposes a transaction to the Safe Transaction Service", async () => {
    serviceState.reset();

    const evm = await run(
      `load safe\nsafe:propose ${safe} (\n  exec ${safe} changeThreshold(uint256) 2\n) --allow-change-threshold-to 2`,
    );

    expect(serviceState.proposals.length).to.equal(1);
    const proposal = serviceState.proposals[0];

    const expectedData = encodeFunctionData({
      abi: safeAbi,
      functionName: "changeThreshold",
      args: [2n],
    });
    const nonce = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    const expectedHash = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [
        safe,
        0n,
        expectedData,
        0,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        nonce,
      ],
    });

    expect(proposal.safe).to.equal(safe);
    expect(proposal.to).to.equal(safe);
    expect(proposal.data).to.equal(expectedData);
    expect(proposal.operation).to.equal(0);
    expect(proposal.nonce).to.equal(nonce.toString());
    expect(proposal.contractTransactionHash).to.equal(expectedHash);
    expect(proposal.sender).to.equal(ownerA);
    expect(proposal.origin).to.equal("evmcrispr");
    // The owner's 65-byte ECDSA signature: its confirmation.
    expect(proposal.signature.length).to.equal(2 + 65 * 2);

    // The proposal box shows it, with the hashes the wallet shows.
    expect(evm.logs.some((l) => l.startsWith("Safe transaction ("))).to.be
      .false;
    expect(
      evm.logs.some(
        (l) =>
          l.startsWith(`Safe transaction ${expectedHash}: Waiting`) &&
          l.includes("Domain hash"),
      ),
    ).to.be.true;
  });

  const waitFor = async (condition: () => boolean, timeout = 30_000) => {
    const start = Date.now();
    while (!condition()) {
      if (Date.now() - start > timeout) throw new Error("timed out waiting");
      await Bun.sleep(50);
    }
  };
  const proposalBox = (snapshots: Entry[]) =>
    snapshots.filter((s) => s.title.startsWith("Safe transaction ")).at(-1);
  const proposeFollowing = (snapshots: Entry[]) =>
    run(
      `load safe\nsafe:propose ${safe} (\n  safe:change-threshold 1\n) --allow-change-threshold-to 1`,
      undefined,
      { onBox: (s) => snapshots.push(s), follow: true },
    );

  it("follows a proposal until the Safe executes it", async () => {
    serviceState.reset();
    serviceState.serveProposals = true;
    const snapshots: Entry[] = [];
    const proposing = proposeFollowing(snapshots);
    await waitFor(
      () => proposalBox(snapshots)?.detail?.includes("confirmations") ?? false,
    );
    expect(proposalBox(snapshots)!.detail).to.match(
      /^1\/1 confirmations, nonce \d+$/,
    );
    expect(proposalBox(snapshots)!.amount).to.eql({ done: 1, total: 1 });
    // Signing it and following it are one box.
    expect(new Set(snapshots.map((s) => s.id)).size).to.equal(1);
    expect(proposalBox(snapshots)!.links?.Queue).to.include(safe);
    const { contractTransactionHash } = serviceState.proposals.at(-1);
    expect(proposalBox(snapshots)!.title).to.include(contractTransactionHash);
    await run(`load safe\nsafe:execute ${safe} ${contractTransactionHash}`);
    await proposing;
    expect(proposalBox(snapshots)!.state).to.equal("done");
    expect(proposalBox(snapshots)!.detail!.startsWith("Executed in ")).to.be
      .true;
  }, 120000);

  it("marks a proposal replaced when another transaction takes its nonce", async () => {
    serviceState.reset();
    serviceState.serveProposals = true;
    const snapshots: Entry[] = [];
    const proposing = proposeFollowing(snapshots);
    await waitFor(
      () => proposalBox(snapshots)?.detail?.includes("confirmations") ?? false,
    );
    const nonce = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    // A different transaction executes directly at the same nonce.
    await run(
      `load safe\nsafe:execute ${safe} (\n  exec ${safe} changeThreshold(uint256) 1\n  exec ${safe} changeThreshold(uint256) 1\n) --allow-change-threshold-to 1`,
    );
    await proposing;
    expect(proposalBox(snapshots)).to.include({
      state: "failed",
      detail: `Replaced by another transaction at nonce ${nonce}`,
    });
    serviceState.reset();
  }, 120000);

  it("executes a fully-confirmed queued transaction by hash", async () => {
    // Raise the threshold to 2 so direct block execution is rejected...
    await run(
      `load safe\nsafe:execute ${safe} (\n  safe:change-threshold 2\n) --allow-change-threshold-to 2`,
    );
    expect(await getThreshold()).to.equal(2n);

    const execError = await run(
      `load safe\nsafe:execute ${safe} (\n  safe:remove-guard\n)`,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(execError?.message)).to.include(
      "safe:confirm or safe:confirm-offline",
    );

    // ...then queue a changeThreshold(1) on the mocked service, confirmed
    // by both owners, and execute it by hash.
    const data = encodeFunctionData({
      abi: safeAbi,
      functionName: "changeThreshold",
      args: [1n],
    });
    const nonce = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    const tx: SafeTx = {
      to: safe,
      value: 0n,
      data,
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
    };
    const safeTxHash = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [
        tx.to,
        tx.value,
        tx.data,
        tx.operation,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        nonce,
      ],
    });

    const typedData = getSafeTxTypedData(gnosis.id, safe, tx);
    const sign = (i: number) =>
      (wallets[i].account as any).signTypedData({
        domain: typedData.domain,
        types: { SafeTx: typedData.types.SafeTx },
        primaryType: "SafeTx",
        message: typedData.message,
      });

    // Deliberately unsorted to exercise ascending-owner signature packing
    serviceState.transactions.set(safeTxHash.toLowerCase(), {
      safe,
      to: tx.to,
      value: "0",
      data,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: nonce.toString(),
      safeTxHash,
      confirmationsRequired: 2,
      isExecuted: false,
      confirmations: [
        { owner: ownerB, signature: await sign(1) },
        { owner: ownerA, signature: await sign(0) },
      ],
    });

    await run(
      `load safe\nsafe:execute ${safe} ${safeTxHash} --allow-change-threshold-to 1`,
    );

    expect(await getThreshold()).to.equal(1n);
  });

  // Seed a queued transaction on the mocked service whose stored safeTxHash
  // is computed on-chain (or overridden, to simulate a tampered service).
  const seedQueuedTx = async (
    overrides: Partial<SafeTx> = {},
    storedHash?: `0x${string}`,
  ) => {
    const nonce = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    const tx: SafeTx = {
      to: safe,
      value: 0n,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "changeThreshold",
        args: [2n],
      }),
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
      ...overrides,
    };
    const safeTxHash =
      storedHash ??
      (await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [
          tx.to,
          tx.value,
          tx.data,
          tx.operation,
          tx.safeTxGas,
          tx.baseGas,
          tx.gasPrice,
          tx.gasToken,
          tx.refundReceiver,
          tx.nonce,
        ],
      }));
    serviceState.transactions.set(safeTxHash.toLowerCase(), {
      safe,
      to: tx.to,
      value: tx.value.toString(),
      data: tx.data,
      operation: tx.operation,
      safeTxGas: tx.safeTxGas.toString(),
      baseGas: tx.baseGas.toString(),
      gasPrice: tx.gasPrice.toString(),
      gasToken: tx.gasToken,
      refundReceiver: tx.refundReceiver,
      nonce: tx.nonce.toString(),
      safeTxHash,
      confirmationsRequired: 1,
      isExecuted: false,
      confirmations: [],
    });
    return { tx, safeTxHash, nonce };
  };

  const verify = async (target: string, extra = "") => {
    const evm = await run(
      `load safe\nset $r @safe:verify(${safe} ${target}${extra})`,
    );
    return JSON.parse(evm.getBinding("$r", BindingsSpace.USER) as string);
  };

  it("verifies a queued transaction by nonce and by hash", async () => {
    serviceState.reset();
    const { safeTxHash, nonce } = await seedQueuedTx();

    const byNonce = await verify(String(nonce));
    const domainSeparator = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "domainSeparator",
    });
    expect(byNonce.hashes.domainHash).to.equal(domainSeparator);
    expect(byNonce.hashes.safeTxHash).to.equal(safeTxHash);
    // The reported hashes recompose into the safeTxHash per EIP-712.
    expect(
      keccak256(
        concatHex([
          "0x1901",
          byNonce.hashes.domainHash,
          byNonce.hashes.messageHash,
        ]),
      ),
    ).to.equal(safeTxHash);
    // The fixture changes the threshold: safe:confirm would demand the flag.
    // The fixture raises the threshold: safe:confirm would demand it.
    expect(byNonce.findings.map((f: { check: string }) => f.check)).to.eql([
      "threshold",
    ]);
    expect(byNonce.verdict).to.equal("blocked");
    expect(byNonce.requires).to.eql(["--allow-change-threshold-to 2"]);
    expect(byNonce.competing).to.eql([]);

    const byHash = await verify(safeTxHash);
    expect(byHash.hashes.safeTxHash).to.equal(safeTxHash);
  });

  it("warns about other trusted transactions queued at the same nonce", async () => {
    serviceState.reset();
    const { safeTxHash, nonce } = await seedQueuedTx();
    const threshold = (n: bigint) =>
      encodeFunctionData({
        abi: safeAbi,
        functionName: "changeThreshold",
        args: [n],
      });
    const { safeTxHash: rival } = await seedQueuedTx({ data: threshold(1n) });
    const { safeTxHash: spam } = await seedQueuedTx({ data: threshold(3n) });
    // Anyone can push an unsigned proposal: it must not count.
    serviceState.transactions.get(spam.toLowerCase()).trusted = false;

    const report = await verify(safeTxHash);
    expect(report.competing).to.eql([rival]);
    expect(report.requires).to.eql([
      "--allow-change-threshold-to 2",
      "--allow-competing true",
    ]);
    // A nonce names one transaction; with rivals queued it is ambiguous.
    const ambiguous = await verify(String(nonce)).then(
      () => null,
      (err) => err,
    );
    expect(String(ambiguous?.message)).to.include(
      `2 transactions are queued at nonce ${nonce}`,
    );
    expect(String(ambiguous?.message)).to.include(rival);

    // An owner's proposal is its confirmation: over an occupied nonce it is
    // refused until --allow-competing names the rivals as reviewed.
    const propose = `load safe\nsafe:propose ${safe} (\n  exec ${safe} changeThreshold(uint256) 1\n) --nonce ${nonce} --allow-change-threshold-to 1`;
    const refused = await run(propose).then(
      () => "",
      (err) => String(err?.message),
    );
    expect(refused).to.include(`queued at nonce ${nonce}`);
    expect(refused).to.include("--allow-competing true");
    await run(`${propose} --allow-competing true`);
    expect(serviceState.proposals.at(-1).nonce).to.equal(String(nonce));
  });

  it("refuses to confirm untrusted delegatecalls unless the target is allowed", async () => {
    serviceState.reset();
    const { nonce, safeTxHash } = await seedQueuedTx({ operation: 1 });

    const report = await verify(String(nonce));
    expect(report.findings[0]).to.deep.include({
      check: "delegatecall",
      allow: "allow-delegate-call-to",
    });
    const refused = await run(
      `load safe\nsafe:confirm ${safe} ${safeTxHash}`,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(refused?.message)).to.include("safe:confirm refused");
    expect(String(refused?.message)).to.include(
      `--allow-delegate-call-to ${safe}`,
    );
  });

  it("rejects service data that does not hash to the reported safeTxHash", async () => {
    serviceState.reset();
    // Store the tx under the hash of a *different* payload, as a tampered
    // service would.
    const honest = encodeFunctionData({
      abi: safeAbi,
      functionName: "changeThreshold",
      args: [2n],
    });
    const nonce = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    const honestHash = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [safe, 0n, honest, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, nonce],
    });
    await seedQueuedTx(
      {
        data: encodeFunctionData({
          abi: safeAbi,
          functionName: "changeThreshold",
          args: [3n],
        }),
      },
      honestHash,
    );

    const verifyError = await verify(String(nonce)).then(
      () => null,
      (err) => err,
    );
    expect(String(verifyError?.message)).to.include("safeTxHash mismatch");

    const execError = await run(
      `load safe\nsafe:execute ${safe} ${honestHash}`,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(execError?.message)).to.include("safeTxHash mismatch");
  });

  it("collects portable owner signatures and executes a two-owner Safe without the service", async () => {
    serviceState.reset();
    const deployed = await run(
      `load safe\nsafe:new ${ownerA} ${ownerB} --threshold 2 --salt ${deploySalt + 2n}`,
    );
    const localSafe = deployed.logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
    const jsonFrom = (result: { logs: string[] }) =>
      result.logs.find((l) => l.startsWith('{"chainId"'))!;
    const prepared = jsonFrom(
      await run(
        `load safe\nsafe:propose-offline ${localSafe} (\n  safe:change-threshold 1\n) => [$tx]`,
        ownerC,
      ),
    );
    const first = jsonFrom(
      await run(
        `load safe\nsafe:confirm-offline ${localSafe} ${JSON.stringify(prepared)} --allow-change-threshold-to 1 => [$tx]`,
        ownerA,
      ),
    );
    const second = jsonFrom(
      await run(
        `load safe\nsafe:confirm-offline ${localSafe} ${JSON.stringify(first)} --allow-change-threshold-to 1 => [$tx]`,
        ownerB,
      ),
    );
    const exported = JSON.parse(second);
    const tx = exported.tx;
    const onChainHash = await client.readContract({
      address: localSafe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [
        tx.to,
        BigInt(tx.value),
        tx.data,
        tx.operation,
        BigInt(tx.safeTxGas),
        BigInt(tx.baseGas),
        BigInt(tx.gasPrice),
        tx.gasToken,
        tx.refundReceiver,
        BigInt(tx.nonce),
      ],
    });
    expect(exported.safeTxHash).to.equal(onChainHash);
    const verified = await run(
      `load safe\nset $r @safe:verify(${localSafe} ${JSON.stringify(second)})`,
    );
    const report = JSON.parse(
      verified.getBinding("$r", BindingsSpace.USER) as string,
    );
    expect(report.hashes.safeTxHash).to.equal(onChainHash);
    expect(report.readiness).to.equal("ready");
    expect(serviceState.proposals).to.have.lengthOf(0);
    // Anyone can post locally signed JSON to the queue: the first owner
    // signature proposes, the rest become confirmations — no wallet prompt.
    const proposal = `load safe\nsafe:propose ${localSafe} ${JSON.stringify(second)}`;
    const dry = new Interpreter(evml.registry, {
      chainId: gnosis.id,
      account: ownerD,
      transports: getTransports(),
    });
    const error = await dry.interpret(proposal).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(serviceState.proposals).to.have.length(0);
    expect(serviceState.confirmations).to.have.length(0);
    expect(error).to.include("dry run");
    await run(proposal, ownerD);
    expect(serviceState.proposals).to.have.length(1);
    expect(serviceState.proposals[0].contractTransactionHash).to.equal(
      onChainHash,
    );
    expect([ownerA, ownerB]).to.include(serviceState.proposals[0].sender);
    expect(serviceState.confirmations).to.eql([
      {
        safeTxHash: onChainHash.toLowerCase(),
        signature: exported.signatures.find(
          (sig: string) => sig !== serviceState.proposals[0].signature,
        ),
      },
    ]);
    await run(
      `load safe\nsafe:execute ${localSafe} ${JSON.stringify(second)} --allow-change-threshold-to 1`,
    );
    expect(
      await client.readContract({
        address: localSafe,
        abi: safeAbi,
        functionName: "getThreshold",
      }),
    ).to.equal(1n);
    expect(
      await client.readContract({
        address: localSafe,
        abi: safeAbi,
        functionName: "nonce",
      }),
    ).to.equal(1n);
    // Execution never touched the service: only the explicit propose did.
    expect(serviceState.proposals).to.have.lengthOf(1);
  });

  const deployTwoOfTwo = async (salt: bigint) => {
    const deployed = await run(
      `load safe\nsafe:new ${ownerA} ${ownerB} --threshold 2 --salt ${salt}`,
    );
    return deployed.logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
  };
  const thresholdOf = (address: Address) =>
    client.readContract({
      address,
      abi: safeAbi,
      functionName: "getThreshold",
    });

  it("lets the executing owner complete the last confirmation of a queued transaction", async () => {
    serviceState.reset();
    const localSafe = await deployTwoOfTwo(deploySalt + 3n);
    const tx: SafeTx = {
      to: localSafe,
      value: 0n,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "changeThreshold",
        args: [1n],
      }),
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: 0n,
    };
    const typedData = getSafeTxTypedData(gnosis.id, localSafe, tx);
    const safeTxHash = await client.readContract({
      address: localSafe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [
        tx.to,
        tx.value,
        tx.data,
        tx.operation,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        0n,
      ],
    });
    serviceState.transactions.set(safeTxHash.toLowerCase(), {
      safe: localSafe,
      to: tx.to,
      value: "0",
      data: tx.data,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
      safeTxHash,
      confirmationsRequired: 2,
      isExecuted: false,
      confirmations: [
        {
          owner: ownerB,
          signature: await (wallets[1].account as any).signTypedData({
            domain: typedData.domain,
            types: { SafeTx: typedData.types.SafeTx },
            primaryType: "SafeTx",
            message: typedData.message,
          }),
        },
      ],
    });

    // A non-owner cannot fill the gap...
    const error = await run(
      `load safe\nsafe:execute ${localSafe} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerC,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(error?.message)).to.include(
      "1 of 2 required owner signatures",
    );

    // ...but owner A approves by sending execTransaction itself.
    await run(
      `load safe\nsafe:execute ${localSafe} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerA,
    );
    expect(await thresholdOf(localSafe)).to.equal(1n);
  });

  it("flow 4: executes with on-chain confirmations only, never touching the service", async () => {
    serviceState.reset();
    const localSafe = await deployTwoOfTwo(deploySalt + 4n);
    const block = `(\n  safe:change-threshold 1\n)`;
    const prepare = `safe:propose-offline ${localSafe} ${block} => [$tx]`;

    // Owner B confirms on-chain; a second confirmation is a no-op.
    await run(
      `load safe\n${prepare}\nsafe:confirm-onchain ${localSafe} $tx --allow-change-threshold-to 1`,
      ownerB,
    );
    const again = await run(
      `load safe\n${prepare}\nsafe:confirm-onchain ${localSafe} $tx --allow-change-threshold-to 1`,
      ownerB,
    );
    expect(again.logs.join("\n")).to.include("already confirmed");

    // A non-owner can neither approve nor complete the threshold.
    const notOwner = await run(
      `load safe\n${prepare}\nsafe:confirm-onchain ${localSafe} $tx --allow-change-threshold-to 1`,
      ownerC,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(notOwner?.message)).to.include("is not an owner");
    const short = await run(
      `load safe\nsafe:execute ${localSafe} ${block}`,
      ownerC,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(short?.message)).to.include("1 of 2");

    // Owner A executes: B's approval plus A's own pre-validated signature.
    await run(
      `load safe\nsafe:execute ${localSafe} ${block} --allow-change-threshold-to 1`,
      ownerA,
    );
    expect(await thresholdOf(localSafe)).to.equal(1n);
    expect(serviceState.proposals).to.have.lengthOf(0);
  });

  it("flow 6: an owner Safe confirms on-chain, queued or executed directly", async () => {
    const ownerSafeLogs = await run(
      `load safe\nsafe:new ${ownerA} --salt ${deploySalt + 5n}`,
    );
    const ownerSafe = ownerSafeLogs.logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
    const parentLogs = await run(
      `load safe\nsafe:new ${ownerB} ${ownerSafe} --threshold 2 --salt ${deploySalt + 6n}`,
    );
    const parent = parentLogs.logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
    const block = `(\n  safe:change-threshold 1\n)`;

    const prepare = `safe:propose-offline ${parent} ${block} => [$tx]`;

    // Flow 6a: the owner Safe's confirmation, queued on its own service queue.
    serviceState.reset();
    const queued = await run(
      `load safe\n${prepare}\nsafe:propose ${ownerSafe} (\n  safe:confirm-onchain ${parent} $tx --allow-change-threshold-to 1\n) --allow-change-threshold-to 1`,
      ownerA,
    );
    const parentTx = JSON.parse(
      queued.getBinding("$tx", BindingsSpace.USER) as string,
    );
    expect(serviceState.proposals).to.have.lengthOf(1);
    expect(serviceState.proposals[0].safe).to.equal(ownerSafe);
    expect(serviceState.proposals[0].to).to.equal(parent);
    expect(serviceState.proposals[0].data).to.equal(
      encodeFunctionData({
        abi: safeAbi,
        functionName: "approveHash",
        args: [parentTx.safeTxHash],
      }),
    );

    // Flow 6b: ownerA confirms on-chain without naming the owner Safe: the
    // 1-of-1 owner Safe executes approveHash in one transaction.
    await run(
      `load safe\n${prepare}\nsafe:confirm-onchain ${parent} $tx --allow-change-threshold-to 1`,
      ownerA,
    );
    await run(
      `load safe\nsafe:execute ${parent} ${block} --allow-change-threshold-to 1`,
      ownerB,
    );
    expect(await thresholdOf(parent)).to.equal(1n);
  });

  it("flow 2/5/9: confirms on the service, exports to JSON, and cancels", async () => {
    serviceState.reset();
    const localSafe = await deployTwoOfTwo(deploySalt + 7n);
    const tx: SafeTx = {
      to: localSafe,
      value: 0n,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "changeThreshold",
        args: [1n],
      }),
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: 0n,
    };
    const safeTxHash = getSafeTxHashes(gnosis.id, localSafe, tx).safeTxHash;
    const queued = {
      safe: localSafe,
      to: tx.to,
      value: "0",
      data: tx.data,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
      safeTxHash,
      confirmationsRequired: 2,
      isExecuted: false,
      confirmations: [] as { owner: Address; signature: string }[],
    };
    serviceState.transactions.set(safeTxHash.toLowerCase(), queued);

    // Flow 2: owner B confirms on the service.
    const boxes: Entry[] = [];
    await run(
      `load safe\nsafe:confirm ${localSafe} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerB,
      { onBox: (s) => boxes.push(s) },
    );
    expect(boxes.at(-1)).to.include({
      state: "done",
      detail: "Confirmed, 1 of 2",
    });
    expect(progressOf(boxes.at(-1)!)).to.eql([1, 2]);
    expect(serviceState.confirmations).to.have.lengthOf(1);
    queued.confirmations.push({
      owner: ownerB,
      signature: serviceState.confirmations[0].signature,
    });
    const again = await run(
      `load safe\nsafe:confirm ${localSafe} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerB,
    );
    expect(again.logs.join("\n")).to.include("already confirmed");
    const notOwner = await run(
      `load safe\nsafe:confirm ${localSafe} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerC,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(notOwner?.message)).to.include("is not an owner");

    // Flow 9: a rejection at the same nonce (the transaction it competes
    // with is in @safe:verify's review; notices are not printed).
    const cancelled = await run(
      `load safe\nsafe:propose ${localSafe} cancel --nonce 0`,
      ownerA,
    );
    expect(cancelled.logs.join("\n")).to.not.include("NOTICE");
    expect(serviceState.proposals).to.have.lengthOf(1);
    expect(serviceState.proposals[0]).to.include({
      to: localSafe,
      value: "0",
      data: null,
      nonce: "0",
    });

    // Flow 5: owner A exports the queued transaction with B's confirmation
    // plus its own signature, and anyone executes the JSON.
    const exported = await run(
      `load safe\nsafe:confirm-offline ${localSafe} ${safeTxHash} --allow-change-threshold-to 1 => [$tx]\nsafe:execute ${localSafe} $tx --allow-change-threshold-to 1`,
      ownerA,
    );
    expect(
      JSON.parse(exported.getBinding("$tx", BindingsSpace.USER) as string)
        .signatures,
    ).to.have.lengthOf(2);
    expect(await thresholdOf(localSafe)).to.equal(1n);
  });

  const deployOneOfOne = async (salt: bigint) => {
    const deployed = await run(`load safe\nsafe:new ${ownerA} --salt ${salt}`);
    return deployed.logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
  };
  const nonceOf = (address: Address) =>
    client.readContract({ address, abi: safeAbi, functionName: "nonce" });
  /** Put a posted proposal in the mock service's queue, as the service does. */
  const queue = (proposal: any, confirmationsRequired: number) => {
    const queued = {
      ...proposal,
      safeTxHash: proposal.contractTransactionHash,
      trusted: !!proposal.signature,
      confirmationsRequired,
      isExecuted: false,
      confirmations: [] as { owner: Address; signature: string }[],
    };
    serviceState.transactions.set(queued.safeTxHash.toLowerCase(), queued);
    return queued;
  };
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => "",
      (err) => String(err?.message),
    );

  it("executes a rejection with cancel, alone or with the service confirmations", async () => {
    serviceState.reset();
    const single = await deployOneOfOne(deploySalt + 30n);
    expect(
      await failure(run(`load safe\nsafe:execute ${single} cancel --nonce 1`)),
    ).to.include("executes at the current on-chain nonce 0");
    expect(
      await failure(
        run(
          `load safe\nsafe:execute ${single} (\n  safe:change-threshold 1\n) --nonce 0`,
        ),
      ),
    ).to.include("--nonce only applies to cancel");

    // A 1-of-1 owner rejects the pending nonce on its own.
    await run(`load safe\nsafe:execute ${single} cancel`);
    expect(await nonceOf(single)).to.equal(1n);
    await run(`load safe\nsafe:execute ${single} cancel --nonce 1`);
    expect(await nonceOf(single)).to.equal(2n);
    expect(serviceState.proposals).to.have.lengthOf(0);

    // A 2-of-2 rejection needs the queued one's confirmations.
    const pair = await deployTwoOfTwo(deploySalt + 31n);
    expect(
      await failure(run(`load safe\nsafe:execute ${pair} cancel`, ownerB)),
    ).to.include(`propose it with safe:propose ${pair} cancel --nonce 0`);
    // Owner A's proposal is its confirmation; B's execution completes it.
    await run(`load safe\nsafe:propose ${pair} cancel --nonce 0`, ownerA);
    const queued = queue(serviceState.proposals[0], 2);
    queued.confirmations.push({
      owner: ownerA,
      signature: serviceState.proposals[0].signature,
    });
    await run(`load safe\nsafe:execute ${pair} cancel`, ownerB);
    expect(await nonceOf(pair)).to.equal(1n);
  });

  it("reviews every signature that counts toward the threshold", async () => {
    serviceState.reset();
    const single = await deployOneOfOne(deploySalt + 32n);
    const block = `(\n  safe:add-owner ${ownerB}\n)`;
    // An owner's proposal is its confirmation, so it is reviewed...
    const refused = await failure(
      run(`load safe\nsafe:propose ${single} ${block}`),
    );
    expect(refused).to.include("safe:propose refused");
    expect(refused).to.include(`--allow-new-owners ${ownerB}`);
    const allowed = await run(
      `load safe\nsafe:propose ${single} ${block} --allow-new-owners ${ownerB}`,
    );
    expect(allowed.logs.join("\n")).to.not.include("ALLOWED");
    const queued = queue(serviceState.proposals[0], 1);
    queued.confirmations.push({
      owner: ownerA,
      signature: serviceState.proposals[0].signature,
    });
    // ...and on a 1-of-1 Safe it completes it: executing adds no approval,
    // so it is not reviewed again.
    await run(`load safe\nsafe:execute ${single} ${queued.safeTxHash}`);
    expect(await nonceOf(single)).to.equal(1n);
    // Executing a block is the owner's approval: reviewed.
    expect(
      await failure(
        run(
          `load safe\nsafe:execute ${single} (\n  safe:add-owner ${ownerC}\n)`,
        ),
      ),
    ).to.include("safe:execute refused");
  });

  it("lists the trusted transactions that can still execute", async () => {
    serviceState.reset();
    const single = (
      await run(`load safe\nsafe:new ${ownerA} --salt ${deploySalt + 35n}`)
    ).logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
    // Consume nonce 0.
    await run(`load safe\nsafe:execute ${single} cancel`);
    const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
    const seed = (n: number, nonce: number, extra: object = {}) =>
      serviceState.transactions.set(hash(n), {
        safe: single,
        nonce: String(nonce),
        safeTxHash: hash(n),
        isExecuted: false,
        ...extra,
      });
    seed(1, 0); // at a used nonce: can never execute
    seed(2, 2);
    seed(3, 1);
    seed(4, 1, { trusted: false });
    seed(5, 1, { isExecuted: true });
    seed(6, 1);

    const queue = async (args: string) =>
      (await run(`load safe\nset $q @safe:queue(${args})`)).getBinding(
        "$q",
        BindingsSpace.USER,
      );
    expect(await queue(single)).to.eql([hash(3), hash(6), hash(2)]);
    expect(await queue(`${single} nonce:1`)).to.eql([hash(3), hash(6)]);
    expect(await queue(`${single} nonce:0`)).to.eql([]);
  });

  it("lets a delegate propose with no confirmation", async () => {
    serviceState.reset();
    const pair = await deployTwoOfTwo(deploySalt + 34n);
    const block = `(\n  safe:change-threshold 1\n)`;
    expect(
      await failure(run(`load safe\nsafe:propose ${pair} ${block}`, ownerC)),
    ).to.include(
      `an owner can add it with safe:delegate add ${pair} ${ownerC}`,
    );
    expect(
      await failure(run(`load safe\nsafe:delegate add ${pair} ${ownerB}`)),
    ).to.include("a delegate must be another account");
    expect(
      await failure(run(`load safe\nsafe:delegate set ${pair} ${ownerC}`)),
    ).to.include("expected the keyword add or remove");

    await run(
      `load safe\nsafe:delegate add ${pair} ${ownerC} --label bot --expires @date(now +1d)`,
    );
    expect(serviceState.delegates).to.have.lengthOf(1);
    expect(serviceState.delegates[0]).to.include({
      safe: pair,
      delegate: ownerC,
      delegator: ownerA,
      label: "bot",
    });
    const listed = await run(`load safe\nset $d @safe:delegates(${pair})`);
    expect(listed.getBinding("$d", BindingsSpace.USER)).to.eql([ownerC]);

    // A delegate's proposal is reviewed like an owner's.
    expect(
      await failure(run(`load safe\nsafe:propose ${pair} ${block}`, ownerC)),
    ).to.include("safe:propose refused");
    await run(
      `load safe\nsafe:propose ${pair} ${block} --allow-change-threshold-to 1`,
      ownerC,
    );
    const [proposal] = serviceState.proposals;
    expect(proposal.sender).to.equal(ownerC);
    expect(proposal.signature).to.have.length(2 + 65 * 2);

    // The delegate can remove itself.
    await run(`load safe\nsafe:delegate remove ${pair} ${ownerC}`, ownerC);
    expect(serviceState.delegates).to.have.lengthOf(0);
    expect(serviceState.delegateRemovals[0]).to.include({
      safe: pair,
      delegator: ownerA,
    });
    // Removal takes no add options, and needs a delegate to remove.
    expect(
      await failure(
        run(`load safe\nsafe:delegate remove ${pair} ${ownerC} --label bot`),
      ),
    ).to.include("only apply to safe:delegate add");
    expect(
      await failure(run(`load safe\nsafe:delegate remove ${pair} ${ownerC}`)),
    ).to.include(`is not a delegate of Safe ${pair}`);

    // The owner who added it removes it too.
    await run(`load safe\nsafe:delegate add ${pair} ${ownerC}`);
    expect(serviceState.delegates).to.have.lengthOf(1);
    await run(`load safe\nsafe:delegate remove ${pair} ${ownerC}`);
    expect(serviceState.delegates).to.have.lengthOf(0);
    expect(serviceState.delegateRemovals[1]).to.include({
      safe: pair,
      delegator: ownerA,
    });
  });

  it("flow 8: signs a Safe message on the service and checks it on-chain", async () => {
    serviceState.reset();
    const localSafe = await deployTwoOfTwo(deploySalt + 8n);
    await run(`load safe\nsafe:propose ${localSafe} "hello safe"`, ownerA);
    expect(serviceState.messageProposals).to.have.lengthOf(1);
    const proposal = serviceState.messageProposals[0];
    expect(proposal.message).to.equal("hello safe");

    const messageHash = await client.readContract({
      address: localSafe,
      abi: safeAbi,
      functionName: "getMessageHash",
      args: [hashMessage("hello safe")],
    });
    const stored = {
      safe: localSafe,
      messageHash,
      message: "hello safe",
      confirmations: [{ owner: ownerA, signature: proposal.signature }],
    };
    serviceState.messages.set(messageHash.toLowerCase(), stored);

    // Without --message a hash is a safeTxHash.
    const asTx = await run(
      `load safe\nsafe:confirm ${localSafe} ${messageHash}`,
      ownerB,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(asTx?.message)).to.include("not found");

    const boxes: Entry[] = [];
    await run(
      `load safe\nsafe:confirm ${localSafe} ${messageHash} --message true`,
      ownerB,
      { onBox: (s) => boxes.push(s) },
    );
    expect(boxes.at(-1)!.detail).to.equal("Confirmed, 2 of 2");
    expect(serviceState.messageSignatures).to.have.lengthOf(1);
    stored.confirmations.push({
      owner: ownerB,
      signature: serviceState.messageSignatures[0].signature,
    });

    const evm = await run(
      `load safe\nset $sig @safe:signature(${localSafe} ${messageHash} message:true)`,
    );
    const signature = evm.getBinding("$sig", BindingsSpace.USER) as Hex;
    // The Safe's fallback handler accepts it as an EIP-1271 signature.
    expect(
      await client.readContract({
        address: localSafe,
        abi: parseAbi([
          "function isValidSignature(bytes32,bytes) view returns (bytes4)",
        ]),
        functionName: "isValidSignature",
        args: [hashMessage("hello safe"), signature],
      }),
    ).to.equal("0x1626ba7e");

    // Service content that does not hash to the requested hash is refused.
    stored.message = "goodbye safe";
    const tampered = await run(
      `load safe\nsafe:confirm ${localSafe} ${messageHash} --message true`,
      ownerB,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(tampered?.message)).to.include("safeMessageHash mismatch");
  });

  // An owner Safe B (owned by ownerA) and a 2-of-2 parent owned by B and
  // ownerB; B needs `bThreshold` signatures (ownerA, plus ownerC when 2).
  const deployNested = async (salt: bigint, bThreshold = 1n) => {
    const bOwners = bThreshold === 1n ? `${ownerA}` : `${ownerA} ${ownerC}`;
    const b = (
      await run(
        `load safe\nsafe:new ${bOwners} --threshold ${bThreshold} --salt ${salt}`,
      )
    ).logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
    const parent = (
      await run(
        `load safe\nsafe:new ${b} ${ownerB} --threshold 2 --salt ${salt + 100n}`,
      )
    ).logs
      .find((l) => l.includes("Deploying new Safe at"))!
      .match(/0x[0-9a-fA-F]{40}/)![0] as Address;
    return { b, parent };
  };

  it("flow 6: an owner of an owner Safe signs offline with the same commands", async () => {
    serviceState.reset();
    const { b, parent } = await deployNested(deploySalt + 9n);
    const block = `(\n  safe:change-threshold 1\n)`;
    const script = [
      "load safe",
      `safe:propose-offline ${parent} ${block} => [$tx]`,
      `safe:confirm-offline ${parent} $tx --allow-change-threshold-to 1 => [$tx]`,
    ].join("\n");
    // ownerA does not own the parent: it signs through owner Safe B.
    const viaB = await run(script, ownerA);
    const tx = viaB.getBinding("$tx", BindingsSpace.USER) as string;
    expect(JSON.parse(tx).signatures[0]).to.include({ owner: b });
    const report = JSON.parse(
      (
        await run(
          `load safe\nset $r @safe:verify(${parent} ${JSON.stringify(tx)})`,
        )
      ).getBinding("$r", BindingsSpace.USER) as string,
    );
    // The parent's own EIP-1271 check accepts B's signature.
    expect(report.signatures).to.deep.include({
      owner: b,
      type: "contract",
      status: "valid",
      progress: "1 of 1",
    });
    await run(
      `load safe\nsafe:confirm-offline ${parent} ${JSON.stringify(tx)} --allow-change-threshold-to 1 => [$tx]\nsafe:execute ${parent} $tx --allow-change-threshold-to 1`,
      ownerB,
    );
    expect(await thresholdOf(parent)).to.equal(1n);
    expect(serviceState.proposals).to.have.lengthOf(0);
  });

  it("flow 6: confirms a queued transaction through an owner Safe on the service", async () => {
    serviceState.reset();
    const { b, parent } = await deployNested(deploySalt + 10n);
    const tx: SafeTx = {
      to: parent,
      value: 0n,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "changeThreshold",
        args: [1n],
      }),
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: 0n,
    };
    const safeTxHash = getSafeTxHashes(gnosis.id, parent, tx).safeTxHash;
    const queued = {
      safe: parent,
      to: tx.to,
      value: "0",
      data: tx.data,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
      safeTxHash,
      confirmationsRequired: 2,
      isExecuted: false,
      confirmations: [] as { owner: Address; signature: string }[],
    };
    serviceState.transactions.set(safeTxHash.toLowerCase(), queued);

    // B needs only ownerA: an off-chain contract signature, no gas.
    await run(
      `load safe\nsafe:confirm ${parent} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerA,
    );
    expect(serviceState.confirmations).to.have.lengthOf(1);
    expect(serviceState.proposals).to.have.lengthOf(0);
    queued.confirmations.push({
      owner: b,
      signature: serviceState.confirmations[0].signature,
    });
    const again = await run(
      `load safe\nsafe:confirm ${parent} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerA,
    );
    expect(again.logs.join("\n")).to.include("already confirmed");

    // ownerB executes: B's contract signature plus its own approval.
    await run(
      `load safe\nsafe:execute ${parent} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerB,
    );
    expect(await thresholdOf(parent)).to.equal(1n);
  });

  it("flow 6: queues an owner Safe's on-chain confirmation when it needs more signatures", async () => {
    serviceState.reset();
    const { b, parent } = await deployNested(deploySalt + 11n, 2n);
    const prepared = (
      await run(
        `load safe\nsafe:propose-offline ${parent} (\n  safe:change-threshold 1\n) => [$tx]`,
      )
    ).getBinding("$tx", BindingsSpace.USER) as string;
    const { safeTxHash } = JSON.parse(prepared);
    // The parent transaction is queued on the service, unconfirmed.
    const { tx } = JSON.parse(prepared);
    serviceState.transactions.set(safeTxHash.toLowerCase(), {
      ...tx,
      safe: parent,
      safeTxHash,
      confirmationsRequired: 2,
      isExecuted: false,
      confirmations: [],
    });

    // B needs ownerA and ownerC: ownerA proposes B's approveHash in B's queue.
    const confirmed = await run(
      `load safe\nsafe:confirm ${parent} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerA,
    );
    expect(confirmed.logs.join("\n")).to.include(`Owner Safe ${b} needs 2`);
    expect(serviceState.proposals).to.have.lengthOf(1);
    expect(serviceState.proposals[0]).to.include({ safe: b, to: parent });
    expect(serviceState.proposals[0].data).to.equal(
      encodeFunctionData({
        abi: safeAbi,
        functionName: "approveHash",
        args: [safeTxHash],
      }),
    );
    const onchain = await run(
      `load safe\nsafe:confirm-onchain ${parent} ${safeTxHash} --allow-change-threshold-to 1`,
      ownerA,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(onchain?.message)).to.include(
      "needs more signatures than yours",
    );
  });

  async function withoutCode(address: Address, check: () => Promise<void>) {
    const code = await client.getCode({ address });
    if (!code || code === "0x")
      throw new Error(`Fixture missing at ${address}`);
    const setCode = (value: Hex) =>
      client.request({
        method: "anvil_setCode",
        params: [address, value],
      } as never);
    await setCode("0x");
    try {
      await check();
    } finally {
      await setCode(code);
    }
  }

  for (const [part, address, salt] of [
    ["SafeMigration", SAFE_MIGRATION, 451n],
    ["L2 singleton", SAFE_L2_SINGLETON, 452n],
    ["fallback handler", COMPATIBILITY_FALLBACK_HANDLER, 453n],
  ] as const) {
    it(`refuses an upgrade without the ${part}`, async () => {
      const target = await deploy141(handler141, deploySalt + salt);
      await withoutCode(address, async () => {
        const error = await run(
          `load safe\nsafe:execute ${target} (\n  safe:upgrade\n)`,
          ownerA,
        ).then(
          () => "",
          (e) => String(e.message),
        );
        expect(error).to.include(part);
        expect(
          await client.readContract({
            address: target,
            abi: safeAbi,
            functionName: "nonce",
          }),
        ).to.equal(0n);
      });
    });
  }

  it("upgrades a v1.4.1 Safe to v1.5.0 through SafeMigration", async () => {
    const slot = async (address: Address, s: Hex) =>
      getAddress(
        sliceHex(
          (await client.getStorageAt({ address, slot: s })) as Hex,
          12,
          32,
        ),
      );
    const handlerSlot = keccak256(toHex("fallback_manager.handler.address"));
    const version = (address: Address) =>
      client.readContract({
        address,
        abi: parseAbi(["function VERSION() view returns (string)"]),
        functionName: "VERSION",
      });

    const official = await deploy141(handler141, deploySalt + 12n);
    expect(await version(official)).to.equal("1.4.1");
    const upgraded = await run(
      `load safe\nsafe:execute ${official} (\n  safe:upgrade\n)`,
      ownerA,
    );
    expect(upgraded.logs.join("\n")).to.include("migrateL2WithFallbackHandler");
    expect(await version(official)).to.equal("1.5.0");
    expect(await slot(official, toHex(0n, { size: 32 }))).to.equal(
      SAFE_L2_SINGLETON,
    );
    expect(await slot(official, handlerSlot)).to.equal(
      COMPATIBILITY_FALLBACK_HANDLER,
    );
    // The upgraded Safe keeps working, and a second upgrade is a no-op.
    await run(
      `load safe\nsafe:execute ${official} (\n  safe:add-owner ${ownerB} --threshold 1\n) --allow-new-owners ${ownerB}`,
      ownerA,
    );
    const again = await run(
      `load safe\nsafe:execute ${official} (\n  safe:upgrade\n)`,
      ownerA,
    );
    expect(again.logs.join("\n")).to.include("already on v1.5.0");

    // A custom fallback handler is the owners' choice and stays.
    const customHandler: Address = "0x000000000000000000000000000000000000dEaD";
    const custom = await deploy141(customHandler, deploySalt + 13n);
    const kept = await run(
      `load safe\nsafe:execute ${custom} (\n  safe:upgrade\n)`,
      ownerA,
    );
    expect(kept.logs.join("\n")).to.include("migrateL2Singleton");
    expect(await version(custom)).to.equal("1.5.0");
    expect(await slot(custom, handlerSlot)).to.equal(customHandler);
  });

  describe("module guards", () => {
    // Literal on purpose: keccak256("module_manager.module_guard.address"),
    // not re-derived from the code under test.
    const moduleGuardSlot: Hex =
      "0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947";
    const guardSlot: Hex =
      "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
    // Mock guards: supportsInterface answers true for one interface id only
    // (CALLDATALOAD(4) >> 224 == id), which is all setGuard/setModuleGuard
    // check. No module ever executes through them in these tests.
    const mockGuard = (id: string) =>
      `0x600435${"60e01c"}63${id}14600052${"60206000f3"}` as Hex;
    const moduleGuardMock: Address =
      "0x0000000000000000000000000000000000001001";
    const txGuardMock: Address = "0x0000000000000000000000000000000000001002";
    const readSlot = async (address: Address, s: Hex) =>
      getAddress(
        sliceHex(
          ((await client.getStorageAt({ address, slot: s })) ??
            toHex(0n, { size: 32 })) as Hex,
          12,
          32,
        ),
      );
    const fails = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (err) => String(err?.message),
      );
    let safe15: Address;

    beforeAll(async () => {
      for (const [address, id] of [
        [moduleGuardMock, "58401ed8"],
        [txGuardMock, "e6d7a83a"],
      ] as const)
        await client.request({
          method: "anvil_setCode",
          params: [address, mockGuard(id)],
        } as never);
    });

    it("reads the module guard slot, not the transaction guard slot", async () => {
      await run(`load safe\nsafe:new ${ownerA} --salt ${deploySalt + 20n}`);
      safe15 = getAddress(
        (
          await run(
            `load safe\nset $s @safe:address(${ownerA} ${deploySalt + 20n})`,
          )
        ).getBinding("$s", BindingsSpace.USER) as Address,
      );
      const marker: Address = "0x000000000000000000000000000000000000bEEF";
      await client.request({
        method: "anvil_setStorageAt",
        params: [safe15, moduleGuardSlot, toHex(BigInt(marker), { size: 32 })],
      } as never);
      const evm = await run(
        [
          "load safe",
          `set $module @safe:guard(${safe15} module:true)`,
          `set $tx @safe:guard(${safe15})`,
        ].join("\n"),
      );
      const { USER } = BindingsSpace;
      expect(evm.getBinding("$module", USER)).to.equal(marker);
      expect(evm.getBinding("$tx", USER)).to.equal(zeroAddress);
      await client.request({
        method: "anvil_setStorageAt",
        params: [safe15, moduleGuardSlot, toHex(0n, { size: 32 })],
      } as never);
    });

    it("sets and removes the module guard of a v1.5.0 Safe", async () => {
      // The Safe would refuse these with GS301/GS300; the command refuses
      // them first, and points a module guard used as a transaction guard
      // at --module.
      expect(
        await fails(
          run(
            `load safe\nsafe:execute ${safe15} (\n  safe:set-guard ${txGuardMock} --module true\n)`,
          ),
        ),
      ).to.include("is not a module guard");
      expect(
        await fails(
          run(
            `load safe\nsafe:execute ${safe15} (\n  safe:set-guard ${moduleGuardMock}\n)`,
          ),
        ),
      ).to.include("It is a module guard: pass --module");

      await run(
        `load safe\nsafe:execute ${safe15} (\n  safe:set-guard ${moduleGuardMock} --module true\n) --allow-module-guard-to ${moduleGuardMock}`,
      );
      expect(await readSlot(safe15, moduleGuardSlot)).to.equal(moduleGuardMock);
      expect(await readSlot(safe15, guardSlot)).to.equal(zeroAddress);

      await run(
        `load safe\nsafe:execute ${safe15} (\n  safe:remove-guard --module true\n) --allow-module-guard-to none`,
      );
      expect(await readSlot(safe15, moduleGuardSlot)).to.equal(zeroAddress);
    });

    it("refuses --module below v1.5.0 unless the block upgrades the Safe first", async () => {
      const legacy = await deploy141(handler141, deploySalt + 21n);
      expect(
        await fails(
          run(
            `load safe\nsafe:execute ${legacy} (\n  safe:set-guard ${moduleGuardMock} --module true\n)`,
          ),
        ),
      ).to.include("needs Safe v1.5.0 or later");

      // The upgrade is only recorded for its own block: a later block that
      // has not run yet still sees the old version.
      serviceState.reset();
      expect(
        await fails(
          run(
            [
              "load safe",
              `safe:propose ${legacy} (\n  safe:upgrade\n)`,
              `safe:propose ${legacy} (\n  safe:set-guard ${moduleGuardMock} --module true\n)`,
            ].join("\n"),
          ),
        ),
      ).to.include("needs Safe v1.5.0 or later");
      expect(serviceState.proposals.length).to.equal(1);

      const upgraded = await run(
        `load safe\nsafe:execute ${legacy} (\n  safe:upgrade\n  safe:set-guard ${moduleGuardMock} --module true\n) --allow-module-guard-to ${moduleGuardMock}`,
      );
      // What the block reads is already the upgraded Safe.
      expect(upgraded.logs.join("\n")).not.to.include("is v1.4.1 on chain");
      expect(await readSlot(legacy, moduleGuardSlot)).to.equal(moduleGuardMock);
    });
  });

  describe("what can act for a Safe, or stop it", () => {
    const zodiacAbi = parseAbi([
      "function owner() view returns (address)",
      "function avatar() view returns (address)",
      "function target() view returns (address)",
    ]);
    const ask = (
      address: Address,
      functionName: "owner" | "avatar" | "target",
    ) => client.readContract({ address, abi: zodiacAbi, functionName });
    const moduleEnabled = (target: Address, module: Address) =>
      client.readContract({
        address: target,
        abi: safeAbi,
        functionName: "isModuleEnabled",
        args: [module],
      });
    const refusal = (script: string) =>
      run(script).then(
        () => "",
        (err) => String(err.message),
      );

    it("enables a module, once the script names it", async () => {
      const target = await deploy141(handler141, deploySalt + 40n);
      const module: Address = "0x0000000000000000000000000000000000002001";
      const script = `load safe\nsafe:execute ${target} (\n  safe:enable-module ${module}\n)`;
      expect(await refusal(script)).to.include("--allow-new-modules");
      expect(await moduleEnabled(target, module)).to.be.false;
      await run(`${script} --allow-new-modules ${module}`);
      expect(await moduleEnabled(target, module)).to.be.true;
    });

    it("refuses a module installation without the Zodiac factory", async () => {
      const target = await deploy141(handler141, deploySalt + 454n);
      const roles = predictZodiacModuleAddress(
        await pickDeployedMastercopy(client, ROLES_MASTERCOPIES, "Roles"),
        encodeSetUp("address owner, address avatar, address target", [
          target,
          target,
          target,
        ]),
        7n,
      );
      await withoutCode(MODULE_PROXY_FACTORY, async () => {
        const script = `load safe\nsafe:execute ${target} (\n  safe:install-roles --salt 7\n) --allow-new-modules ${roles}`;
        expect(await refusal(script)).to.include("ModuleProxyFactory");
        expect(await moduleEnabled(target, roles)).to.be.false;
      });
    });

    it("installs a Roles modifier that only the Safe controls", async () => {
      const target = await deploy141(handler141, deploySalt + 41n);
      const roles = predictZodiacModuleAddress(
        await pickDeployedMastercopy(client, ROLES_MASTERCOPIES, "Roles"),
        encodeSetUp("address owner, address avatar, address target", [
          target,
          target,
          target,
        ]),
        7n,
      );
      const script = `load safe\nsafe:execute ${target} (\n  safe:install-roles --salt 7\n)`;
      expect(await refusal(script)).to.include("--allow-new-modules");
      await run(`${script} --allow-new-modules ${roles}`);
      expect(await moduleEnabled(target, roles)).to.be.true;
      for (const role of ["owner", "avatar", "target"] as const)
        expect(await ask(roles, role), role).to.equal(target);
    });

    it("installs a ScopeGuard that only the Safe controls", async () => {
      const target = await deploy141(handler141, deploySalt + 42n);
      const guard = predictZodiacModuleAddress(
        await pickDeployedMastercopy(
          client,
          SCOPE_GUARD_MASTERCOPIES,
          "ScopeGuard",
        ),
        encodeSetUp("address owner", [target]),
        7n,
      );
      const script = `load safe\nsafe:execute ${target} (\n  safe:install-scope-guard --salt 7\n)`;
      expect(await refusal(script)).to.include("--allow-guard-to");
      await run(`${script} --allow-guard-to ${guard}`);
      // keccak256("guard_manager.guard.address"), not taken from the code.
      const slot = await client.getStorageAt({
        address: target,
        slot: "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8",
      });
      expect(getAddress(sliceHex(slot as Hex, 12, 32))).to.equal(guard);
      expect(await ask(guard, "owner")).to.equal(target);
    });
  });

  it("upgrades to the flavour asked for, keeping the handler when asked", async () => {
    const target = await deploy141(handler141, deploySalt + 43n);
    const { logs } = await run(
      `load safe\nsafe:execute ${target} (\n  safe:upgrade --l2 false --keep-fallback-handler true\n)`,
    );
    expect(logs.join("\n")).to.include("migrateSingleton");
    const at = async (slot: Hex) =>
      getAddress(
        sliceHex(
          (await client.getStorageAt({ address: target, slot })) as Hex,
          12,
          32,
        ),
      );
    // The plain v1.5.0 singleton, and the v1.4.1 handler it had
    // (keccak256("fallback_manager.handler.address")).
    expect(await at(toHex(0n, { size: 32 }))).to.equal(
      "0xFf51A5898e281Db6DfC7855790607438dF2ca44b",
    );
    expect(
      await at(
        "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5",
      ),
    ).to.equal(handler141);
  });

  it("tells the service which app proposes, when the script says", async () => {
    const target = await deploy141(handler141, deploySalt + 44n);
    serviceState.reset();
    await run(
      `load safe\nsafe:propose ${target} (\n  safe:add-owner ${ownerB}\n) --origin "My app" --allow-new-owners ${ownerB}`,
    );
    expect(serviceState.proposals.map((p) => p.origin)).to.eql(["My app"]);
  });

  it("says when the sender is not an owner of the Safe it executes on", async () => {
    const solo = await deploy141(handler141, deploySalt + 30n);
    const error = await run(
      `load safe\nsafe:execute ${solo} (\n  exec ${solo} changeThreshold(uint256) 1\n) --allow-change-threshold-to 1`,
      ownerB,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(error?.message)).to.include(
      `0 of 1 required owner signatures; the sender ${truncateAddress(ownerB)} is not an owner of this Safe, so it cannot sign by sending the transaction`,
    );
  });

  it("rejects delegate-exec outside a propose/exec block", async () => {
    const error = await run(
      `load safe\nsafe:delegate-exec ${safe} something(uint256) 1`,
    ).then(
      () => null,
      (err) => err,
    );
    expect(String(error?.message)).to.include(
      "can only be used inside a safe:propose or safe:execute block",
    );
  });
});
