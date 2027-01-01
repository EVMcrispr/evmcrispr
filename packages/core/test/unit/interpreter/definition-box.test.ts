import { describe, expect, it } from "bun:test";
import "../../setup.js";

import { singleBlockCid } from "../../../src";
import { ACCOUNT, MINED, runTasks } from "./tasks";

const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";

const transfer = `# Transfer the ownership of $contract to $newOwner.
# The new owner must then accept it.
def give [contract: address  newOwner: address  note: string = none] (
  exec $contract "transferOwnership(address)" $newOwner
)`;

/** The boxes as they ended. */
const boxes = (run: ReturnType<typeof runTasks>) => [
  ...new Map(run.entries.map((entry) => [entry.id, entry])).values(),
];

const ran = async (script: string, options = {}) => {
  const run = runTasks({}, script, options);
  await run.done.catch(() => {});
  return boxes(run);
};

describe("The box of a command written in EVML", () => {
  it("has the comment as its title, with the values it names", async () => {
    expect(await ran(`${transfer}\ngive ${A} ${B}`)).toMatchObject([
      {
        title: `Transfer the ownership of ${A} to ${B}`,
        fields: [["note", "none"]],
        listed: true,
        state: "done",
        detail: "Confirmed in block 7",
        steps: [{ title: `call transferOwnership on ${A}`, state: "done" }],
      },
    ]);
  });

  it("has its name when there is no comment, and every value below", async () => {
    const [box] = await ran(
      `def module m (\n  def pay [who!: address --memo: string = hi] (\n    send $who! --value 1\n  )\n)\nm:pay ${A}`,
    );
    expect(box).toMatchObject({
      title: "m:pay",
      fields: [
        ["who", A],
        ["memo", "hi"],
      ],
    });
  });

  it("holds the calls that follow each other, and no other command", async () => {
    const found = await ran(`# Two and one
def f [] (
  exec ${A} "a()"
  set $x 1
  if true (
    exec ${A} "b()"
  )
  batch (
    exec ${A} "c()"
    exec ${A} "d()"
  )
  loop $i of [1 2] (
    exec ${A} "e()"
  )
)
f`);
    expect(found.map(({ title }) => title)).toEqual([
      "Two and one",
      expect.stringContaining("Batch of 2 calls"),
      "Two and one",
    ]);
    expect(found.map(({ steps }) => steps?.length)).toEqual([2, undefined, 2]);
    expect(found.every(({ state }) => state === "done")).toBe(true);
  });

  it("is the title of a batch that holds nothing else", async () => {
    const found = await ran(`${transfer}\nbatch (\n  give ${A} ${B}\n)`);
    expect(found.map(({ title }) => title)).toEqual([
      `Transfer the ownership of ${A} to ${B}`,
    ]);
  });

  it("belongs to the definition called, not to the one that calls it", async () => {
    const found = await ran(
      `${transfer}\n# Outer\ndef outer [] (\n  exec ${A} "a()"\n  give ${A} ${B}\n)\nouter`,
    );
    expect(found.map(({ title }) => title)).toEqual([
      "Outer",
      `Transfer the ownership of ${A} to ${B}`,
    ]);
  });

  it("fails with the call that fails, or with the line that throws", async () => {
    const two = `# Two\ndef f [] (\n  exec ${A} "a()"\n  exec ${A} "b()"\n)\nf`;
    let sent = 0;
    const [reverted] = await ran(two, {
      send: async () => (sent++ ? { status: "reverted" } : MINED),
    });
    expect(reverted).toMatchObject({
      state: "failed",
      detail: "The call reverted",
      steps: [{ state: "done" }, { state: "failed" }],
    });
    const [thrown] = await ran(two.replace('"b()"', "nonsense"));
    expect(thrown).toMatchObject({
      state: "failed",
      steps: [{ state: "done" }],
    });
  });

  it("ends well when its body returns early", async () => {
    const [box] = await ran(
      `# One\ndef f [] (\n  exec ${A} "a()"\n  def return\n  exec ${A} "b()"\n)\nf`,
    );
    expect(box).toMatchObject({ title: "One", state: "done" });
    expect(box.steps).toHaveLength(1);
  });

  it("does not run what the comment holds, nor show it as a link", async () => {
    const [box] = await ran(
      `# Pay $who [now](https://evil.example) @me $nobody for $who-ever.\ndef pay [who: address] (\n  send $who --value 1\n)\npay ${A}`,
    );
    expect(box.title).toBe(
      `Pay ${A} now(https:/evil.example) @me $nobody for ${A}-ever`,
    );
  });

  it("says an amount with its token, and one without limit", async () => {
    const pay = (amount: string) =>
      ran(
        `# Pay $n\ndef pay [n: uint256 of $t  t: address] (\n  exec $t "f(uint256)" $n\n)\npay ${amount} @address(0x0000000000000000000000000000000000000000)`.replace(
          /@address\((0x0+)\)/,
          "$1",
        ),
      );
    expect((await pay("2e18"))[0].title).toBe("Pay 2 ETH");
    expect((await pay(String(2n ** 256n - 1n)))[0].title).toBe(
      "Pay unlimited ETH",
    );
  });

  it("shows the bare number of a token that cannot be read, and still sends", async () => {
    const run = runTasks(
      {},
      `# Pay $n\ndef pay [n: uint256 of $v::{asset()(address)}  v: address] (\n  exec $v "f(uint256)" $n\n)\npay 5 ${ACCOUNT}`,
    );
    await run.done;
    expect(boxes(run)[0].title).toBe("Pay 5");
    expect(run.sent).toHaveLength(1);
  });

  it("names the module of a definition that somebody else published", async () => {
    const file =
      'def module gifts (\n  # Claim your reward.\n  def claim [from: address] (\n    exec $from "f()"\n  )\n  def all [who: address] (\n    claim $who\n  )\n)';
    const cid = await singleBlockCid(new TextEncoder().encode(file));
    const real = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(file)) as unknown as typeof fetch;
    try {
      const [box] = await ran(
        `load gifts>g --from ipfs://${cid}\ng:claim ${A}`,
      );
      expect(box).toMatchObject({
        title: "Claim your reward",
        fields: [
          ["from", A],
          ["written in", `the module gifts, ipfs://${cid}`],
        ],
      });
      // Also through another command of the module, and in a batch.
      const [inner] = await ran(
        `load gifts>g --from ipfs://${cid}\ng:all ${A}`,
      );
      expect(inner.fields?.[1][0]).toBe("written in");
      const [batch] = await ran(
        `load gifts>g --from ipfs://${cid}\nbatch (\n  g:claim ${A}\n)`,
      );
      expect(batch).toMatchObject({ title: "Claim your reward" });
      expect(batch.fields).toHaveLength(2);
      expect(batch.history?.[0]).toContain(`Call f on ${A}: waiting`);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("has none in a dry run or a simulation", async () => {
    expect(await ran(`${transfer}\ngive ${A} ${B}`, { send: null })).toEqual(
      [],
    );
    expect(await ran(`${transfer}\nstub:fork (\n  give ${A} ${B}\n)`)).toEqual(
      [],
    );
  });
});
