import { describe, expect, it } from "bun:test";
import { etherscanLicenseType } from "../../src/utils/license";

const json = (sources: Record<string, string>) =>
  JSON.stringify({
    sources: Object.fromEntries(
      Object.entries(sources).map(([file, content]) => [file, { content }]),
    ),
  });
const ofHeader = (header: string) =>
  etherscanLicenseType(
    json({ "A.sol": `${header}\ncontract A {}` }),
    "A.sol:A",
  );

describe("Contracts > utils > etherscanLicenseType", () => {
  it.each([
    ["// SPDX-License-Identifier: MIT", 3],
    ["/* SPDX-License-Identifier: Apache-2.0 */", 12],
    ["// SPDX-License-Identifier: GPL-3.0-or-later", 5],
    ["// SPDX-License-Identifier: AGPL-3.0-only\r", 13],
    ["// SPDX-License-Identifier: BUSL-1.1", 14],
    ["// SPDX-License-Identifier: UNLICENSED", 1],
    ["// SPDX-License-Identifier: constructor", 1],
    ["// SPDX-License-Identifier:", 1],
    ["// no header", 1],
  ])("%s", (header, id) => {
    expect(ofHeader(header)).toBe(id);
  });

  it("reads the file of the contract, not of its imports", () => {
    const sources = json({
      "https://host/Lib.sol": "// SPDX-License-Identifier: MIT\nlibrary Lib {}",
      "https://host/A.sol": "contract A {}",
    });
    expect(etherscanLicenseType(sources, "https://host/A.sol:A")).toBe(1);
    expect(etherscanLicenseType(sources, "https://host/Lib.sol:Lib")).toBe(3);
  });

  it("finds the contract when the name has another path than the sources", () => {
    const sources = json({
      "src/B.sol": "// SPDX-License-Identifier: MIT\ncontract B {}",
      "src/A.sol": "// SPDX-License-Identifier: GPL-2.0\ncontract A {}",
    });
    expect(etherscanLicenseType(sources, "A.sol:A")).toBe(4);
    const dollar = json({
      "src/T.sol": "// SPDX-License-Identifier: MIT\ncontract $T$ {}",
    });
    expect(etherscanLicenseType(dollar, "T.sol:$T$")).toBe(3);
  });
});
