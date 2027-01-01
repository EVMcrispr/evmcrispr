import { displayAddress } from "@evmcrispr/sdk/host";

/** A whole address, or a whole hash, standing on its own. A hash is also
 *  written as the number it is (a Semaphore commitment): 60 digits or more
 *  are nothing anyone reads. */
const HEX =
  /(?<![0-9a-zA-Z])(?:0x(?:[0-9a-fA-F]{64}|[0-9a-fA-F]{40})|(?<!\d[.,])[0-9]{60,78}(?![.,]\d))(?![0-9a-zA-Z])/g;

export const isAddressHex = (hex: string) => hex.length === 42;

/** "0x59c2…7ba9", "1893…4407" */
export function shortenHex(value: string) {
  const hex = isAddressHex(value) ? displayAddress(value) : value;
  return `${hex.slice(0, hex.startsWith("0x") ? 6 : 4)}…${hex.slice(-4)}`;
}

/** `text` in order, its addresses and hashes apart from what is around
 *  them. */
export function splitHex(text: string): { text: string; hex: boolean }[] {
  const parts: { text: string; hex: boolean }[] = [];
  let from = 0;
  for (const match of text.matchAll(HEX)) {
    if (match.index > from)
      parts.push({ text: text.slice(from, match.index), hex: false });
    parts.push({ text: match[0], hex: true });
    from = match.index + match[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), hex: false });
  return parts;
}

/** `text` with its addresses and hashes shortened, where a chip does not
 *  fit (a one-line summary). */
export const shortenHexes = (text: string) =>
  text.replace(HEX, (hex) => shortenHex(hex));
