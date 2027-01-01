import "../setup";
import { expect, it } from "bun:test";
import { startNode } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  pad,
  parseAbi,
  slice,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import { base, mainnet } from "viem/chains";
import { L2_MESSENGER } from "../../src/adapters/lib/opMessenger";
import {
  OP_L2_MESSAGE_PASSER,
  OP_L2_STANDARD_BRIDGE,
  OP_ROUTES,
} from "../../src/addresses";

const recipient = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";
const portal = OP_ROUTES[base.id].portal;
const reject = "0x000000000000000000000000000000000000dead";

// The source bridge calls the message passer, which logs a withdrawal
// paying the recipient directly. Both forks start from an empty local node.
const bridge = concatHex([
  "0x5f5f5f5f3473",
  OP_L2_MESSAGE_PASSER,
  "0x5af15000",
]);
const event = toEventSelector(
  "MessagePassed(uint256,address,address,uint256,uint256,bytes,bytes32)",
);
const data = encodeAbiParameters(
  [
    { type: "uint256" },
    { type: "uint256" },
    { type: "bytes" },
    { type: "bytes32" },
  ],
  [10n ** 18n, 200_000n, "0x", pad("0x01")],
);
const passer = concatHex([
  // Copy the event data from the end of the code, then LOG4.
  "0x60a060435f3973",
  recipient,
  "0x335f7f",
  event,
  "0x60a05fa400",
  data,
]);

// A messenger checks the portal's l2Sender during the relay. The portal
// fixture below returns storage slot 50, including on a callback.
const throughMessenger = concatHex([
  "0x60a060575f3973",
  recipient,
  "0x73",
  L2_MESSENGER,
  "0x5f7f",
  event,
  "0x60a05fa400",
  data,
]);
const messenger = (failed: boolean) =>
  concatHex([
    // staticcall(caller) and revert if its answer is not the L2 messenger.
    "0x60205f5f5f335afa505f5173",
    L2_MESSENGER,
    "0x146027575f5ffd5b7f",
    keccak256("0x"),
    "0x7f",
    toEventSelector(
      failed ? "FailedRelayedMessage(bytes32)" : "RelayedMessage(bytes32)",
    ),
    "0x5f5fa200",
  ]);

async function simulate(source: string, body: string, mode = "revm") {
  const node = await startNode();
  try {
    const evm = new Interpreter(evml.registry, {
      account: "0x00000000000000000000000000000000000a11ce",
      chainId: base.id,
      transports: { [base.id]: http(node.url), [mainnet.id]: http(node.url) },
    });
    await evm.interpret(`load sim
load bridges
sim:fork --using ${mode} (
  sim:set-code ${OP_L2_STANDARD_BRIDGE} ${bridge}
  sim:set-code ${OP_L2_MESSAGE_PASSER} ${source}
  sim:set-balance @me 10e18
  bridges:bridge 1e18 ${zeroAddress} to mainnet --using NativeBridge --receiver ${recipient} --async true => [$tx]
  switch mainnet
  sim:set-balance @me 1e18
  sim:set-storage-at ${portal} ${toHex(50, { size: 32 })} 0xdead
  sim:set-code ${portal} 0x6032545f5260205ff3
  ${body}
)`);
  } finally {
    node.kill();
  }
}

// A failed attempt must leave no extra ETH at the fork's message escrow.
const escrow = slice(
  keccak256(
    concatHex([
      portal,
      encodeFunctionData({
        abi: parseAbi([
          "function deliver(uint256,address,address,uint256,bytes)",
        ]),
        args: [0n, OP_L2_STANDARD_BRIDGE, recipient, 10n ** 18n, "0x"],
      }),
    ]),
  ),
  12,
);

for (const mode of ["revm", "ethereumjs"])
  for (const retry of ["direct", "batch"])
    it(`rolls back a batched OP withdrawal and allows a ${retry} retry (${mode})`, async () => {
      await simulate(
        passer,
        `sim:set-code ${reject} 0x60006000fd
  wait for $tx
  sim:expect @bool(@bridges:status($tx) == "claimable")
  batch (
    bridges:claim $tx
    send ${reject} --value 1
  ) -?!> $failed
  sim:expect $failed
  sim:expect @bool(@balance(ETH ${recipient}) == 0)
  sim:expect @bool(@balance(ETH ${escrow}) == 0)
  sim:expect @bool(@bridges:status($tx) == "claimable")
  ${
    retry === "direct"
      ? "bridges:claim $tx"
      : `batch (
    bridges:claim $tx
    send ${recipient} --value 1
  )`
  }
  sim:expect @bool(@balance(ETH ${recipient}) == ${retry === "direct" ? 10n ** 18n : 10n ** 18n + 1n})
  sim:expect @bool(@bridges:status($tx) == "done")
`,
        mode,
      );
    }, 30_000);

for (const failed of [false, true]) {
  it(`checks the messenger event in a batch (failed: ${failed})`, async () => {
    const run = simulate(
      throughMessenger,
      `sim:set-code ${recipient} ${messenger(failed)}
  batch (
    bridges:claim $tx
    send @me --value 1
  )
  sim:expect @bool(@bridges:status($tx) == "done")
  sim:expect @bool(@balance(ETH ${recipient}) == 1e18)
  sim:expect @bool(@get(${portal} "l2Sender()(address)") == ${reject})`,
    );
    if (failed) await expect(run).rejects.toThrow("FailedRelayedMessage");
    else await run;
  }, 30_000);
}
