import { describe, expect, test } from "bun:test";
import {
  experimentalModuleChains,
  moduleChains,
} from "@evmcrispr/modules/chains";
import { networks } from "../../src/config/rpc";

describe("networks", () => {
  test("the chains experimental modules declare are listed only with the flag on", () => {
    const off = networks(false);
    const on = networks(true);
    const experimental = experimentalModuleChains.map((c) => c.id);
    // eez's own chain, which viem does not know.
    expect(experimental).toContain(699169);
    expect(off.chains.some((c) => c.id === 699169)).toBe(false);
    expect(off.rpcUrls[699169]).toBeUndefined();
    expect(on.chains.some((c) => c.id === 699169)).toBe(true);
    expect(on.rpcUrls[699169]).toBeDefined();
    // The flag only adds chains: of those modules declare, only
    // experimental modules' own.
    const offIds = off.chains.map((c) => c.id);
    const declared = moduleChains.map((c) => c.id);
    expect(on.chains.map((c) => c.id)).toEqual(expect.arrayContaining(offIds));
    for (const { id } of on.chains)
      if (!offIds.includes(id) && declared.includes(id))
        expect(experimental).toContain(id);
  });
});
