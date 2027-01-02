import { describe, expect, it } from "bun:test";
import "../../setup.js";

import type { Action, ArgDef } from "@evmcrispr/sdk";
import {
  BindingsSpace,
  defineHelper,
  defineModule,
  evmlCommand,
  evmlHelper,
  Num,
  RevertError,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import { boxListener } from "@evmcrispr/test-utils/evml";
import { custom, encodeAbiParameters, encodeFunctionData } from "viem";
import { createEvml } from "../../../src/evml/tag";
import { Interpreter } from "../../../src/interpreter/Interpreter";
import { ACCOUNT, MINED } from "./tasks";

const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";

/** The commands and helpers of a module written in EVML, one in each file. */
const arg = (name: string, type = "address"): ArgDef => ({
  name,
  type,
  runtime: true,
});
const command = (
  argDefs: ArgDef[],
  body: string,
  name = "x",
  signature = argDefs.map((a) => `${a.name}!: ${a.type}`).join("  "),
) => ({
  load: async () => ({
    default: evmlCommand({
      source: `def module own (\n  # Do ${name}${argDefs.length ? ` to $${argDefs[0].name}` : ""}.\n  # More of it.\n  def ${name} [${signature}] (\n    ${body}\n  )\n)\n`,
      description: name,
      argDefs,
    }),
  }),
});
const helper = (name: string, argDefs: ArgDef[], rest: string, plain = "") => {
  const load = async () => ({
    default: evmlHelper({
      name,
      source: `def module own (\n  # ${name}\n  def @${name}! [${argDefs.map((a) => `${a.name}!: ${a.type}`).join("  ")}] ${rest}\n${plain})\n`,
      description: name,
      argDefs,
      batchable: false,
    }),
  });
  const said = { load, evml: true, hasArgs: argDefs.length > 0, argDefs };
  return { [name]: said, [`${name}!`]: { ...said, onchain: true } } as any;
};

const Own = defineModule({
  name: "own",
  configs: [{ name: "who", type: "address", default: B } as any],
  commands: {
    give: command([arg("target")], 'exec $target! "give()"', "give"),
    twice: command(
      [arg("target")],
      "own:give $target!\n    give $target!",
      "twice",
    ),
    keep: command(
      [arg("target")],
      'set $mine 5\n    exec $target! "keep(uint256)" $mine',
      "keep",
    ),
    sum: command(
      [arg("n", "number")],
      `exec ${A} "sum(uint256)" @double($n!)`,
      "sum",
    ),
    setting: command([], `exec ${A} "to(address)" $own:who`, "setting"),
    ask: command(
      [arg("target")],
      'exec $target! "ask() returns (bool)"',
      "ask",
    ),
    broken: command([arg("target")], 'exec $target! "f(uint256)"', "broken"),
    early: command(
      [arg("n", "number")],
      `loop $i of [1 2 3] (\n if @bool($i == $n!) (\n def return\n ) else (\n exec ${A} "f(uint256)" $i\n )\n )`,
      "early",
    ),
  },
  helpers: {
    ...helper("rate", [], "number 8", "  def @rate [] number 7\n"),
    ...helper("owner", [arg("c")], "address $c!::{owner()(address)}"),
    ...helper("ownerOfOwner", [arg("c")], "address @owner!(@owner!($c!))"),
    double: {
      load: async () => ({
        default: defineHelper({
          name: "double",
          args: [{ name: "n", type: "number" }],
          run: async (_, { n }) => n.mul(Num.fromBigInt(2n)),
        }),
      }),
      hasArgs: true,
    } as any,
  },
});

const chain = custom({
  request: async ({ method, params }: { method: string; params?: any }) => {
    if (method === "eth_chainId") return "0x1";
    if (method === "eth_blockNumber") return "0x9";
    if (method === "eth_getBlockByNumber")
      return {
        number: "0x9",
        hash: `0x${"cd".repeat(32)}`,
        timestamp: "0x1",
        transactions: [],
      };
    if (method === "eth_call")
      return encodeAbiParameters(
        [{ type: "address" }],
        [params[0].to.toLowerCase() === A ? B : A],
      );
    throw new Error(`unexpected RPC call: ${method}`);
  },
});

function run(
  script: string,
  send: (action: Action) => Promise<unknown> = async () => MINED,
) {
  const evml = createEvml({ account: ACCOUNT, transports: { 1: chain } });
  evml.use(Own);
  const boxes = new Map<string, Entry>();
  const sent: any[] = [];
  const interpreter = new Interpreter(evml.registry, {
    ...evml.config,
    onEntry: boxListener((entry) => boxes.set(entry.id, entry)),
  });
  const done = interpreter.interpret(`load own\n${script}`, async (action) => {
    sent.push(action);
    return send(action);
  });
  return {
    done,
    sent,
    boxes: () => [...boxes.values()],
    value: (name: string) => interpreter.getBinding(name, BindingsSpace.USER),
  };
}
const ran = async (...args: Parameters<typeof run>) => {
  const it = run(...args);
  await it.done;
  return it;
};
const call = (signature: string, ...args: unknown[]) => {
  const [, name, types] = /^(\w+)\((.*)\)$/.exec(signature) as string[];
  const inputs = types ? types.split(",").map((type) => ({ type })) : [];
  return encodeFunctionData({
    abi: [
      { type: "function", name, inputs, outputs: [], stateMutability: "view" },
    ],
    args,
  });
};

it("uses the explicit plain helper from a module file before deriving one", async () => {
  const { sent } = await ran(`exec ${A} "rate(uint256)" @own:rate()`);
  expect(sent).toMatchObject([{ to: A, data: call("rate(uint256)", 7n) }]);
});

describe("A command that a module has written in EVML", () => {
  it("sends its calls in one box, with its comment as the title", async () => {
    const { sent, boxes } = await ran(`own:give ${A}`);
    expect(sent).toMatchObject([{ to: A, data: call("give()") }]);
    expect(boxes()).toMatchObject([
      { title: `Do give to ${A}`, state: "done" },
    ]);
  });

  it("is the same in the next run, with what that one gives it", async () => {
    await ran(`own:give ${A}`);
    const { sent, boxes } = await ran(`own:give ${B}`);
    expect(sent).toMatchObject([{ to: B }]);
    expect(boxes()).toMatchObject([
      { title: `Do give to ${B}`, state: "done" },
    ]);
  });

  it("calls what is of its module, in EVML or not, and then of std", async () => {
    const script = `def exec [x: any] (
  print no
)
def give [x: any] (
  print no
)
def @double [x: any] number 0
own:twice ${A}
own:sum 4
own:setting`;
    const { sent } = await ran(script);
    expect(sent.map(({ data }) => data)).toEqual([
      call("give()"),
      call("give()"),
      call("sum(uint256)", 8n),
      call("to(address)", B),
    ]);
  });

  it("keeps its variables, and does not see those of the script", async () => {
    const { value } = await ran(`set $mine 1\nown:keep ${A}\nset $x $mine`);
    expect(String(value("$x"))).toBe("1");
  });

  it("returns early, from inside a loop", async () => {
    const { sent } = await ran("own:early 3");
    expect(sent.map(({ data }) => data)).toEqual([
      call("f(uint256)", 1n),
      call("f(uint256)", 2n),
    ]);
  });

  it("reports an error of its body at the line that calls it", async () => {
    await expect(run(`own:broken ${A}`).done).rejects.toThrow(
      /^own:broken\(2:0,2:53\): exec: .*expects 1 argument/,
    );
    await expect(run("own:give nope").done).rejects.toThrow(
      /^own:give\(2:0,2:13\): <target> is not a value for address/,
    );
  });

  it("is a line whose revert can be captured", async () => {
    const reverts = async () => {
      throw new RevertError("execution reverted");
    };
    const failed = await ran(
      `own:give ${A} -?!> $failed\nset $after 1`,
      reverts,
    );
    expect(failed.value("$failed")).toBe(true);
    expect(String(failed.value("$after"))).toBe("1");
    expect((await ran(`own:give ${A} -!> $f`, reverts)).value("$f")).toBe(true);
    expect((await ran(`own:give ${A} -?!> $f`)).value("$f")).toBe(false);
    await expect(run(`own:give ${A} -!> $f`).done).rejects.toThrow(
      "expected transaction to revert but it succeeded",
    );
  });

  it("does not take a revert for a refusal", async () => {
    await expect(
      run(`own:give ${A} =?!> $refused`, async () => {
        throw new RevertError("execution reverted");
      }).done,
    ).rejects.toThrow("execution reverted");
    expect((await ran(`own:broken ${A} =?!> $refused`)).value("$refused")).toBe(
      true,
    );
  });

  it("is named as itself in a smart batch, and reads a live value in place", async () => {
    const { sent } = await ran(
      `batch !(\n  own:give ${A}::!{owner()(address)}\n  own:twice ${B}::!{owner()(address)}\n)`,
    );
    expect(
      sent[0].plan.steps.map(({ label, line }: any) => [label, line]),
    ).toEqual([
      ["own:give", 3],
      // Read twice, so kept once.
      ["snapshot runtime value", undefined],
      ["own:twice", 4],
      ["own:twice", 4],
    ]);
  });
});

describe("What a command written in EVML returns", () => {
  const captured = (line: string, name = "$ok") =>
    ran(`batch !(\n  ${line}\n  exec ${B} "use(bool)" ${name}\n)`);

  it("is captured for the rest of a smart block, as with any command", async () => {
    const { sent } = await captured(`own:ask ${A} -> [$ok]`);
    const direct = await captured(`exec ${A} "ask() returns (bool)" -> [$ok]`);
    const [plan, wanted] = [sent[0].plan, direct.sent[0].plan];
    expect(plan.captures).toEqual(wanted.captures);
    expect(plan.steps[1].reads).toEqual([{ name: "ok", step: 0, word: 0 }]);
    expect(plan.steps[0].execution.outputParams).toHaveLength(1);
  });

  it("is captured under a name that its body uses too", async () => {
    const { sent } = await captured(`own:ask ${A} -> [$target]`, "$target");
    expect(sent[0].plan.captures).toMatchObject([{ name: "target", step: 0 }]);
  });

  it("is refused where there is not one, or no place to keep it", async () => {
    await expect(captured(`own:give ${A} -> [$ok]`)).rejects.toThrow(
      "return capture requires ABI outputs",
    );
    await expect(captured(`own:twice ${A} -> [$ok]`)).rejects.toThrow(
      "return capture takes the result of one call, and own:twice makes 2",
    );
    await expect(
      ran(
        `batch !(\n  if ${A}::!{open()(bool)} (\n    own:ask ${A} -> [$ok]\n  )\n)`,
      ),
    ).rejects.toThrow("return capture inside a runtime conditional");
    await expect(ran(`own:ask ${A} -> [$ok]`)).rejects.toThrow(
      "only valid inside a smart batch",
    );
  });
});

describe("A helper that a module has written in EVML", () => {
  it("reads now without `!`, its own module's helpers too", async () => {
    const { value } = await ran(
      `def @owner [x: any] number 0\nset $x @own:owner(${A})\nset $y @own:ownerOfOwner(${A})\nset $z [@own:owner(${A}) @own:owner(${B})]`,
    );
    expect(value("$x")).toBe(B);
    expect(value("$y")).toBe(A);
    expect(value("$z")).toEqual([B, A] as any);
  });

  it("is checked by an assertion with `!`", async () => {
    const { sent } = await ran(
      `batch !(\n  own:give ${A}\n  assert [@own:ownerOfOwner!(${A}) == ${A}]\n)`,
    );
    const [, check] = sent[0].plan.steps;
    // Both reads are in the assertion.
    expect(
      JSON.stringify(check, (_, v) =>
        String(v) === `${v}` && typeof v === "bigint" ? `${v}` : v,
      ).match(/8da5cb5b/g)?.length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("is refused where what it reads would be old", async () => {
    await expect(
      run(`batch (\n  own:give ${A}\n  set $x @own:owner(${A})\n)`).done,
    ).rejects.toThrow("helper @owner reads on-chain state at batch-build time");
  });

  it("says how many arguments it takes", async () => {
    await expect(run("set $x @own:owner()").done).rejects.toThrow(
      /invalid number of arguments/,
    );
  });
});
