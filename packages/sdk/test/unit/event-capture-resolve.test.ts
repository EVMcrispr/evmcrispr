import { describe, expect, it } from "bun:test";
import type { Abi, Address, Log } from "viem";
import {
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  pad,
  parseAbi,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import { BindingsManager } from "../../src/BindingsManager";
import {
  type EventCaptureNode,
  type Node,
  NodeType,
} from "../../src/types/ast";
import { BindingsSpace } from "../../src/types/bindings";
import {
  NATIVE_LOG_ADDRESS,
  resolveEventCaptures,
} from "../../src/utils/events";
import { address } from "../../src/utils/value";

const { USER } = BindingsSpace;

const ERC20 = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
/** The ABI of a contract that emits no Transfer of its own. */
const ROUTER = parseAbi(["event Routed(uint256 amount)"]);
const ALICE = "0x00000000000000000000000000000000000a11ce";
const BOB = "0x0000000000000000000000000000000000000b0b";
const TOKEN = "0x9c33eacc2f50e39940d3afaf2c7b8246b681a374";

/** An ERC-20-shaped Transfer log from `address`. */
function transferLog(
  address: string,
  from: string,
  to: string,
  value: bigint,
): Log {
  return {
    address,
    topics: encodeEventTopics({
      abi: ERC20,
      eventName: "Transfer",
      args: { from: from as `0x${string}`, to: to as `0x${string}` },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
  } as unknown as Log;
}

/** What a filter node interprets to, by its value. */
const FILTERS: Record<string, string> = {
  $eth: zeroAddress,
  $token: TOKEN,
};

function capture(
  filter: string | undefined,
  eventName: string,
  slots: (string | null)[],
  occurrence?: number,
): EventCaptureNode {
  return {
    type: NodeType.EventCapture,
    eventName,
    captures: slots,
    ...(filter
      ? {
          contractFilter: {
            type: NodeType.VariableIdentifier,
            value: filter,
          } as Node,
        }
      : {}),
    ...(occurrence !== undefined ? { occurrence } : {}),
  } as EventCaptureNode;
}

const resolve = (logs: Log[], node: EventCaptureNode) =>
  resolveWith(logs, node, ERC20);

async function resolveWith(
  logs: Log[],
  node: EventCaptureNode,
  abi?: Abi | (() => Promise<Abi | undefined>),
  abiOf?: (emitter: Address) => Promise<Abi | undefined>,
) {
  const bindings = new BindingsManager();
  await resolveEventCaptures(
    { logs },
    abi,
    [node],
    bindings,
    async (n) => FILTERS[(n as { value: string }).value],
    abiOf,
  );
  return (name: string) => bindings.getBindingValue(`$${name}`, USER);
}

describe("event captures and native currency logs (EIP-7708)", () => {
  const native = transferLog(NATIVE_LOG_ADDRESS, ALICE, BOB, 5n);
  const token = transferLog(TOKEN, BOB, ALICE, 9n);

  it("counts logs in dispatch order when one address has different ABIs on two chains", async () => {
    const changed = parseAbi(["event Transfer(uint256 amount)"]);
    const logs = [
      { ...token, chainId: 1 },
      {
        ...token,
        chainId: 10,
        topics: [toEventSelector(changed[0])] satisfies Log["topics"],
        data: toHex(17n, { size: 32 }),
      },
      { ...token, chainId: 1 },
    ];
    const bindings = new BindingsManager();
    const asked: (number | undefined)[] = [];
    await resolveEventCaptures(
      { logs },
      undefined,
      [
        capture(undefined, "Transfer", ["value"], 1),
        capture("$token", "Transfer", ["filtered"], 1),
      ],
      bindings,
      async () => TOKEN,
      async (_, chainId) => {
        asked.push(chainId);
        return chainId === 10 ? changed : ERC20;
      },
    );
    for (const name of ["$value", "$filtered"])
      expect(String(bindings.getBindingValue(name, USER))).toBe("17");
    expect(asked).toEqual([1, 10]);
  });

  it("uses the log's signature to choose between overloads of an event", async () => {
    const abi = parseAbi([
      "event Paid(address recipient)",
      "event Paid(uint256 amount)",
    ]);
    const log = {
      address: TOKEN,
      topics: [keccak256(toHex("Paid(uint256)"))],
      data: encodeAbiParameters([{ type: "uint256" }], [12n]),
    } as unknown as Log;
    for (const filter of [undefined, "$token"]) {
      if (filter) log.topics[0] = `0x${log.topics[0]!.slice(2).toUpperCase()}`;
      const get = await resolveWith(
        [log],
        capture(filter, "Paid", ["amount"]),
        abi,
      );
      expect(String(get("amount"))).toBe("12");
    }
  });

  it("an inline event with no parameters needs no published ABI", async () => {
    const log = {
      address: TOKEN,
      topics: [keccak256(toHex("Ready()"))],
      data: "0x",
    } as unknown as Log;
    for (const filter of [undefined, "$token"])
      await resolveWith(
        [log],
        { ...capture(filter, "Ready", []), eventParams: [] },
        undefined,
        async () => {
          throw new Error("no lookup for an inline signature");
        },
      );
  });

  it("does not mistake an inherited property for a native event", async () => {
    await expect(
      resolve([native], capture("$eth", "constructor", [])),
    ).rejects.toThrow("logs Transfer and Burn");
  });

  it("a native filter (the zero address) captures the native transfer", async () => {
    const get = await resolve(
      [token, native],
      capture("$eth", "Transfer", ["from", "to", "amount"]),
    );
    expect(String(get("from")).toLowerCase()).toBe(ALICE);
    expect(String(get("amount"))).toBe("5");
  });

  it("a native filter knows the event's signature without an ABI", async () => {
    const bindings = new BindingsManager();
    await resolveEventCaptures(
      { logs: [native] },
      undefined,
      [capture("$eth", "Transfer", [null, null, "amount"])],
      bindings,
      async () => zeroAddress,
    );
    expect(String(bindings.getBindingValue("$amount", USER))).toBe("5");
  });

  it("a contract filter skips the native transfer", async () => {
    const get = await resolve(
      [native, token],
      capture("$token", "Transfer", [null, null, "amount"]),
    );
    expect(String(get("amount"))).toBe("9");
  });

  it("without a filter, a native transfer alone is captured", async () => {
    const get = await resolve(
      [native],
      capture(undefined, "Transfer", [null, null, "amount"]),
    );
    expect(String(get("amount"))).toBe("5");
  });

  it("without a filter, a contract's event alone is captured", async () => {
    const get = await resolve(
      [token],
      capture(undefined, "Transfer", [null, null, "amount"]),
    );
    expect(String(get("amount"))).toBe("9");
  });

  it("without a filter, both kinds matching is refused, #N too", async () => {
    for (const occurrence of [undefined, 1]) {
      await expect(
        resolve(
          [native, token],
          capture(undefined, "Transfer", ["from"], occurrence),
        ),
      ).rejects.toThrow(
        /matches both a native currency transfer and a contract's event/,
      );
    }
  });

  it("a native filter without native logs says when a chain has them", async () => {
    await expect(
      resolve([token], capture("$eth", "Transfer", ["from"])),
    ).rejects.toThrow(/Glamsterdam \(EIP-7708\)/);
  });

  it("the native currency logs only Transfer and Burn", async () => {
    await expect(
      resolve([native], capture("$eth", "Approval", ["owner"])),
    ).rejects.toThrow(/logs Transfer and Burn/);
  });

  it("without a filter or an ABI, a native transfer alone is captured", async () => {
    const other = { ...token, topics: [`0x${"77".repeat(32)}`] } as Log;
    // Neither having no ABI nor one without the event stops it.
    for (const abi of [undefined, ROUTER]) {
      const get = await resolveWith(
        [other, native],
        capture(undefined, "Transfer", [null, null, "amount"]),
        abi,
      );
      expect(String(get("amount"))).toBe("5");
    }
  });

  it("without a filter or an ABI, a contract's Transfer beside it is refused", async () => {
    await expect(
      resolveWith([native, token], capture(undefined, "Transfer", ["from"])),
    ).rejects.toThrow(/matches both a native currency transfer/);
  });

  it("without a filter or an ABI, a contract's Transfer alone asks for one", async () => {
    await expect(
      resolveWith([token], capture(undefined, "Transfer", ["from"])),
    ).rejects.toThrow(/no ABI available/);
  });
});

describe("the ABI of a named emitter", () => {
  const token = transferLog(TOKEN, BOB, ALICE, 9n);
  const node = capture("$token", "Transfer", [null, null, "amount"]);

  it("decodes its event, not the transaction target's ABI", async () => {
    const asked: string[] = [];
    const get = await resolveWith([token], node, ROUTER, async (emitter) => {
      asked.push(emitter);
      return ERC20;
    });
    expect(String(get("amount"))).toBe("9");
    expect(asked).toEqual([TOKEN]);
  });

  it("falls back to the target's when the emitter's is unknown", async () => {
    const get = await resolveWith([token], node, ERC20, async () => undefined);
    expect(String(get("amount"))).toBe("9");
  });

  it("is not asked for when the signature is inline or the currency's own", async () => {
    const never = async () => {
      throw new Error("asked");
    };
    await resolveWith(
      [token],
      {
        ...node,
        eventParams: ["address indexed", "address indexed", "uint256"],
      },
      undefined,
      never,
    );
    await resolveWith(
      [transferLog(NATIVE_LOG_ADDRESS, ALICE, BOB, 5n)],
      capture("$eth", "Transfer", ["from"]),
      undefined,
      never,
    );
  });
});

describe("a bare event name", () => {
  const OTHER = "0x00000000000000000000000000000000000c0de5";
  const node = (occurrence?: number) =>
    capture(undefined, "Transfer", [null, null, "amount"], occurrence);
  const token = transferLog(TOKEN, BOB, ALICE, 9n);
  const unread = { ...token, address: OTHER, topics: [pad("0x77")] } as Log;

  it("is read with the ABI of whoever emitted each log", async () => {
    const asked: string[] = [];
    const abis: Record<string, Abi> = { [TOKEN]: ERC20, [OTHER]: ROUTER };
    const get = await resolveWith(
      [unread, token, token],
      node(1),
      ROUTER,
      async (emitter) => {
        asked.push(emitter);
        return abis[emitter];
      },
    );
    expect(String(get("amount"))).toBe("9");
    // Each emitter once, however many logs it has.
    expect(asked).toEqual([OTHER, TOKEN]);
  });

  it("falls back to the target's ABI for an emitter without one", async () => {
    const get = await resolveWith(
      [token],
      node(),
      async () => ERC20,
      async () => undefined,
    );
    expect(String(get("amount"))).toBe("9");
  });

  it("asks for no ABI when only the native currency logged", async () => {
    const never = async () => {
      throw new Error("asked");
    };
    const native = transferLog(NATIVE_LOG_ADDRESS, ALICE, BOB, 5n);
    const get = await resolveWith([native], node(), never, never);
    expect(String(get("amount"))).toBe("5");
  });

  it("is not counted past a log nobody can read", async () => {
    const abiOf = async (emitter: string) =>
      emitter === TOKEN ? ERC20 : undefined;
    // The unreadable log comes after the one picked: the count holds.
    const get = await resolveWith([token, unread], node(0), undefined, abiOf);
    expect(String(get("amount"))).toBe("9");
    for (const [logs, n] of [
      [[unread, token], 0],
      [[token, unread], 1],
    ] as const)
      await expect(
        resolveWith([...logs], node(n), undefined, abiOf),
      ).rejects.toThrow(/cannot count.*ABI is not published/);
    // Without a number, the first that can be read.
    const first = await resolveWith([unread, token], node(), undefined, abiOf);
    expect(String(first("amount"))).toBe("9");
  });

  it("asks for a signature when nothing that matches can be read", async () => {
    await expect(
      resolveWith([unread], node(), ROUTER, async () => undefined),
    ).rejects.toThrow(/no ABI available.*inline signature/);
    await expect(
      resolveWith([unread], node(), ROUTER, async () => ROUTER),
    ).rejects.toThrow(/not found in transaction logs/);
  });
});

it("binds an event's arguments in the order it declares them", async () => {
  // viem gives named arguments with the indexed ones first.
  const abi = parseAbi([
    "event Supply(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount)",
  ]);
  const log = {
    address: TOKEN,
    topics: encodeEventTopics({
      abi,
      args: { reserve: TOKEN, onBehalfOf: BOB },
    }),
    data: encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }],
      [ALICE, 3n],
    ),
  } as unknown as Log;
  const get = await resolveWith(
    [log],
    capture(undefined, "Supply", [null, "user", "behalf", "amount"]),
    abi,
  );
  expect(String(get("user")).toLowerCase()).toBe(ALICE);
  expect(String(get("behalf")).toLowerCase()).toBe(BOB);
  expect(String(get("amount"))).toBe("3");
});

it("captures event fields by ABI kind and indexed dynamic topics as bytes", async () => {
  const abi = parseAbi([
    "event Seen(string spelling,string indexed tag,bytes20 id,address who,int8 amount)",
  ]);
  const hex = "0x1212121212121212121212121212121212121212";
  const topics = encodeEventTopics({
    abi,
    eventName: "Seen",
    args: { tag: "hello" },
  });
  const data = encodeAbiParameters(
    [
      { type: "string" },
      { type: "bytes20" },
      { type: "address" },
      { type: "int8" },
    ],
    [hex, hex, hex, 5],
  );
  const log = { address: TOKEN, topics, data } as unknown as Log;
  const get = await resolveWith(
    [log],
    capture(undefined, "Seen", ["s", "tag", "id", "who", "n"]),
    abi,
  );
  expect([get("s"), get("tag"), get("id"), get("who")]).toEqual([
    { kind: "Text", value: hex },
    { kind: "Bytes", value: keccak256(toHex("hello")) },
    { kind: "Bytes", value: hex },
    address(hex),
  ]);
  expect(get("n")).toMatchObject({ signed: true });
});
