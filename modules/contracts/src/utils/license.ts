/** The licenses Etherscan's numeric `licenseType` can say, by SPDX id. */
const ETHERSCAN_LICENSES: Record<string, number> = {
  UNLICENSE: 2,
  MIT: 3,
  "GPL-2.0": 4,
  "GPL-3.0": 5,
  "LGPL-2.1": 6,
  "LGPL-3.0": 7,
  "BSD-2-CLAUSE": 8,
  "BSD-3-CLAUSE": 9,
  "MPL-2.0": 10,
  "OSL-3.0": 11,
  "APACHE-2.0": 12,
  "AGPL-3.0": 13,
  "BUSL-1.1": 14,
  // Not an SPDX id, but a common way to write the one above.
  "BSL-1.1": 14,
};

/** Etherscan's "No License (None)". */
const NO_LICENSE = 1;

/**
 * Etherscan's `licenseType` for a contract: the `SPDX-License-Identifier`
 * of the file that defines it, or none when the file has no such header or
 * names a license Etherscan does not list.
 */
export function etherscanLicenseType(
  standardJsonText: string,
  contractName: string,
): number {
  let sources: Record<string, { content?: string }>;
  try {
    sources = JSON.parse(standardJsonText).sources ?? {};
  } catch {
    return NO_LICENSE;
  }
  const sep = contractName.lastIndexOf(":");
  const name = contractName.slice(sep + 1);
  // A mirrored Standard JSON keeps its own paths, which the file half of
  // the name may not be: look for the definition then.
  const content =
    sources[contractName.slice(0, Math.max(sep, 0))]?.content ??
    Object.values(sources).find((source) =>
      new RegExp(
        `\\b(contract|library)\\s+${name.replaceAll("$", "\\$&")}(?![\\w$])`,
      ).test(source.content ?? ""),
    )?.content;

  const spdx = content
    ?.match(/SPDX-License-Identifier:[ \t]*([^\r\n]*)/)?.[1]
    .replace(/\*\/.*$/, "")
    .trim()
    .toUpperCase()
    .replace(/(-ONLY|-OR-LATER|\+)$/, "");
  return (spdx && ETHERSCAN_LICENSES[spdx]) || NO_LICENSE;
}
