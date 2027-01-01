import { describe, expect, it } from "bun:test";
import { encodeFunctionData, type Hex, parseAbi } from "viem";
import { describeCall } from "../../../src/clear-signing/describe";
import type {
  Descriptor,
  FieldFormat,
  NameSource,
} from "../../../src/clear-signing/types";

const TO = "0x2222222222222222222222222222222222222222";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const names: NameSource = {
  token: async (_, address) =>
    address === USDC ? { symbol: "USDC", decimals: 6 } : undefined,
  native: () => ({ symbol: "ETH", decimals: 18 }),
};

/** Describes a call of `f` by one format. */
const shown = (
  signature: string,
  args: unknown[],
  fields: FieldFormat[],
  more: {
    interpolatedIntent?: string;
    value?: bigint;
    data?: (data: Hex) => Hex;
    metadata?: Descriptor["metadata"];
  } = {},
) => {
  const abi = parseAbi([`function ${signature}`] as never);
  const data = encodeFunctionData({ abi, args } as never) as Hex;
  return describeCall(
    {
      metadata: { owner: "Somebody", ...more.metadata },
      formats: {
        [data.slice(0, 10)]: {
          signature,
          intent: "Do it",
          interpolatedIntent: more.interpolatedIntent,
          fields,
        },
      },
    },
    {
      chainId: 1,
      to: TO,
      from: TO,
      value: more.value,
      data: more.data?.(data) ?? data,
    },
    names,
  );
};
const values = async (...call: Parameters<typeof shown>) =>
  (await shown(...call))?.fields.map(({ label, value }) => [label, value]);

describe("A call described by a descriptor of ERC-7730", () => {
  it("shows an amount in its token, with the sentence", async () => {
    expect(
      await shown(
        "pay(address token,uint256 amount,address to)",
        [USDC, 997_000_000n, TO],
        [
          {
            path: "amount",
            label: "Amount",
            format: "tokenAmount",
            params: { tokenPath: "token" },
          },
          { path: "to", label: "To", format: "addressName" },
          { path: "token", label: "Token", visible: "never" },
        ],
        { interpolatedIntent: "Pay {amount}" },
      ),
    ).toEqual({
      intent: "Do it",
      sentence: `Pay 997 USDC (${USDC})`,
      owner: "Somebody",
      fields: [
        { label: "Amount", value: `997 USDC (${USDC})`, said: true },
        { label: "To", value: TO },
      ],
    });
  });

  it("is not used when a part of it cannot be shown", async () => {
    const amount = (tokenPath: string): FieldFormat[] => [
      { path: "x", label: "X", format: "tokenAmount", params: { tokenPath } },
    ];
    const args = [1n, TO];
    const f = "f(uint256 x,address token)";
    // A token whose decimals are not known, a path that is not there, a
    // format we do not have, a value it does not allow.
    expect(await shown(f, args, amount("token"))).toBeUndefined();
    expect(await shown(f, args, amount("other"))).toBeUndefined();
    expect(
      await shown(f, args, [{ path: "x", label: "X", format: "nftName" }]),
    ).toBeUndefined();
    expect(
      await shown(f, args, [
        { path: "x", label: "X", visible: { mustMatch: [2] } },
      ]),
    ).toBeUndefined();
  });

  it("does not describe data that is not the encoding of the arguments", async () => {
    // A boolean of 2: a contract may read it in another way.
    expect(
      await shown("f(bool x)", [true], [{ path: "x", label: "X" }], {
        data: (data) => `${data.slice(0, -1)}2` as Hex,
      }),
    ).toBeUndefined();
    expect(
      await values("f(bool x)", [true], [{ path: "x", label: "X" }], {
        data: (data) => `${data}beef` as Hex,
      }),
    ).toEqual([
      ["X", "true"],
      ["Data after the arguments", "0xbeef"],
    ]);
  });

  it("falls back to the name when a value of the sentence is not a field", async () => {
    const said = await shown(
      "f(uint256 x)",
      [1n],
      [{ path: "x", label: "X" }],
      { interpolatedIntent: "Do {y}" },
    );
    expect(said?.sentence).toBeUndefined();
    expect(said?.fields).toEqual([{ label: "X", value: "1" }]);
  });

  it("shows lists element by element, and bundled ones together", async () => {
    const both = (iteration?: string): FieldFormat[] => [
      {
        iteration,
        fields: [
          { path: "ids.[]", label: "Id" },
          { path: "counts.[]", label: "Count" },
        ],
      },
    ];
    const f = "f(uint256[] ids,uint256[] counts)";
    const args = [
      [1n, 2n],
      [10n, 20n],
    ];
    expect(await values(f, args, both())).toEqual([
      ["Id", "1"],
      ["Id", "2"],
      ["Count", "10"],
      ["Count", "20"],
    ]);
    expect(await values(f, args, both("bundled"))).toEqual([
      ["Id", "1"],
      ["Count", "10"],
      ["Id", "2"],
      ["Count", "20"],
    ]);
    expect(await shown(f, [[1n], [1n, 2n]], both("bundled"))).toBeUndefined();
  });

  it("shows dates, durations, units, enums and limits", async () => {
    expect(
      await values(
        "f(uint256 at,uint256 long,uint256 fee,uint256 mode,uint256 max)",
        [1767225600n, 2592000n, 250n, 2n, 2n ** 256n - 1n],
        [
          {
            path: "at",
            label: "At",
            format: "date",
            params: { encoding: "timestamp" },
          },
          { path: "long", label: "Long", format: "duration" },
          {
            path: "fee",
            label: "Fee",
            format: "unit",
            params: { base: "%", decimals: 2 },
          },
          {
            path: "mode",
            label: "Mode",
            format: "enum",
            params: { $ref: "$.metadata.enums.mode" },
          },
          {
            path: "max",
            label: "Max",
            format: "tokenAmount",
            params: { token: USDC, threshold: "0x8000000000000000" },
          },
          { path: "@.value", label: "Sent", format: "amount" },
        ],
        {
          value: 10n ** 17n,
          metadata: { enums: { mode: { "2": "variable" } } },
        },
      ),
    ).toEqual([
      ["At", "2026-01-01 00:00:00Z"],
      ["Long", "720:00:00"],
      ["Fee", "2.5%"],
      ["Mode", "variable"],
      ["Max", `Unlimited USDC (${USDC})`],
      ["Sent", "0.1 ETH"],
    ]);
  });

  it("reads nothing but what a descriptor has of its own", async () => {
    expect(
      await shown(
        "f(uint256 x)",
        [1n],
        [{ value: "$.metadata.constructor.name", label: "X" }],
      ),
    ).toBeUndefined();
  });
});
