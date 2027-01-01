import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";
import { renderToStaticMarkup } from "react-dom/server";
import { EntryCard } from "../../src/console/EntryCard";
import { shortenHexes, splitHex } from "../../src/ui/hex";

const ADDRESS = "0x59c2b4f0a6d1e83c7f95a0b2d4e6f8091a2b7ba9";
const CHECKSUM = "0x59c2b4F0A6D1e83C7F95a0b2D4E6f8091a2B7BA9";
const HASH = `0x7c1e${"0".repeat(56)}09ab`;

describe("addresses and hashes in text", () => {
  it("finds whole ones only", () => {
    expect(splitHex(`to ${ADDRESS}, as ${HASH}`)).toEqual([
      { text: "to ", hex: false },
      { text: ADDRESS, hex: true },
      { text: ", as ", hex: false },
      { text: HASH, hex: true },
    ]);
    // A selector, calldata, and an address run into other digits.
    for (const text of ["0xa9059cbb", `0x${"ab".repeat(50)}`, `${ADDRESS}z`])
      expect(splitHex(text)).toEqual([{ text, hex: false }]);
  });

  it("finds a hash written as a number, not an amount", () => {
    const commitment = `1893${"0".repeat(69)}4407`;
    expect(splitHex(`commitment ${commitment}.`)).toEqual([
      { text: "commitment ", hex: false },
      { text: commitment, hex: true },
      { text: ".", hex: false },
    ]);
    expect(shortenHexes(commitment)).toBe("1893…4407");
    for (const text of ["1".repeat(59), `0.${"3".repeat(70)}`])
      expect(splitHex(text)).toEqual([{ text, hex: false }]);
  });

  it("shortens them in a summary", () => {
    expect(shortenHexes(`Deploy Safe ${ADDRESS}: sent`)).toBe(
      "Deploy Safe 0x59c2…7BA9: sent",
    );
  });
});

describe("a box's addresses and hashes", () => {
  const html = (over: Partial<Entry>, markdown = true) =>
    renderToStaticMarkup(
      <EntryCard
        entry={{
          id: "b",
          state: "active",
          title: "T",
          detail: "d",
          severity: "info",
          permanent: true,
          ...over,
        }}
        markdown={markdown}
      />,
    );

  it("can be copied from the title, the text and a code span", () => {
    const out = html({
      title: `Deploy Safe ${ADDRESS}`,
      detail: `at ${ADDRESS} in \`${HASH}\``,
    });
    expect(out.match(/Copy address 0x59c2…7BA9" title/g)).toHaveLength(2);
    expect(out).toContain('aria-label="Copy hash 0x7c1e…09ab"');
    expect(out).toContain(`title="${CHECKSUM}"`);
  });

  it("leaves an invalid checksum visible instead of correcting it", () => {
    const wrong = CHECKSUM.replace("F0", "f0");
    expect(html({ title: wrong })).toContain(`title="${wrong}"`);
  });
  it("can be copied beside a link to them", () => {
    const out = html({ detail: `Sent [${HASH}](https://scan.io/tx/${HASH})` });
    expect(out).toContain(">0x7c1e…09ab</span></a>");
    expect(out).toContain('aria-label="Copy hash 0x7c1e…09ab"');
    expect(out).toContain(`(https://scan.io/tx/${HASH})`);
  });

  it("are left as written in a record from outside", () => {
    const out = html({ title: `To ${ADDRESS}`, detail: HASH }, false);
    expect(out).toContain(`To ${ADDRESS}`);
    expect(out).toContain(HASH);
    expect(out).not.toContain("<button");
  });
});
