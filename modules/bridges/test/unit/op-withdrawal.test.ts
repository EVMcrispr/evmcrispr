import { describe, expect, it } from "bun:test";
import { base, mainnet } from "viem/chains";
import { opTargetChain } from "../../src/adapters/lib/opWithdrawal";
import { OP_ROUTES } from "../../src/addresses";

const FACTORY = "0x43edB88C4B80fDD2AdFF2412A7BebF9dF42cB40e";

describe("Bridges > OP Stack withdrawals > target chain", () => {
  it("names the dispute game factory the portal accepts", async () => {
    const asked: unknown[] = [];
    const l1 = {
      readContract: async (args: any) => {
        asked.push(args.address);
        return FACTORY;
      },
    } as any;
    const route = OP_ROUTES[base.id];

    const chain = await opTargetChain(l1, base, route);

    // viem's op-stack actions read it from here to find the proof; without
    // it they threw before any withdrawal could be proven.
    expect(chain.contracts.disputeGameFactory[mainnet.id].address).toBe(
      FACTORY,
    );
    expect(asked).toEqual([route.portal]);
    expect(chain.contracts.portal[mainnet.id].address).toBe(route.portal);
    expect(chain.contracts.l1StandardBridge[mainnet.id].address).toBe(
      route.l1Bridge,
    );
    expect((chain as { id?: number }).id).toBe(base.id);
  });
});
