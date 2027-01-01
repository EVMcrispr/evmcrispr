import { describe, expect, it } from "bun:test";
import type { BatchContext, TransactionAction } from "@evmcrispr/sdk";
import { type Address, createPublicClient, custom } from "viem";
import { mainnet } from "viem/chains";
import { OpenBatch } from "../../../src/interpreter/open-batch";

const ACCOUNT: Address = "0x1111111111111111111111111111111111111111";
const call = (n: number): TransactionAction => ({
  to: ACCOUNT,
  data: `0x0${n}`,
});

/** A batch, and what its view does on the fork: calls made, calls taken back
 *  and transactions opened. */
function batchOf() {
  const calls: TransactionAction[] = [];
  const context: BatchContext = {
    name: "batch",
    hasActions: true,
    route: { chainId: 1, account: ACCOUNT, calls },
  };
  const did = { opened: 0, made: [] as string[], undone: 0, closed: 0 };
  const open = new OpenBatch({
    current: () => context,
    watch: (transport) => transport,
    open: async () => {
      did.opened++;
      let over = false;
      return {
        get over() {
          return over;
        },
        call: async (_from, action) => {
          did.made.push(action.data!);
        },
        undo: async (n) => {
          did.undone += n;
        },
        request: async () => "0x1",
        close: async () => {
          over = true;
          did.closed++;
        },
      };
    },
  });
  const chain = createPublicClient({
    chain: mainnet,
    transport: custom({ request: async () => "0x0" }),
  });
  const read = () => open.client(chain).getBalance({ address: ACCOUNT });
  return { calls, did, open, read };
}

describe("what a batch that is being built costs to read", () => {
  it("makes each call once, and nothing before the first read", async () => {
    const { calls, did, open, read } = batchOf();
    expect(await read()).toBe(0n);
    calls.push(call(1), call(2));
    expect(did.opened).toBe(0);
    expect(await read()).toBe(1n);
    await Promise.all([read(), read()]);
    calls.push(call(3));
    await read();
    expect(did).toEqual({
      opened: 1,
      made: ["0x01", "0x02", "0x03"],
      undone: 0,
      closed: 0,
    });
    await open.close();
    expect(did.closed).toBe(1);
  });

  it("takes back the calls of a line that was refused", async () => {
    const { calls, did, read } = batchOf();
    calls.push(call(1), call(2));
    await read();
    calls.length = 1;
    calls.push(call(3));
    await read();
    expect(did.undone).toBe(1);
    expect(did.made).toEqual(["0x01", "0x02", "0x03"]);
  });
});
