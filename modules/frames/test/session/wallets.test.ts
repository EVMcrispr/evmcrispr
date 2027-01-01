import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { createWalletClient, http, padHex } from "viem";
import {
  createNativeHost,
  type NativeStatus,
  recoverNative,
} from "../../../accounts/src";
import Sim from "../../../sim/src";
import { openSession } from "../../scripts/session/operator";
import { serveSession } from "../../scripts/session/server";
import { loadFixture, playback } from "./samples";

const first = padHex("0xbeef", { size: 20 });
const second = padHex("0xdead", { size: 20 });
const denied = padHex("0x9992", { size: 20 });
for (const profile of [
  "kernel",
  "nexus",
  "plain",
  "safe7579",
  "protected",
] as const) {
  it(`executes and inspects ${profile} via the real EVML module and persisted service`, async () => {
    const folder = mkdtempSync(join(tmpdir(), "local-frames-"));
    const fixture = await loadFixture(profile);
    const { seed } = fixture;
    const session = await openSession(
      join(folder, "test.sqlite"),
      fixture,
      await playback(fixture),
    );
    const { server, adapter } = serveSession(session, 0);
    try {
      const transport = http(adapter.config.rpcUrl, { retryCount: 0 });
      const wallet = createWalletClient({ transport, account: seed.owners[0] });
      const options = {
        chainId: 31337,
        sender: seed.owners[0],
        transports: { 31337: transport },
      };
      for (const k1 of seed.validator ? [false, true] : [false]) {
        const route = k1
          ? `--validator ${seed.validator}`
          : seed.threshold === 2
            ? `--signers [${seed.owners.slice(0, 2).join(" ")}]`
            : "";
        const statuses: NativeStatus[] = [];
        const host = createNativeHost(adapter, (status) =>
          statuses.push(status),
        );
        const tag = createEvml().use(host.module);
        const inspect = async () => {
          const output: string[] = [];
          await new Interpreter(tag.registry, {
            ...options,
            onOutput: (s) => output.push(s),
          }).interpret(`load accounts
print @accounts:inspect(${seed.account}${k1 ? ` ${seed.validator}` : ""})`);
          const { migration } = JSON.parse(output[0]);
          expect(migration.framesAvailable).toBeTrue();
          expect(migration.native.nonce).toBe(session.info().nonce);
          expect(migration.native.balance).toBe(session.info().balance);
        };
        await inspect();
        const payment = async (fail: boolean) => {
          const { revision } = session.info();
          const src = `load accounts
accounts:tx ${seed.account} --via frames ${route} --max-fee 10000000000000000 (
 send ${first} --value 7
 send ${fail && profile === "protected" ? denied : second} --value ${fail && profile !== "protected" ? 13 : 12}
)`;
          const simulated = await createEvml()
            .use(host.module, Sim)
            .with(options)
            .script(src)
            .simulate();
          if (fail) expect(simulated.error).toMatch(/rollback/i);
          else expect(simulated.error).toBeUndefined();
          expect(session.info().revision).toBe(revision);
          const run = tag
            .with(options)
            .script(src)
            .execute(wallet, {
              prepareChains: false,
              handlers: {
                async module(action, ctx) {
                  const prepared = await host.prepare(action);
                  expect(prepared.execution).toBe(
                    fail ? "reverted" : "success",
                  );
                  host.approve(action, prepared.digest);
                  return ctx.approveReviewed!(action);
                },
              },
            });
          if (fail) await expect(run).rejects.toThrow(/revert|rollback/i);
          else await run;
          const status = statuses.at(-1)!;
          expect(status).toMatchObject({
            state: "included",
            receipt: {
              revision: revision + 1,
              status: fail ? "reverted" : "success",
            },
          });
          expect(await recoverNative(adapter, status.context)).toEqual(status);
          expect(session.info().revision).toBe(revision + 1);
        };
        await payment(false);
        await payment(true);
        await inspect();
      }
    } finally {
      server.stop(true);
      session.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
}
