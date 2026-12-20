import "../setup";
import { describe, expect, it } from "bun:test";
import { createInterpreter } from "@evmcrispr/test-utils/evml";

describe("frames chain registration", () => {
  for (const id of [1337, 31337]) {
    it(`still accepts local chain ${id} by id`, async () => {
      const interpreter = createInterpreter(
        `switch ${id}`,
        undefined as never,
        {
          chainId: 1,
        },
      );
      await interpreter.interpret();
      expect(await interpreter.evm.getChainId()).toBe(id);
    });
  }

  for (const key of [
    "altMempoolDevnet",
    "hegotaDevnet",
    "framesQuick",
    "framesMining",
    "framesAltMempool",
  ]) {
    it(`does not register ${key}`, async () => {
      const interpreter = createInterpreter(
        `load frames\nswitch ${key}`,
        undefined as never,
        { chainId: 1 },
      );
      await expect(interpreter.interpret()).rejects.toThrow(/chain/i);
      expect(await interpreter.evm.getChainId()).toBe(1);
    });
  }
});
