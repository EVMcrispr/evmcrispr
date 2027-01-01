import "../setup";
import { beforeAll, describe, it } from "bun:test";
import { join } from "node:path";
import type { RevertError } from "@evmcrispr/sdk";
import { failedAssertion } from "@evmcrispr/sdk/onchain";
import { expect } from "@evmcrispr/test-utils";
import { encodeFunctionData, pad, parseAbi, toHex } from "viem";
import {
  failure,
  L1_ID,
  L2_ID,
  readTestnets,
  runner,
  VALUE_RUNTIME,
} from "../forks";

/**
 * `sim:fork` composes what goes through EEZ proxies, on forks of Chiado and
 * ChiadoX. Each script installs the contracts it calls (a run re-forks the
 * chains it visits, so nothing deployed before it survives).
 */

/** A `Value` on each chain. */
const VALUE_L1 = "0x00000000000000000000000000000000000e2e11";
const VALUE_L2 = "0x00000000000000000000000000000000000E2e12";
/** Runtime `sstore(0, callvalue())`: keeps the value of the last call. */
const SINK_L2 = "0x00000000000000000000000000000000000e2E13";
const SINK_RUNTIME = "0x3460005500";

/** Install the contracts on both chains; the rollup's value is 99. */
const SETUP = `switch gnosisChiado (
    sim:set-code ${VALUE_L1} ${VALUE_RUNTIME}
  )
  switch chiadoX (
    sim:set-code ${VALUE_L2} ${VALUE_RUNTIME}
    sim:set-code ${SINK_L2} ${SINK_RUNTIME}
    exec ${VALUE_L2} setValue(uint256) 99
  )`;

const readValue = (address: string) => `@get(${address} "value()(uint256)")`;

/** A case for each fork that composes: both are to give the same. */
const onBoth = (
  name: string,
  run: (using: string) => Promise<void>,
  timeout: number,
) => {
  for (const using of ["revm", "anvil"])
    it(`${name} (${using})`, () => run(using), timeout);
};

describe("Eez > sim:fork composes calls through EEZ proxies", () => {
  beforeAll(() => {
    readTestnets();
  });

  onBoth(
    `runs a block on the rollup from Chiado`,
    async (using) => {
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:on chiadoX (
    exec ${VALUE_L2} setValue(uint256) 7
  )
  switch chiadoX (
    sim:expect @bool(${readValue(VALUE_L2)} == 7)
  )
)`);
    },
    300_000,
  );

  onBoth(
    `composes a call written by hand to a proxy, with no eez:on`,
    async (using) => {
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:deploy-proxy ${VALUE_L2}
  exec @eez:proxy(chiadoX ${VALUE_L2}) setValue(uint256) 8
  switch chiadoX (
    sim:expect @bool(${readValue(VALUE_L2)} == 8)
  )
)`);
    },
    300_000,
  );

  onBoth(
    `carries the ether of the call to the rollup`,
    async (using) => {
      await runner(L1_ID).interpret(`load sim
load eez
load contracts
sim:fork --using ${using} (
  ${SETUP}
  sim:set-balance @me 1e18
  eez:on chiadoX (
    exec ${SINK_L2} "deposit()" --value 12345
  )
  switch chiadoX (
    sim:expect @bool(@contracts:storageAt(${SINK_L2} 0) == ${pad(toHex(12345))})
  )
)`);
    },
    300_000,
  );

  // The calls that fail are written by hand: `eez:on` checks its own on the
  // other fork, and would stop before sending them.
  onBoth(
    `fails the Chiado transaction when the rollup call fails, and changes nothing there`,
    async (using) => {
      const err = await failure(
        runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:deploy-proxy ${VALUE_L2}
  exec @eez:proxy(chiadoX ${VALUE_L2}) "missing()"
)`),
      );
      expect(err?.message).to.include("Transaction failed");
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:on chiadoX (
    exec ${VALUE_L2} setValue(uint256) 7
  )
  exec @eez:proxy(chiadoX ${VALUE_L2}) "missing()" -!> $failed
  switch chiadoX (
    sim:expect @bool(${readValue(VALUE_L2)} == 7)
  )
)`);
    },
    300_000,
  );

  onBoth(
    `runs a block on Chiado from the rollup`,
    async (using) => {
      await runner(L2_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:on gnosisChiado (
    exec ${VALUE_L1} setValue(uint256) 9
  )
  switch gnosisChiado (
    sim:expect @bool(${readValue(VALUE_L1)} == 9)
  )
)`);
    },
    300_000,
  );

  onBoth(
    `fails the rollup transaction when a Chiado call carrying ether fails`,
    async (using) => {
      const err = await failure(
        runner(L2_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  sim:set-balance @me 1e18
  eez:deploy-proxy ${VALUE_L1}
  exec @eez:proxy(gnosisChiado ${VALUE_L1}) "missing()" --value 1000
)`),
      );
      // The call's own failure, not the composer's.
      expect(err?.message).to.include("Transaction failed");
      expect(err?.message).to.not.include("settling chain");
    },
    300_000,
  );

  onBoth(
    `asserts a rollup value from Chiado`,
    async (using) => {
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  assert [@eez:on!(chiadoX ${VALUE_L2}::!{value()(uint256)}) == 99]
)`);
    },
    300_000,
  );

  onBoth(
    `fails an assertion the rollup contradicts`,
    async (using) => {
      const err = await failure(
        runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  assert [@eez:on!(chiadoX ${VALUE_L2}::!{value()(uint256)}) == 98]
)`),
      );
      // Not any failure: the assertion's own, as the core reverts with it.
      let revert: unknown = err;
      while (revert && !(revert as RevertError).revertData)
        revert = (revert as Error).cause;
      expect(failedAssertion((revert as RevertError).revertData!)).to.be.a(
        "string",
      );
    },
    300_000,
  );

  onBoth(
    `refuses a nested block, which a fork cannot compose`,
    async (using) => {
      const err = await failure(
        runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:on chiadoX (
    eez:on gnosisChiado (
      exec ${VALUE_L1} setValue(uint256) 3
    )
  )
)`),
      );
      expect(err?.message).to.include("cannot be composed on a fork");
    },
    300_000,
  );

  it("says which forks can compose", async () => {
    const err = await failure(
      runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ethereumjs (
  eez:on chiadoX (
    exec ${VALUE_L2} setValue(uint256) 5
  )
)`),
    );
    expect(err?.message).to.include(
      "only a fork run --using revm or --using anvil can compose",
    );
  }, 300_000);

  // ── What a script reads of the other chain is its fork ────────────────

  for (const using of ["anvil", "revm", "ethereumjs"])
    it(`reads the other chain's fork with @eez:on (${using})`, async () => {
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  sim:expect @bool(@eez:on(chiadoX ${readValue(VALUE_L2)}) == 99)
  # And is back on its own afterwards, with what it had done there.
  exec ${VALUE_L1} setValue(uint256) 5
  sim:expect @bool(@eez:on(chiadoX @eez:on(gnosisChiado ${readValue(VALUE_L1)})) == 5)
  sim:expect @bool(${readValue(VALUE_L1)} == 5)
)`);
    }, 300_000);

  onBoth(
    `reads several chains in one expression, each on its fork`,
    async (using) => {
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  exec ${VALUE_L1} setValue(uint256) 5
  set [$a $b $c $d] [@eez:on(chiadoX ${readValue(VALUE_L2)}) ${readValue(VALUE_L1)} @eez:on(chiadoX ${readValue(VALUE_L2)}) ${readValue(VALUE_L1)}]
  sim:expect @bool($a == 99)
  sim:expect @bool($b == 5)
  sim:expect @bool($c == 99)
  sim:expect @bool($d == 5)
)`);
    },
    300_000,
  );

  onBoth(
    `evaluates a block on the other chain's fork`,
    async (using) => {
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:on chiadoX (
    exec ${VALUE_L2} setValue(uint256) @num(${readValue(VALUE_L2)} + 1)
  )
  switch chiadoX (
    sim:expect @bool(${readValue(VALUE_L2)} == 100)
  )
)`);
    },
    300_000,
  );

  onBoth(
    `checks a call on the other chain's fork before it is sent`,
    async (using) => {
      const err = await failure(
        runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  switch chiadoX (
    sim:set-code ${VALUE_L2} 0x5f5ffd
  )
  eez:on chiadoX (
    exec ${VALUE_L2} setValue(uint256) 7
  )
)`),
      );
      expect(err?.message).to.include(
        `the call to ${VALUE_L2} would revert on`,
      );
    },
    300_000,
  );

  onBoth(
    `leaves both clocks where they were after reading the other chain`,
    async (using) => {
      // Runtime that returns block.timestamp.
      const clock = `sim:set-code ${SINK_L2} 0x425f5260205ff3`;
      const now = `@get(${SINK_L2} "now()(uint256)")`;
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${clock}
  switch chiadoX (
    ${clock}
    wait 1d
  )
  wait 1d
  set $near ${now}
  set $far @eez:on(chiadoX ${now})
  set $far2 @eez:on(chiadoX ${now})
  set $far3 @eez:on(chiadoX ${now})
  sim:expect @bool(@num(${now} - $near) < 3600)
  sim:expect @bool(@num($far3 - $far) < 3600)
)`);
    },
    300_000,
  );

  onBoth(
    `composes a later call whose failure its caller ignores`,
    async (using) => {
      // Calls the address in the first word twice, with the 36 bytes that
      // follow and the 36 after those, and looks at neither result.
      const call = "5f5f60245f5f5f355af150";
      const twice = `0x602460205f37${call}602460445f37${call}00`;
      const set = (value: number) =>
        encodeFunctionData({
          abi: parseAbi(["function setValue(uint256)"]),
          args: [BigInt(value)],
        }).slice(2);
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  sim:set-code ${SINK_L2} ${twice}
  eez:deploy-proxy ${VALUE_L2}
  set $proxy @eez:proxy(chiadoX ${VALUE_L2})
  send ${SINK_L2} --data @abi.encodePacked("bytes12,address,bytes" 0x000000000000000000000000 $proxy 0x${set(7)}${set(8)})
  sim:expect @bool(@eez:on(chiadoX ${readValue(VALUE_L2)}) == 8)
)`);
    },
    300_000,
  );

  onBoth(
    `runs two writes of one transaction on the rollup, in order`,
    async (using) => {
      // Runtime `sstore(0, sload(0) * 10 + calldataload(4))`: a digit a call.
      const digits = "0x6004355f54600a02015f5500";
      // Calls the address in the first word with the 36 bytes that follow,
      // then with the 36 after those, and reverts if either fails.
      const call = "5f5f60245f5f5f355af1" + "15602957";
      const both = `0x602460205f37${call}602460445f37${call}005b5f5ffd`;
      const add = (digit: number) =>
        encodeFunctionData({
          abi: parseAbi(["function add(uint256)"]),
          args: [BigInt(digit)],
        }).slice(2);
      await runner(L1_ID).interpret(`load sim
load eez
load contracts
sim:fork --using ${using} (
  ${SETUP}
  switch chiadoX (
    sim:set-code ${SINK_L2} ${digits}
  )
  sim:set-code ${SINK_L2} ${both}
  eez:deploy-proxy ${SINK_L2}
  set $proxy @eez:proxy(chiadoX ${SINK_L2})
  send ${SINK_L2} --data @abi.encodePacked("bytes12,address,bytes" 0x000000000000000000000000 $proxy 0x${add(7)}${add(8)})
  switch chiadoX (
    sim:expect @bool(@contracts:storageAt(${SINK_L2} 0) == ${pad(toHex(78))})
  )
)`);
    },
    300_000,
  );

  onBoth(
    `refuses a proxy of a rollup the simulation does not fork`,
    async (using) => {
      const err = await failure(
        runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  eez:deploy-proxy ${VALUE_L2} --chain 3
  exec @eez:proxy(3 ${VALUE_L2}) setValue(uint256) 8
)`),
      );
      expect(err?.message).to.include("rollup 3");
      expect(err?.message).to.include("cannot be composed on a fork");
    },
    300_000,
  );

  for (const using of ["ethereumjs"])
    it(`says a contract's call to a proxy needs another fork (${using})`, async () => {
      // Calls the address in the first word with the rest of its calldata,
      // and reverts with what that reverts with.
      const forward =
        "0x60203603806020" + "5f375f5f825f5f5f355af13d5f5f3e601c573d5ffd5b00";
      const data = encodeFunctionData({
        abi: parseAbi(["function setValue(uint256)"]),
        args: [7n],
      });
      const err = await failure(
        runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  ${SETUP}
  sim:set-code ${SINK_L2} ${forward}
  eez:deploy-proxy ${VALUE_L2}
  set $proxy @eez:proxy(chiadoX ${VALUE_L2})
  send ${SINK_L2} --data @abi.encodePacked("bytes12,address,bytes" 0x000000000000000000000000 $proxy ${data})
)`),
      );
      expect(err?.message).to.include(
        "only a fork run --using revm or --using anvil can compose",
      );
    }, 300_000);

  onBoth(
    `calls as a proxy that exists, though the call is what creates it`,
    async (using) => {
      // Runtime that reverts unless its caller has code.
      const onlyContracts = "0x333b6008575f5ffd5b00";
      await runner(L1_ID).interpret(`load sim
load eez
sim:fork --using ${using} (
  switch chiadoX (
    sim:set-code ${SINK_L2} ${onlyContracts}
  )
  sim:set-balance 0x00000000000000000000000000000000000e2e99 1e18
  eez:deploy-proxy ${SINK_L2}
  switch --as 0x00000000000000000000000000000000000e2e99 (
    exec @eez:proxy(chiadoX ${SINK_L2}) ping()
  )
)`);
    },
    300_000,
  );

  it("runs the example of the guide", async () => {
    const guide = await Bun.file(
      join(
        import.meta.dir,
        "../../../../apps/evmcrispr-website/src/content/docs/guides/eez.md",
      ),
    ).text();
    const section = guide.slice(guide.indexOf("\n## Simulation\n"));
    const [, script] = /```evml\n([\s\S]*?)```/.exec(section)!;
    expect(script).to.include("sim:fork (");
    await runner(L1_ID).interpret(script);
  }, 300_000);
});
