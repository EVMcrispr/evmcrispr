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
  it("only hides a boolean for a matching scalar, never an array that prints the same", async () => {
    const show = (written: unknown) =>
      shown(
        "set(bool enabled)",
        [false],
        [
          {
            path: "enabled",
            label: "Enabled",
            visible: { ifNotIn: [written] },
          },
        ],
      );
    for (const match of [false, "false"])
      expect((await show(match))?.fields).toEqual([]);
    expect(await show([false])).toBeUndefined();
    expect(await show(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
  });

  it("keeps literal braces and checksums a raw recipient in a sentence", async () => {
    const result = await shown(
      "pay(address recipient)",
      [USDC.toLowerCase()],
      [{ path: "recipient", label: "To" }],
      { interpolatedIntent: "Pay {{token}} to {recipient}" },
    );
    expect(result?.sentence).toBe(`Pay {token} to ${USDC}`);
  });

  it("leaves an account from another address format as raw bytes", async () => {
    expect(
      await values(
        "f(bytes who)",
        ["0x1234"],
        [{ path: "who", label: "Account", format: "addressName" }],
      ),
    ).toEqual([["Account", "0x1234"]]);
  });

  it("shows a byte amount only on a valid chain and a unit only with a text suffix", async () => {
    const amount = (chainId: number) =>
      values(
        "pay(bytes x)",
        ["0x0f4240"],
        [
          {
            path: "x",
            label: "Amount",
            format: "tokenAmount",
            params: { token: USDC, chainId },
          },
        ],
      );
    expect(await amount(1)).toEqual([["Amount", `1 USDC (${USDC})`]]);
    expect(await amount(0)).toBeUndefined();
    expect(
      await shown(
        "pay(uint256 x)",
        [12n],
        [{ path: "x", label: "Amount", format: "unit", params: { base: 42 } }],
      ),
    ).toBeUndefined();
  });

  it("matches the descriptor's native currency address regardless of casing", async () => {
    const native = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
    expect(
      await values(
        "pay(address token,uint256 x)",
        [native, 10n ** 18n],
        [
          { path: "token", label: "Token", visible: "never" },
          {
            path: "x",
            label: "Amount",
            format: "tokenAmount",
            params: {
              tokenPath: "token",
              nativeCurrencyAddress: [native.toLowerCase()],
            },
          },
        ],
      ),
    ).toEqual([["Amount", "1 ETH"]]);
  });

  it("uses exact text when a field may be hidden, including hex-looking strings", async () => {
    const field = {
      path: "x",
      label: "X",
      visible: { ifNotIn: ["hello", "0xab"] },
    };
    for (const word of ["HELLO", "0xAB"])
      expect(await values("f(string x)", [word], [field])).toEqual([
        ["X", word],
      ]);
    expect(await values("f(string x)", ["hello"], [field])).toEqual([]);
    expect(await values("f(bytes x)", ["0xAB"], [field])).toEqual([]);
    expect(
      await shown(
        "f(string x)",
        ["HELLO"],
        [{ ...field, visible: { mustMatch: ["hello"] } }],
      ),
    ).toBeUndefined();
  });

  it("does not hide an amount behind a rounded JSON integer", async () => {
    const field = {
      path: "x",
      label: "X",
      visible: { ifNotIn: [Number.MAX_SAFE_INTEGER + 1] },
    };
    expect(
      await shown("f(uint256 x)", [9007199254740992n], [field]),
    ).toBeUndefined();
    expect(
      await values(
        "f(uint256 x)",
        [9007199254740992n],
        [{ ...field, visible: { ifNotIn: ["9007199254740992"] } }],
      ),
    ).toEqual([]);
  });

  it("falls back for malformed units, enum tables and chain ids", async () => {
    for (const decimals of [-1, 1.5, "bad", 256])
      expect(
        await shown(
          "f(uint256 x)",
          [42n],
          [
            {
              path: "x",
              label: "X",
              format: "unit",
              params: { base: "%", decimals },
            },
          ],
        ),
      ).toBeUndefined();
    for (const mode of [
      "abc",
      null,
      ["off", "on"],
      { "1": { label: "on" } },
      { "1": " " },
    ])
      expect(
        await shown(
          "f(uint256 x)",
          [1n],
          [
            {
              path: "x",
              label: "X",
              format: "enum",
              params: { $ref: "$.metadata.mode" },
            },
          ],
          { metadata: { mode } },
        ),
      ).toBeUndefined();
    expect(
      await shown(
        "f(uint256 x,uint256 chain)",
        [100n, 9007199254740993n],
        [
          {
            path: "x",
            label: "X",
            format: "tokenAmount",
            params: { token: USDC, chainIdPath: "chain" },
          },
        ],
      ),
    ).toBeUndefined();
  });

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

  it("counts negative indices from the end without wrapping beyond the list", async () => {
    const at = (index: number) =>
      values(
        "f(uint256[] ids)",
        [[3n, 5n, 8n]],
        [{ path: `ids.[${index}]`, label: "Id" }],
      );
    expect(await at(-1)).toEqual([["Id", "8"]]);
    expect(await at(-3)).toEqual([["Id", "3"]]);
    expect(await at(-4)).toBeUndefined();
  });

  it("keeps fields with the same name in different groups distinct in a sentence", async () => {
    const result = await shown(
      "pay(uint256 amount,(uint256 amount) fee)",
      [10n, { amount: 1n }],
      [
        { path: "amount", label: "Amount" },
        { path: "fee", fields: [{ path: "amount", label: "Fee" }] },
      ],
      { interpolatedIntent: "Pay {amount}" },
    );
    expect(result?.sentence).toBe("Pay 10");
    expect(result?.fields).toEqual([
      { label: "Amount", value: "10", said: true },
      { label: "Fee", value: "1" },
    ]);
  });

  it("bundles whole arrays in pairs and refuses different lengths", async () => {
    const fields = [
      {
        iteration: "bundled",
        fields: [
          { path: "ids", label: "Id" },
          { path: "counts", label: "Count" },
        ],
      },
    ];
    const f = "f(uint256[] ids,uint256[] counts)";
    expect(
      await values(
        f,
        [
          [1n, 2n],
          [10n, 20n],
        ],
        fields,
      ),
    ).toEqual([
      ["Id", "1"],
      ["Count", "10"],
      ["Id", "2"],
      ["Count", "20"],
    ]);
    expect(await shown(f, [[1n], [1n, 2n]], fields)).toBeUndefined();
  });

  it("falls back on malformed array slices and transaction paths", async () => {
    for (const path of [
      "ids.[-:]",
      "ids.[:-]",
      "@.to.other",
      "@.constructor",
    ]) {
      expect(
        await shown("f(uint256[] ids)", [[1n, 2n]], [{ path, label: "Id" }]),
      ).toBeUndefined();
    }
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

  it("only uses unambiguous enum labels for the decoded value", async () => {
    const show = (mode: Record<string, string>) =>
      values(
        "setMode(bool enabled)",
        [false],
        [
          {
            path: "enabled",
            label: "Mode",
            format: "enum",
            params: { $ref: "$.metadata.mode" },
          },
        ],
        { metadata: { mode } },
      );
    expect(await show({ False: "Disabled", "0": "Disabled" })).toEqual([
      ["Mode", "Disabled"],
    ]);
    expect(await show({ False: "Disabled", "0": "Enabled" })).toBeUndefined();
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
