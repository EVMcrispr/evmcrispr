import { describe, expect, it } from "bun:test";
import {
  defineCommand,
  defineHelper,
  defineModule,
  text,
} from "@evmcrispr/sdk";
import "../../setup.js";
import { createEvml } from "../../../src/evml/tag";

/** What ran, in order. */
let log: string[] = [];

const slow = (name: string, switchesChain = false) =>
  defineHelper({
    name,
    description: name,
    returnType: "string",
    args: [],
    switchesChain,
    async run() {
      log.push(`${name} starts`);
      await Bun.sleep(1);
      log.push(`${name} ends`);
      return text(name);
    },
  });

const collect = defineCommand({
  name: "collect",
  description: "collect",
  args: [{ name: "values", type: "any", rest: true, description: "values" }],
  async run(_module, { values }) {
    log.push(values.join(" "));
  },
});

const Stub = defineModule({
  name: "stub",
  commands: { collect: { load: async () => ({ default: collect }) } } as any,
  helpers: {
    near: { load: async () => ({ default: slow("near") }) },
    far: {
      load: async () => ({ default: slow("far", true) }),
      switchesChain: true,
    },
  } as any,
});

async function run(line: string): Promise<string[]> {
  log = [];
  const evml = createEvml({
    account: "0x000000000000000000000000000000000000dEaD",
  });
  evml.use(Stub);
  await evml.script(`load stub\n${line}`).interpret();
  return log;
}

describe("evaluation order of a command's arguments", () => {
  it("evaluates them side by side", async () => {
    expect(await run("stub:collect @stub:near() @stub:near()")).toEqual([
      "near starts",
      "near starts",
      "near ends",
      "near ends",
      "near near",
    ]);
  });

  it("evaluates them one after another beside a helper that changes the chain", async () => {
    expect(await run("stub:collect @stub:far() @stub:near()")).toEqual([
      "far starts",
      "far ends",
      "near starts",
      "near ends",
      "far near",
    ]);
  });
});
