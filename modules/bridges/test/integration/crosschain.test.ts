import "../setup";
import { afterAll, describe, it } from "bun:test";
import { expect, getTransports, resetAnvil } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { mainnet } from "viem/chains";
import { mockAttesters } from "../../src/adapters/lib/cctpAttesters";
import { CCTP_MESSAGE_TRANSMITTER_V2 } from "../../src/addresses";
import {
  DAI_MAINNET,
  USDC_MAINNET,
  USDC_WHALE,
  WETH_MAINNET,
} from "../fixtures";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH_ARBITRUM = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const DAI_BASE = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";
const L2_BRIDGE = "0x4200000000000000000000000000000000000010";
const AMOUNT = 100_000_000n; // 100 USDC

/**
 * The end-to-end cross-chain story: bridge on the source fork, `switch` to
 * the destination chain, and claim there where the real transfer has to be
 * claimed (a mocked Circle attestation drives the real receiveMessage →
 * mint path). The others sim delivers on the switch.
 *
 * Runs against DRPC upstreams through the in-memory ethereumjs backend, so
 * it needs a VITE_DRPC_API_KEY.
 */
describe("Bridges > cross-chain simulation", () => {
  // The anvil network swap re-forks the shared node; restore the pinned
  // gnosis fork for whatever test file runs next.
  afterAll(async () => {
    await resetAnvil();
  });

  function createRunner() {
    const logs: string[] = [];
    const evm = new Interpreter(evml.registry, {
      account: USDC_WHALE,
      transports: getTransports(),
      onLog: (message: string) => logs.push(message),
    });
    evm.switchChainId(mainnet.id);
    return { evm, logs };
  }

  it("bridges USDC to Base and mints it on the destination fork", async () => {
    const { evm, logs } = createRunner();

    // A fresh address with no USDC on Base, so the minted amount is exact.
    const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";

    await evm.interpret(`load sim
load bridges
sim:fork --using anvil --as ${USDC_WHALE} (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2 --receiver ${recipient} --async true => [$tx]
  switch base
  sim:set-balance @me 1e18
  sim:expect @bool(@bridges:status($tx) == "pending")
  wait for $tx
  wait for $tx
  sim:expect @bool(@get(${USDC_BASE} "balanceOf(address)(uint256)" ${recipient}) == 0)
  sim:expect @bool(@bridges:status($tx) == "claimable")
  bridges:claim $tx
  sim:expect @bool(@bridges:status($tx) == "done")
  set $balance @get(${USDC_BASE} "balanceOf(address)(uint256)" ${recipient})
  sim:expect @bool($balance == ${AMOUNT})
)`);

    expect(
      logs.some((l) =>
        l.includes("The CCTP transfer from Ethereum to Base is on its way"),
      ),
      "the burn was detected on the source fork",
    ).to.be.true;
    expect(
      logs.some((l) => l.includes("left to claim")),
      "nothing is left to claim",
    ).to.be.false;
  }, 180_000);

  it("has the funds there on the next line, or what it takes to claim them", async () => {
    const { evm } = createRunner();
    const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    await evm.interpret(`load sim
load bridges
sim:fork --using revm --as ${USDC_WHALE} (
  sim:set-balance @me 10e18
  switch base
  sim:set-balance @me 1e18
  set $before @balance(ETH ${recipient})
  switch mainnet
  bridges:bridge 1e15 0x0000000000000000000000000000000000000000 to base --using NativeBridge --receiver ${recipient}
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2 --receiver ${recipient} => [$usdc]
  switch base
  sim:expect @bool(@balance(ETH ${recipient}) == @num($before + 1e15))
  sim:expect @bool(@bridges:status($usdc) == "claimable")
  bridges:claim $usdc
  sim:expect @bool(@get(${USDC_BASE} "balanceOf(address)(uint256)" ${recipient}) == ${AMOUNT})
)`);
  }, 180_000);

  it("refuses to wait for a withdrawal that takes days", async () => {
    const { evm } = createRunner();
    const error = await evm
      .interpret(`load sim
load bridges
sim:fork --on base --using revm (
  sim:set-balance @me 10e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to mainnet --using NativeBridge
)`)
      .then(
        () => "",
        (e) => e.message,
      );
    expect(error).to.include("a withdrawal from Base takes days");
  }, 180_000);

  const plain = `bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2`;
  const cctp = `${plain} --async true`;
  const native =
    "bridges:bridge 1e15 0x0000000000000000000000000000000000000000 to base --using NativeBridge --async true";
  const grouped = (second: string, checks: string) => `load sim
load bridges
sim:fork --using revm (
  sim:set-balance @me 10e18
  batch (
    ${cctp}
    ${second}
  ) $> $tx
  switch base
  sim:set-balance @me 1e18
  ${checks}
)`;

  it("does not pick one of two simulated burns by transaction hash", async () => {
    const { evm } = createRunner();
    const error = await evm
      .interpret(
        grouped(
          cctp,
          `sim:expect @bool(@bridges:status($tx) == "unknown")
  bridges:claim $tx --using CCTPv2`,
        ),
      )
      .then(
        () => "",
        (e) => e.message,
      );
    expect(error).to.include("several CCTPv2 transfers");
  }, 180_000);

  const named = (line: string, name: string) => `${line} => [${name}]`;
  const two = (checks: string) =>
    grouped(named(cctp, "$second"), checks).replace(
      `${cctp}\n`,
      `${named(cctp, "$first")}\n`,
    );

  it("tells two burns of one transaction apart, by name and by index", async () => {
    const { evm } = createRunner();
    await evm.interpret(
      two(`wait for $second
  sim:expect @bool(@bridges:status($tx 0) == "pending")
  sim:expect @bool(@bridges:status($tx 1) == "claimable")
  sim:expect @bool(@bridges:status($first) == "pending")
  bridges:claim $tx 1 --using CCTPv2 --from-chain mainnet
  sim:expect @bool(@bridges:status($second) == "done")
  sim:expect @bool(@bridges:status($tx 1 adapter:CCTPv2 fromChain:mainnet) == "done")
  sim:expect @bool(@bridges:status($first) == "pending")
  bridges:claim $first
  sim:expect @bool(@bridges:status($tx 0) == "done")`),
    );
  }, 180_000);

  it("refuses an index the transaction does not reach", async () => {
    for (const line of [
      "print @bridges:status($tx 2)",
      "bridges:claim $tx 2",
    ]) {
      const error = await createRunner()
        .evm.interpret(two(line))
        .then(
          () => "",
          (e) => e.message,
        );
      expect(error).to.include("holds 2 CCTPv2 transfers");
    }
  }, 180_000);

  it("keeps a delivered and a pending transfer of different bridges distinct", async () => {
    const { evm } = createRunner();
    await evm.interpret(
      grouped(
        named(native, "$ether"),
        `sim:expect @bool(@bridges:status($tx adapter:NativeBridge) == "pending")
  wait for $ether
  sim:expect @bool(@bridges:status($tx adapter:NativeBridge) == "done")
  sim:expect @bool(@bridges:status($tx adapter:CCTPv2) == "pending")
  bridges:claim $tx --using CCTPv2
  sim:expect @bool(@bridges:status($tx adapter:CCTPv2) == "done")`,
      ),
    );
  }, 180_000);

  it("requires a bridge name when one simulated transaction used two bridges", async () => {
    const { evm } = createRunner();
    const error = await evm
      .interpret(grouped(native, "print @bridges:status($tx)"))
      .then(
        () => "",
        (e) => e.message,
      );
    expect(error).to.include("several bridges");
  }, 180_000);

  it("enables only the attesters that are missing, in the box of the claim", async () => {
    const transmitter = CCTP_MESSAGE_TRANSMITTER_V2;
    const first = mockAttesters(3n)[0].address;
    for (const mode of ["anvil", "revm"]) {
      const { evm, logs } = createRunner();
      await evm.interpret(`load sim
load bridges
sim:fork --using ${mode} (
  ${plain} => [$transfer]
  switch base
  sim:set-balance @me 1e18
  set $manager @get(${transmitter} "attesterManager()(address)")
  sim:set-balance $manager 1e18
  switch base --as $manager (
    exec ${transmitter} "enableAttester(address)" ${first}
    exec ${transmitter} "setSignatureThreshold(uint256)" 3
  )
  bridges:claim $transfer
  sim:expect @bool(@bridges:status($transfer) == "done")
)`);
      const claim = logs.filter((l) => l.startsWith("Claim Ethereum"));
      expect(claim.join("\n")).to.include("(3/3)");
    }
  }, 180_000);

  it("can retry a CCTP claim after a batch reverts", async () => {
    const { evm } = createRunner();
    const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    await evm.interpret(`load sim
load bridges
sim:fork --using revm (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2 --receiver ${recipient} => [$tx]
  switch base --as ${recipient}
  sim:set-balance @me 1e18
  batch (
    bridges:claim $tx
    exec ${USDC_BASE} "transfer(address,uint256)" ${USDC_WHALE} ${AMOUNT + 1n}
  ) -?!> $failed
  sim:expect $failed
  sim:expect @bool(@get(${USDC_BASE} "balanceOf(address)(uint256)" @me) == 0)
  sim:expect @bool(@bridges:status($tx) == "claimable")
  batch (
    bridges:claim $tx
    exec ${USDC_BASE} "transfer(address,uint256)" ${USDC_WHALE} 1
  )
  sim:expect @bool(@bridges:status($tx) == "done")
  sim:expect @bool(@get(${USDC_BASE} "balanceOf(address)(uint256)" @me) == ${AMOUNT - 1n})
)`);
  }, 180_000);

  for (const mode of ["anvil", "revm"])
    it(`withdraws ether and a token from Base, claimed on Ethereum (${mode})`, async () => {
      const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
      const { evm, logs } = createRunner();

      await evm.interpret(`load sim
load bridges
switch base
sim:fork --using ${mode} (
  sim:set-balance @me 10e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to mainnet --using NativeBridge --receiver ${recipient} --async true => [$tx]
  switch base --as ${L2_BRIDGE} (
    sim:set-balance @me 1e18
    exec ${DAI_BASE} "mint(address,uint256)" ${USDC_WHALE} 5e18
  )
  bridges:bridge 5e18 ${DAI_BASE} to mainnet --using NativeBridge --receiver ${recipient} --async true $> $token
  switch mainnet
  sim:set-balance @me 1e18
  set $before @balance(ETH ${recipient})
  wait for $tx
  sim:expect @bool(@bridges:status($tx) == "claimable")
  bridges:claim $tx
  sim:expect @bool(@bridges:status($tx) == "done")
  set $expected @num($before + 1e18)
  sim:expect @bool(@balance(ETH ${recipient}) == $expected)
  set $dai @get(${DAI_MAINNET} "balanceOf(address)(uint256)" ${recipient})
  bridges:claim $token $> $claim
  sim:expect @bool($claim != $token)
  set $expectedDai @num($dai + 5e18)
  sim:expect @bool(@get(${DAI_MAINNET} "balanceOf(address)(uint256)" ${recipient}) == $expectedDai)
)`);
      expect(logs.join("\n")).to.not.include("left to claim");
    }, 180_000);

  for (const mode of ["anvil", "revm", "ethereumjs"])
    it(`withdraws ether and a token from Arbitrum, claimed on Ethereum (${mode})`, async () => {
      const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
      const weth = (token: string) =>
        `@get(${token} "balanceOf(address)(uint256)" ${recipient})`;
      const { evm, logs } = createRunner();

      await evm.interpret(`load sim
load bridges
switch arbitrum
sim:fork --using ${mode} (
  sim:set-balance @me 10e18
  exec ${WETH_ARBITRUM} "deposit()" --value 2e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to mainnet --using NativeBridge --receiver ${recipient} --async true => [$ether]
  wait 1
  bridges:bridge 2e18 ${WETH_MAINNET} to mainnet --using NativeBridge --receiver ${recipient} --async true $> $token
  set $remaining @balance(ETH @me)
  switch mainnet
  sim:set-balance @me 1e18
  wait for $ether
  sim:expect @bool(@bridges:status($ether) == "claimable")
  set $expected @num(@balance(ETH ${recipient}) + 1e18)
  bridges:claim $ether
  sim:expect @bool(@balance(ETH ${recipient}) == $expected)
  set $expectedWeth @num(${weth(WETH_MAINNET)} + 2e18)
  bridges:claim $token $> $claim
  sim:expect @bool(${weth(WETH_MAINNET)} == $expectedWeth)
  sim:expect @bool(@bridges:status($token) == "done")
  switch arbitrum
  sim:expect @bool(@balance(ETH @me) == $remaining)
)`);
      expect(logs.join("\n")).to.not.include("left to claim");
    }, 180_000);

  it("credits an Arbitrum ETH deposit once to the account in the message", async () => {
    const { evm } = createRunner();
    const depositor = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    await evm.interpret(`load sim
load bridges
sim:fork --using revm --as ${depositor} (
  switch arbitrum
  sim:set-balance @me 2e18
  switch mainnet
  sim:set-balance @me 10e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to arbitrum --using NativeBridge --async true => [$tx]
  switch arbitrum
  sim:expect @bool(@bridges:status($tx) == "pending")
  sim:expect @bool(@balance(ETH @me) == 2e18)
  wait for $tx
  sim:expect @bool(@bridges:status($tx) == "done")
  sim:expect @bool(@balance(ETH @me) == 3e18)
  wait for $tx
  switch mainnet
  switch arbitrum
  sim:expect @bool(@balance(ETH @me) == 3e18)
)`);
  }, 180_000);

  it("relays an Arbitrum WETH deposit through its own gateway", async () => {
    const { evm } = createRunner();
    const depositor = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    await evm.interpret(`load sim
load bridges
sim:fork --using revm --as ${depositor} (
  sim:set-balance @me 10e18
  exec ${WETH_MAINNET} "deposit()" --value 1e18
  bridges:bridge 1e18 ${WETH_MAINNET} to arbitrum --using NativeBridge => [$tx]
  switch arbitrum
  sim:expect @bool(@bridges:status($tx) == "done")
  sim:expect @bool(@get(${WETH_ARBITRUM} "balanceOf(address)(uint256)" @me) == 1e18)
)`);
  }, 180_000);

  it("recognizes an Arbitrum withdrawal executed inside a batch", async () => {
    const { evm } = createRunner();
    const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    await evm.interpret(`load sim
load bridges
switch arbitrum
sim:fork --using revm (
  sim:set-balance @me 10e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to mainnet --using NativeBridge --receiver ${recipient} --async true $> $tx
  switch mainnet --as ${recipient}
  sim:set-balance @me 1e18
  batch (
    bridges:claim $tx
    send ${USDC_WHALE} --value 1
  )
  sim:expect @bool(@bridges:status($tx) == "done")
)`);
  }, 180_000);

  it("has an ArbSys on a fork of Arbitrum it switches to", async () => {
    const { evm } = createRunner();
    await evm.interpret(`load sim
sim:fork --using revm (
  switch arbitrum
  sim:expect @bool(@get(0x0000000000000000000000000000000000000064 "arbChainID()(uint256)") == 42161)
  sim:expect @bool(@get(0x0000000000000000000000000000000000000064 "arbBlockNumber()(uint256)") > 0)
)`);
  }, 180_000);

  // Token contracts that reject a plain ETH payment cause the inner
  // relay to fail even though the messenger transaction succeeds.
  for (const [source, destination, receiver, claim] of [
    ["mainnet", "base", USDC_BASE, ""],
    ["base", "mainnet", USDC_MAINNET, "bridges:claim $tx"],
    [
      "base",
      "mainnet",
      USDC_MAINNET,
      "batch (\n    bridges:claim $tx\n    send @me --value 1\n  )",
    ],
  ]) {
    it(`detects a failed messenger relay on ${destination} ${claim || "in the line of the bridge"}`, async () => {
      const { evm } = createRunner();
      const error = await evm
        .interpret(`load sim
load bridges
switch ${source}
sim:fork --using revm (
  sim:set-balance @me 10e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to ${destination} --using NativeBridge --receiver ${receiver}${claim && " --async true"} => [$tx]
  switch ${destination}
  sim:set-balance @me 1e18
  ${claim}
  sim:expect @bool(@bridges:status($tx) == "done")
)`)
        .then(
          () => "",
          (e) => e.message,
        );
      expect(error).to.include("FailedRelayedMessage");
    }, 180_000);
  }

  it("claims a withdrawal in a batch", async () => {
    const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    const { evm } = createRunner();
    await evm.interpret(`load sim
load bridges
switch base
sim:fork --using revm (
  sim:set-balance @me 10e18
  bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to mainnet --using NativeBridge --receiver ${recipient} --async true $> $tx
  switch mainnet
  sim:set-balance @me 1e18
  set $expected @num(@balance(ETH ${recipient}) + 1e18)
  batch (
    bridges:claim $tx
    send ${recipient} --value 1
  )
  sim:expect @bool(@balance(ETH ${recipient}) == @num($expected + 1))
)`);
  }, 180_000);

  it("refuses to claim one twice, on another chain, or as another bridge's", async () => {
    const claims: [string, string][] = [
      ["bridges:claim $tx", "goes to Base; switch to it"],
      [
        "switch base\n  bridges:claim $tx --from-chain gnosis",
        "originated on Ethereum",
      ],
      ["print @bridges:status($tx fromChain:gnosis)", "originated on Ethereum"],
      ["print @bridges:status($tx CCTPv2 mainnet)", "invalid number"],
      [
        "print @bridges:status($tx adapter:Across)",
        "was made with CCTPv2, not Across",
      ],
      [
        "switch base\n  bridges:claim $tx --using Across",
        "was made with CCTPv2, not Across",
      ],
      [
        "switch base\n  sim:set-balance @me 1e18\n  bridges:claim $tx\n  bridges:claim $tx",
        "has already arrived",
      ],
    ];
    for (const [claim, reason] of claims) {
      const { evm } = createRunner();
      const err: Error = await evm
        .interpret(`load sim
load bridges
sim:fork --using revm --as ${USDC_WHALE} (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2 $> $tx
  ${claim}
)`)
        .then(
          () => new Error("it did not fail"),
          (e) => e,
        );
      expect(err.message).to.include(reason);
    }
  }, 180_000);

  it("bridges USDC to Arbitrum over CCIP 2.0 and credits it on the destination fork", async () => {
    // USDC is a token CCIP carries from Ethereum to Arbitrum (LINK's pool
    // does not serve that lane: ChainNotAllowed); the 2.0 message names
    // Arbitrum's USDC itself.
    const USDC_ARBITRUM = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
    const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    const { evm, logs } = createRunner();

    await evm.interpret(`load sim
load bridges
sim:fork --using anvil --as ${USDC_WHALE} (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to arbitrum --using CCIP --receiver ${recipient}
  switch arbitrum
  set $balance @get(${USDC_ARBITRUM} "balanceOf(address)(uint256)" ${recipient})
  sim:expect @bool($balance == ${AMOUNT})
)`);

    expect(
      logs.some((l) => l.includes("couldn't decode the CCIP token transfer")),
      "the 2.0 message was decoded",
    ).to.be.false;
  }, 240_000);

  it("fails fast with a balance error when the sim sender lacks the token", async () => {
    // Fresh EOA with no USDC on mainnet.
    const broke = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
    const logs: string[] = [];
    const evm = new Interpreter(evml.registry, {
      account: broke,
      transports: getTransports(),
      onLog: (message: string) => logs.push(message),
    });
    evm.switchChainId(mainnet.id);

    let error: Error | undefined;
    try {
      await evm.interpret(`load sim
load bridges
sim:fork --using ethereumjs --as ${broke} (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2
)`);
    } catch (e) {
      error = e as Error;
    }
    expect(error, "the bridge should fail the simulation").to.not.be.undefined;
    expect(error!.message).to.include("holds 0 USDC on Ethereum");
    expect(error!.message).to.not.include("Transaction reverted");
  }, 180_000);

  it("says what is left to claim or to be delivered", async () => {
    for (const [bridge, said] of [
      ["CCTPv2", "1 bridge transfer is on its way to Base"],
      [
        "CCIP", // CCIP carries USDC over CCTP, whose burn is seen too.
        "2 bridge transfers are on their way to Arbitrum",
      ],
    ]) {
      const { evm, logs } = createRunner();
      await evm.interpret(
        `load sim
load bridges
sim:fork --using anvil --as ${USDC_WHALE} (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to arbitrum --using ${bridge} --async true
)`.replace("arbitrum", bridge === "CCIP" ? "arbitrum" : "base"),
      );
      expect(logs.join("\n")).to.include(said);
    }
  }, 180_000);

  it("says what is left to claim once it can be", async () => {
    const { evm, logs } = createRunner();
    await evm.interpret(`load sim
load bridges
sim:fork --using revm (
  bridges:bridge ${AMOUNT} ${USDC_MAINNET} to base --using CCTPv2 --async true => [$tx]
  sim:trigger $tx ready
  switch base
)`);
    expect(logs.join("\n")).to.include(
      "1 bridge transfer is left to claim on Base",
    );
  }, 180_000);
});
