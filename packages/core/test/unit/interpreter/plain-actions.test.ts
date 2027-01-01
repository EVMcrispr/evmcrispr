import { expect, test } from "bun:test";
import { zeroAddress } from "viem";
import { createEvml } from "../../../src/evml/tag";
import { Interpreter } from "../../../src/interpreter/Interpreter";

const account = "0x1111111111111111111111111111111111111111";
const interpreter = () =>
  new Interpreter(createEvml().registry, { account, chainId: 1 });

test("the standard address constant resolves before a transaction is prepared", async () => {
  const [action] = await interpreter().interpret(
    "send @ZERO_ADDRESS --value 1",
  );
  expect(action).toMatchObject({ to: zeroAddress, value: 1n });
});

test("an ordinary loop sends nothing after break or continue", async () => {
  const actions = await interpreter().interpret(`loop $i of [1 2 3 4] (
    if @bool($i == 1) (
      loop continue
    )
    send @me --value $i
    loop break
    send @me --value 100
  )`);
  expect(actions).toMatchObject([{ to: account, value: 2n }]);
});

test("rejects a text target before requesting chain state", async () => {
  await expect(
    interpreter().interpret(
      'set $target "wrong"\nset $n $target::{read()(uint256)}',
    ),
  ).rejects.toThrow("invalid target");
});
