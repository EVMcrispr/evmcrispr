import "../../setup";
import { beforeAll, describe, it } from "bun:test";

import { describeCommand } from "@evmcrispr/test-utils/evml";

describeCommand("new-token", {
  module: "aragonos",
  describeName: "AragonOS > commands > new-token > doc examples",
  docCases: [
    {
      description: "Create a standard MiniMe token",
      code: `aragonos:new-token "My Token" "TKN" @me => [$token]`,
    },
  ],
});

import { buildNonceForAddress } from "@evmcrispr/module-aragonos/utils/nonces";
import { BindingsSpace, type TransactionAction } from "@evmcrispr/sdk";
import { CommandError } from "@evmcrispr/sdk/host";
import {
  expect,
  getPublicClient,
  getWalletClients,
} from "@evmcrispr/test-utils";
import {
  createInterpreter,
  expectThrowAsync,
} from "@evmcrispr/test-utils/evml";
import type { Address, PublicClient, WalletClient } from "viem";
import {
  getContract,
  getContractAddress,
  isAddressEqual,
  parseAbi,
} from "viem";
import { DAO, DAO2 } from "../../fixtures";
import {
  createAragonScriptInterpreter as createAragonScriptInterpreter_,
  findAragonOSCommandNode,
} from "../../test-helpers/aragonos";

describe("AragonOS > commands > new-token <name> <symbol> <controller> [decimals = 18] [transferable = true]", () => {
  let client: PublicClient;
  let walletClient: WalletClient;

  let createAragonScriptInterpreter: ReturnType<
    typeof createAragonScriptInterpreter_
  >;

  beforeAll(async () => {
    client = getPublicClient();
    [walletClient] = getWalletClients();

    createAragonScriptInterpreter = createAragonScriptInterpreter_(
      client,
      DAO.kernel,
    );
  });

  it("should return a correct new token action", async () => {
    const interpreter = await createAragonScriptInterpreter([
      `new-token "my-token" MT @nextApp => [$token]`,
    ]);

    const actions = await interpreter.interpret();

    const tx1 = await walletClient.sendTransaction({
      ...(actions[0] as TransactionAction),
      chain: undefined,
      account: walletClient.account!,
    });
    await client.waitForTransactionReceipt({ hash: tx1 });

    const tx2 = await walletClient.sendTransaction({
      ...(actions[1] as TransactionAction),
      chain: undefined,
      account: walletClient.account!,
    });
    await client.waitForTransactionReceipt({ hash: tx2 });

    const tokenAddr = interpreter.getBinding(
      `$token`,
      BindingsSpace.USER,
    )! as Address;

    const expectedControllerAddr = getContractAddress({
      from: DAO.kernel,
      nonce: await buildNonceForAddress(DAO.kernel, 0, client!),
    });

    const token = getContract({
      address: tokenAddr,
      abi: parseAbi(["function controller() view returns (address)"]),
      client,
    });

    expect(
      isAddressEqual(await token.read.controller(), expectedControllerAddr),
    ).to.be.true;
  });

  it("should return a correct new token action given a different DAO", async () => {
    const interpreter = createInterpreter(
      `
        load aragonos [connect new-token @nextApp]

        aragonos:connect ${DAO2.kernel} (
          new-token "my-token" MT @nextApp => [$token]
        )
      `,
      client,
    );

    const actions = await interpreter.interpret();

    const tx1 = await walletClient.sendTransaction({
      ...(actions[0] as TransactionAction),
      chain: undefined,
      account: walletClient.account!,
    });
    await client.waitForTransactionReceipt({ hash: tx1 });

    const tx2 = await walletClient.sendTransaction({
      ...(actions[1] as TransactionAction),
      chain: undefined,
      account: walletClient.account!,
    });
    await client.waitForTransactionReceipt({ hash: tx2 });

    const tokenAddr = interpreter.getBinding(
      `$token`,
      BindingsSpace.USER,
    )! as Address;

    const expectedControllerAddr = getContractAddress({
      from: DAO2.kernel,
      nonce: await buildNonceForAddress(DAO2.kernel, 0, client!),
    });

    const token = getContract({
      address: tokenAddr,
      abi: parseAbi(["function controller() view returns (address)"]),
      client,
    });

    expect(
      isAddressEqual(await token.read.controller(), expectedControllerAddr),
    ).to.be.true;
  });

  it("should return a correct new token action when it is not connected to a DAO", async () => {
    const controllerAddr = `0xf762d8c9ea241a72a0b322a28e96155a03566acd`;

    const interpreter = createInterpreter(
      `
        load aragonos
        aragonos:new-token "my-token" MT ${controllerAddr} => [$token]
      `,
      client,
    );

    const newTokenActions = await interpreter.interpret();

    const tx1 = await walletClient.sendTransaction({
      ...(newTokenActions[0] as TransactionAction),
      chain: undefined,
      account: walletClient.account!,
    });

    await client.waitForTransactionReceipt({ hash: tx1 });

    const tx2 = await walletClient.sendTransaction({
      ...(newTokenActions[1] as TransactionAction),
      chain: undefined,
      account: walletClient.account!,
    });

    await client.waitForTransactionReceipt({ hash: tx2 });

    const tokenAddr = interpreter.getBinding(
      `$token`,
      BindingsSpace.USER,
    )! as Address;

    const token = getContract({
      address: tokenAddr,
      abi: parseAbi(["function controller() view returns (address)"]),
      client,
    });

    expect(isAddressEqual(await token.read.controller(), controllerAddr)).to.be
      .true;
  });

  for (const [label, command] of [
    ["creation", 'aragonos:new-token "invalid" BAD @me 256 => [$bad]'],
    [
      "batch",
      `batch (
      aragonos:new-token "valid" BAD @me => [$bad]
      send @me --value 1 --nonce 0
    )`,
    ],
  ])
    it(`a refused ${label} neither binds a token nor consumes the factory nonce`, async () => {
      const interpreter = createInterpreter(
        `load aragonos
${command} =?!> $refused
aragonos:new-token "valid" GOOD @me 18 => [$good]`,
        client,
      );
      const actions = await interpreter.interpret();
      expect(actions).to.have.length(2);
      expect(interpreter.getBinding("$refused", BindingsSpace.USER)).to.equal(
        true,
      );
      const factory = (actions[0] as TransactionAction).to!;
      const nonce = await client.getTransactionCount({ address: factory });
      const predicted = getContractAddress({
        from: factory,
        nonce: BigInt(nonce),
      });
      expect((actions[1] as TransactionAction).to).to.equal(predicted);
      expect(interpreter.getBinding("$good", BindingsSpace.USER)).to.equal(
        predicted,
      );
      expect(
        interpreter.getBinding("$bad", BindingsSpace.USER) ?? null,
      ).to.equal(null);
    });

  for (const failedStep of [0, 1]) {
    it(`reserves only created tokens after a captured revert of step ${failedStep + 1}`, async () => {
      const interpreter = createInterpreter(
        `load aragonos
aragonos:new-token "first" FIRST @me => [$first] -?!> $failed
aragonos:new-token "second" SECOND @me => [$second]`,
        client,
      );
      const sent: TransactionAction[] = [];
      await interpreter.evm.interpret(interpreter.script, async (action) => {
        sent.push(action as TransactionAction);
        return {
          status: sent.length === failedStep + 1 ? "reverted" : "success",
        };
      });
      expect(interpreter.getBinding("$failed", BindingsSpace.USER)).to.equal(
        true,
      );
      const factory = sent[0].to!;
      const nonce = await client.getTransactionCount({ address: factory });
      // Only a revert of the first call undoes the factory's CREATE.
      const expected = getContractAddress({
        from: factory,
        nonce: BigInt(nonce + failedStep),
      });
      expect(sent.at(-1)?.to).to.equal(expected);
      expect(interpreter.getBinding("$second", BindingsSpace.USER)).to.equal(
        expected,
      );
    });
  }

  it("should fail when passing an invalid token decimals value", async () => {
    const invalidDecimals = "invalidDecimals";
    const interpreter = createAragonScriptInterpreter([
      `new-token "a new token" ANT @nextApp ${invalidDecimals} => [$token]`,
    ]);
    const c = findAragonOSCommandNode(interpreter.ast, "new-token")!;
    const error = new CommandError(
      c,
      `[decimals] must be a number, got ${invalidDecimals}`,
    );

    await expectThrowAsync(() => interpreter.interpret(), error);
  });

  it("should fail when passing an invalid controller", async () => {
    const invalidController = "false";
    const interpreter = createAragonScriptInterpreter([
      `new-token "a new token" ANT ${invalidController} => [$token]`,
    ]);
    const c = findAragonOSCommandNode(interpreter.ast, "new-token")!;
    const error = new CommandError(
      c,
      `<controller> must be a valid address, got ${invalidController}`,
    );

    await expectThrowAsync(() => interpreter.interpret(), error);
  });

  it("should fail when passing an invalid transferable flag", async () => {
    const invalidTransferable = "an-invalid-value";
    const interpreter = createAragonScriptInterpreter([
      `new-token "a new token" ANT @nextApp 18 ${invalidTransferable} => [$token]`,
    ]);
    const c = findAragonOSCommandNode(interpreter.ast, "new-token")!;
    const error = new CommandError(
      c,
      `[transferable] must be a boolean, got ${invalidTransferable}`,
    );

    await expectThrowAsync(() => interpreter.interpret(), error);
  });
});
