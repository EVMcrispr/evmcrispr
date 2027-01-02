import { describe, expect, it } from "bun:test";
import { Interpreter, ModuleRegistry } from "../../../src";

const account = "0x1111111111111111111111111111111111111111";
for (const command of ['exec @me "f()"', "send @me --data 0x12345678"]) {
  describe(command, () => {
    const run = async (options = "") => {
      const [action] = await new Interpreter(new ModuleRegistry(), {
        account,
      }).interpret(`${command} ${options}`);
      if ("type" in action) throw new Error("expected a transaction");
      return action;
    };
    it("leaves unspecified fields unset", async () => {
      const action = await run();
      for (const key of [
        "nonce",
        "gas",
        "maxFeePerGas",
        "maxPriorityFeePerGas",
        "value",
        "from",
      ])
        expect(action).not.toHaveProperty(key);
    });
    it("keeps explicit zeroes", async () => {
      expect(
        await run(
          "--nonce 0 --gas 0 --value 0 --max-fee-per-gas 0 --max-priority-fee-per-gas 0",
        ),
      ).toMatchObject({
        nonce: 0,
        gas: 0n,
        value: 0n,
        maxFeePerGas: 0n,
        maxPriorityFeePerGas: 0n,
      });
    });
    it("forwards the sender, fees, amount and nonce independently", async () => {
      expect(
        await run(
          "--from @me --gas 50000 --value 2 --nonce 3 --max-fee-per-gas 9 --max-priority-fee-per-gas 4",
        ),
      ).toMatchObject({
        from: account,
        nonce: 3,
        gas: 50000n,
        value: 2n,
        maxFeePerGas: 9n,
        maxPriorityFeePerGas: 4n,
      });
    });
  });
}
