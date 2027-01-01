import "../setup";
import { describe, expect, it } from "bun:test";
import { BindingsSpace } from "@evmcrispr/sdk";
import { getPublicClient } from "@evmcrispr/test-utils";
import { createInterpreter } from "@evmcrispr/test-utils/evml";
import { DAO } from "../fixtures";

/** These were released with the name of what they give as first argument. */
describe("AragonOS > the name of an output as first argument", () => {
  const run = async (line: string) => {
    const interpreter = createInterpreter(
      `load aragonos\naragonos:connect ${DAO.kernel} (\n  ${line}\n)`,
      getPublicClient(),
    );
    const actions = await interpreter.interpret();
    const named = interpreter.getBinding("$made", BindingsSpace.USER);
    expect(named).toBeString();
    return {
      actions: JSON.stringify(actions, (_, v) =>
        String(v) === "[object Object]" || Array.isArray(v) ? v : String(v),
      ),
      named,
    };
  };
  for (const [command, rest] of [
    ["new-dao", '"my-old-dao"'],
    ["new-token", '"Old" OLD @me'],
    ["install", "token-manager @aragonos:app(agent) false 1000e18"],
  ])
    it(`${command} still takes it`, async () => {
      expect(await run(`aragonos:${command} $made ${rest}`)).toEqual(
        await run(`aragonos:${command} ${rest} => [$made]`),
      );
    });
});
