import { expect, spyOn, test } from "bun:test";
import { withSignatures } from "@evmcrispr/core";
import { encodeAction } from "@evmcrispr/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { ActionsPreview } from "../../src/preview/ActionsPreview";
import { decodeAction } from "../../src/preview/decodeAction";

const target = "0x0000000000000000000000000000000000000001";

test("preview uses the known function, including after a worker copy, without a remote lookup", async () => {
  const request = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("offline"),
  );
  try {
    const action = encodeAction(target, "sendAmount(uint256)", [
      9007199254740993n,
    ]);
    const copied = structuredClone(withSignatures(action));
    const data = `0x${action.data!.slice(2).toUpperCase()}` as const;
    for (const tx of [action, { ...copied, data }]) {
      const decoded = await decodeAction(tx);
      expect(decoded.signature).toBe("sendAmount(uint256)");
      expect(decoded.args).toEqual([
        { type: "uint256", value: "9007199254740993" },
      ]);
    }
    const extra = await decodeAction({ ...copied, data: `${data}deadbeef` });
    expect(extra.signature).toBeUndefined();
    expect(extra.data).toBe(`${data}deadbeef`);
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});

test("preview includes read-only checks only when a batch would send them", () => {
  const inner = { to: target, readOnly: true };
  expect(renderToStaticMarkup(<ActionsPreview actions={[inner]} />)).toBe("");
  expect(
    renderToStaticMarkup(
      <ActionsPreview
        actions={[
          { type: "batched", actions: [inner], from: target, chainId: 100 },
        ]}
      />,
    ),
  ).toContain("1 transaction");
});

test("preview uses the native symbol for the actual chain and keeps wei precision", async () => {
  for (const [chainId, expected] of [
    [100, "XDAI"],
    [137, "POL"],
    [987654321, "native token"],
  ] as const) {
    const decoded = await decodeAction({ to: target, chainId, value: 1n });
    expect(decoded).toMatchObject({
      nativeValue: `0.000000000000000001 ${expected}`,
    });
  }
});
