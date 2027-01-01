import { expect, it } from "bun:test";
import { padHex, zeroAddress } from "viem";
import { openView } from "../../scripts/session/view";
import { loadFixture, playback } from "./samples";

const account = padHex("0xbeef", { size: 20 });
it("serves only the pinned revision and closes its disposable read node", async () => {
  const view = await openView(
    {
      [account]: {
        balance: "0x23",
        nonce: "0x2",
        code: "0x465f5260205ff3",
        storage: { "0x01": "0x02" },
      },
    },
    3,
  );
  try {
    expect(await view.read("eth_blockNumber", [])).toBe("0x3");
    expect(
      await view.read("eth_getBlockByNumber", ["0x3", false]),
    ).toMatchObject({ number: "0x3" });
    expect(await view.read("eth_getBalance", [account, "latest"])).toBe("0x23");
    expect(await view.read("eth_getTransactionCount", [account, "0x3"])).toBe(
      "0x2",
    );
    expect(await view.read("eth_getStorageAt", [account, "0x1", "0x3"])).toBe(
      padHex("0x02"),
    );
    expect(
      await view.read("eth_call", [{ to: account, data: "0x" }, "0x3"]),
    ).toBe(padHex("0x7a69"));
    await expect(
      view.read("eth_getBalance", [account, "0x2"]),
    ).rejects.toThrow();
    await expect(
      view.read("anvil_setBalance", [zeroAddress, "0x1"]),
    ).rejects.toThrow();
  } finally {
    view.close();
  }
});
it("rejects a client different from the one used for qualification", async () => {
  const fixture = await loadFixture("kernel");
  const client = await playback(fixture);
  await expect(
    openSession(":memory:", fixture, { ...client, digest: padHex("0x00") }),
  ).rejects.toThrow(/Requalify/);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSession } from "../../scripts/session/operator";

const second = padHex("0xdead", { size: 20 });
it("commits once, recovers, and charges a reverting batch on the next revision", async () => {
  const folder = mkdtempSync(join(tmpdir(), "native-payments-"));
  const path = join(folder, "wallet.sqlite");
  const fixture = await loadFixture("kernel");
  const { seed } = fixture;
  const client = await playback(fixture);
  const execute = client.execute;
  const attempts: string[] = [];
  client.execute = async (initial, raw, revision) => {
    attempts.push(raw);
    return attempts.length === 1 ? "dropped" : execute(initial, raw, revision);
  };
  let session = await openSession(path, fixture, client);
  try {
    const before = session.info();
    const input = {
      sessionId: before.sessionId,
      account: seed.account,
      maxFeeWei: "10000000000000000",
      calls: [
        { to: account, value: "7" },
        { to: second, value: "12" },
      ],
    };
    await expect(
      session.prepare({
        ...input,
        calls: [{ to: seed.entryPoint, value: "7" }],
      }),
    ).rejects.toThrow("Reserved recipient");
    const review = await session.prepare(input);
    expect(review.execution).toBe("success");
    const other = { ...input, calls: [{ to: account, value: "9" }] };
    const stale = await session.prepare(other);
    const cancel = AbortSignal.abort();
    await expect(
      session.commit(input, review.digest, cancel),
    ).rejects.toThrow();
    expect(session.info()).toEqual(before);
    const [first, duplicate, conflict] = await Promise.allSettled([
      session.commit(input, review.digest),
      session.commit(input, review.digest),
      session.commit(other, stale.digest),
    ]);
    if (first.status === "rejected") throw first.reason;
    expect(first.value.status).toBe("success");
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    expect(duplicate).toEqual(first);
    expect(conflict.status).toBe("rejected");
    expect(session.info().revision).toBe(1);
    expect(await session.read("eth_getBalance", [account, "latest"])).toBe(
      "0x7",
    );
    session.close();
    session = await openSession(path, fixture, client);
    expect(session.lookup(first.value.context)).toEqual(first.value);
    expect(await session.commit(input, review.digest)).toEqual(first.value);
    await expect(session.commit(other, review.digest)).rejects.toThrow();
    const failure = {
      ...input,
      calls: [input.calls[0], { to: second, value: "13" }],
    };
    const preview = await session.prepare(failure);
    expect(preview.execution).toBe("reverted");
    const failed = await session.commit(failure, preview.digest);
    expect(failed.status).toBe("reverted");
    expect(session.info().revision).toBe(2);
    expect(BigInt(session.info().nonce)).toBe(BigInt(before.nonce) + 2n);
    expect(BigInt(session.info().balance)).toBe(
      BigInt(before.balance) -
        19n -
        BigInt(first.value.fee) -
        BigInt(failed.fee),
    );
    expect(await session.read("eth_getBalance", [account, "latest"])).toBe(
      "0x7",
    );
  } finally {
    session.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

import { dispatch } from "../../scripts/session/operator";
import { serveSession } from "../../scripts/session/server";

it("confines the mutation endpoint to the selected host, origin and operator", async () => {
  const folder = mkdtempSync(join(tmpdir(), "native-rpc-"));
  const fixture = await loadFixture("kernel");
  const { seed } = fixture;
  const session = await openSession(
    join(folder, "test.sqlite"),
    fixture,
    await playback(fixture),
  );
  const { server, adapter } = serveSession(session, 0, "http://127.0.0.1:4174");
  const rpc = (method: string, params: unknown[], headers = {}) =>
    fetch(adapter.config.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  try {
    const input = {
      sessionId: adapter.config.sessionId,
      account: seed.account,
      maxFeeWei: "10000000000000000",
      calls: [{ to: account, value: "7" }],
    };
    expect(
      (await rpc("native_info", [input.sessionId]).then((r) => r.json()))
        .result,
    ).toEqual(session.info());
    expect(
      (
        await rpc("native_info", [input.sessionId], {
          Origin: "https://other.invalid",
        })
      ).status,
    ).toBe(403);
    expect(
      (await rpc("native_info", [input.sessionId], { Host: "other.invalid" }))
        .status,
    ).toBe(403);
    const { result: review } = await rpc("native_prepare", [input]).then((r) =>
      r.json(),
    );
    expect(review.execution).toBe("success");
    expect((await rpc("native_commit", [input, review.digest])).status).toBe(
      403,
    );
    expect(
      (
        await rpc("native_commit", [input, review.digest], {
          authorization: "Bearer wrong",
        })
      ).status,
    ).toBe(403);
    expect(
      (await rpc("eth_sendRawTransaction", ["0x"]).then((r) => r.json())).error,
    ).toBeDefined();
    expect(session.info().revision).toBe(0);
  } finally {
    server.stop(true);
    session.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
it("retries only the exact signed bytes after a confirmed drop", async () => {
  const sent: string[] = [];
  await expect(
    dispatch("0xab", (bytes) => {
      sent.push(bytes);
      return "dropped";
    }),
  ).rejects.toThrow();
  expect(sent).toEqual(["0xab", "0xab"]);
  await expect(
    dispatch("0xcd", async (bytes) => {
      sent.push(bytes);
      throw Error("Lost acknowledgement");
    }),
  ).rejects.toThrow();
  expect(sent).toEqual(["0xab", "0xab", "0xcd"]);
});

it("refuses a different system allocation and stops on a changed client or incomplete transition", async () => {
  const fixture = await loadFixture("kernel");
  const client = await playback(fixture);
  await expect(
    openSession(":memory:", fixture, { ...client, system: {} }),
  ).rejects.toThrow(/predeploy/i);
  for (const mismatch of [
    "changed client",
    "missing system code",
    "missing wallet",
  ]) {
    const broken = { ...client };
    const session = await openSession(":memory:", fixture, broken);
    try {
      const input = {
        sessionId: session.info().sessionId,
        account: fixture.seed.account,
        maxFeeWei: "10000000000000000",
        calls: [
          { to: account, value: "7" },
          { to: second, value: "12" },
        ],
      };
      const review = await session.prepare(input);
      if (mismatch === "changed client")
        broken.check = async () => {
          throw Error("client build changed");
        };
      else
        broken.execute = async (...args) => {
          const out = await client.execute(...args);
          if (out === "dropped") throw Error();
          delete out.final[
            mismatch === "missing wallet"
              ? fixture.seed.account.toLowerCase()
              : Object.keys(client.system)[0]
          ];
          return out;
        };
      await expect(session.commit(input, review.digest)).rejects.toThrow();
      expect(() => session.info()).toThrow(/stopped/i);
    } finally {
      session.close();
    }
  }
});
