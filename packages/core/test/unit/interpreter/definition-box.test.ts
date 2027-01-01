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
  it("names a chain, and what only the chain knows by its parameter", async () => {
    const go = `# Move $n to $to.
def go [n: uint256  to: chain] (
  exec ${A} "f(uint256)" $n
)`;
    for (const to of ["8453", "base"])
      expect((await ran(`${go}\ngo 1 ${to}`))[0].title).toBe("Move 1 to Base");
  });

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

describe("A helper in the title of a box", () => {
  const titled = async (title: string, values = "5 true", before = "") => {
    const [box] = await ran(
      `${before}# ${title}\ndef f [n: uint256  on: bool --memo: string = none] (\n  exec ${A} "a()"\n)\nf ${values}`,
    );
    return [box.title, box.fields?.map(([name]) => name).join(" "), box.state];
  };

  it("is replaced by its result, and what it is given is listed", async () => {
    expect(await titled("@ifElse($on ? Approve : Revoke) $n.")).toEqual([
      "Approve 5",
      "on memo",
      "done",
    ]);
    expect(
      (await titled("@ifElse($on ? Approve : Revoke) $n", "5 false"))[0],
    ).toBe("Revoke 5");
    expect((await titled("Half is @num($n / 2), (not @me) a@b.c"))[0]).toBe(
      "Half is 2.5, (not @me) a@b.c",
    );
    expect(
      (
        await titled('Say @str("a) $n") @ifElse($n > @num(2 + 2) ? hi : no)')
      )[0],
    ).toBe("Say a) $n hi");
  });

  it("may be one that the script defines, made of those that may", async () => {
    const twice = "def @twice [x: number] number @num($x * 2)\n";
    expect((await titled("Twice: @twice($n)", "5 true", twice))[0]).toBe(
      "Twice: 10",
    );
    const mine = "def @mine [x: number] any @me\n";
    expect((await titled("Mine: @mine($n)", "5 true", mine))[0]).toBe(
      "Mine: 5",
    );
  });

  it("may be one of its own module, whatever the script calls by that name", async () => {
    const [box] = await ran(
      `def @twice [x: number] number 0\ndef module m (\n  def @twice [x: number] number @num($x * 2)\n  # Twice @twice($n)\n  def f [n: number] (\n    exec ${A} "a()"\n  )\n)\nm:f 4`,
    );
    expect(box.title).toBe("Twice 8");
  });

  it("sees no variable of the script, and changes none", async () => {
    expect(
      (await titled("Say @str($secret)", "5 true", "set $secret 1\n"))[0],
    ).toBe("Say @str($secret)");
  });

  it("shows the values it was given when it fails or may not be used", async () => {
    for (const title of [
      "@ipfs($n)",
      "@num($n / 0)",
      "@num!($n)",
      "@nope($n)",
      "@nope:nope($n)",
      "@num($n",
    ])
      expect((await titled(`Do ${title}`))[0]).toBe(
        title === "@num($n" ? "Do @num(5" : "Do 5",
      );
    expect(await titled("Say @str($memo) now")).toEqual([
      "Say none now",
      "n on memo",
      "done",
    ]);
  });

  it("makes no link and is cut when it is long", async () => {
    const [title] = await titled(
      "Say @str($memo)",
      '5 true --memo "[now](https://evil.example)"',
    );
    expect(title).toBe("Say now(https:/evil.example)");
    const [long] = await titled(
      "Say @str($memo)",
      `5 true --memo "${"x".repeat(500)}"`,
    );
    expect(long.length).toBeLessThan(210);
  });
});

describe("The box of a smart batch", () => {
  const smart = async (body: string, before = "") => {
    const [box] = await ran(
      `${before}\nbatch !(\nset $live! ${A}::!{owner()(address)}\n${body}\n)`,
    );
    expect(box.title).toBe("Smart batch on Ethereum");
    const [state, ...held] = box.detail!.split("\n\n");
    expect(state).toBe("Confirmed in block 7");
    return held;
  };
  const pay = (title: string) => `# ${title}
def pay [who!: address  n: uint256 = 1] (
  exec ${A} "f(address,uint256)" $who! $n
)`;

  it("says its commands, as a plain batch does", async () => {
    expect(await smart(`exec ${B} "g()"\nexec $live! "f()"`)).toEqual([
      `Call g on ${B} and Call f on a contract`,
    ]);
    const many = ["a", "b", "c", "d", "e"].map((f) => `exec ${B} "${f}()"`);
    expect((await smart(many.join("\n")))[0]).toEndWith("and 2 more");
  });

  it("says apart what depends on a condition decided on chain", async () => {
    const guarded = `if @bool!($live! == ${B}) (\n  exec ${B} "g()"\n)`;
    expect(await smart(`exec ${B} "f()"\n${guarded}`)).toEqual([
      `Call f on ${B}`,
      `If a condition holds when it runs: Call g on ${B}`,
    ]);
    expect(await smart(guarded)).toEqual([
      `If a condition holds when it runs: Call g on ${B}`,
    ]);
  });

  it("tells its commands how they ended", async () => {
    const send = { to: A, data: "0x01020304" } as const;
    const run = runTasks(
      {
        prove: async ({ report }) => {
          const task = report.task("Prove");
          await task.work("prove it", async () => 1);
          return task.send("send it", send);
        },
        bridge: async ({ report }) =>
          report
            .task("Bridge")
            .send("send it", send)
            .wait(1, {
              read: () => async () => ({ detail: "Arrived", end: "done" }),
            }),
      },
      "batch !(\nstub:prove\nstub:bridge\n)",
    );
    await run.done;
    const ended = boxes(run).map(({ title, detail, state }) => [
      title,
      detail!.split("\n")[0],
      state,
    ]);
    expect(ended).toContainEqual(["Prove", "Confirmed", "done"]);
    expect(ended).toContainEqual(["Bridge", "Arrived", "done"]);
  });

  it("forgets a command that refused", async () => {
    const refused = `exec ${B} "g()"\nexec ${B} "g(uint256)" =!> $no`;
    expect(await smart(refused)).toEqual([`Call g on ${B}`]);
  });

  it.each([
    ["Pay $who", "Pay a who"],
    ['Pay @orElse($who "an account")', "Pay an account"],
    ["Pay @orElse(@str($who) someone)", "Pay someone"],
    ["Pay @orElse($who $n)", "Pay 1"],
  ])(
    "puts what a title has for a value nobody knows: %s",
    async (title, said) => {
      const [held] = await smart("pay $live!", pay(title));
      expect(held).toBe(`${said} (call f on ${A})`);
    },
  );

  it("keeps what the title has when the value is known", async () => {
    const title = 'Move to @orElse($to "a chain")';
    const go = `# ${title}
def go [to: chain] (
  exec ${A} "f(uint256)" 1
)`;
    expect((await ran(`${go}\ngo 8453`))[0].title).toBe("Move to Base");
  });
});
