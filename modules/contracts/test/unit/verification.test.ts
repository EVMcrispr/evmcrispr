import { describe, expect, it } from "bun:test";
import { bytesToHex, hexToBytes } from "viem";
import type { SolcStandardOutput } from "../../src/utils/verification";
import {
  matchesDeployedBytecode,
  parseStandardInput,
  selectVerifyTarget,
  stripCborMetadata,
  withDeployedBytecodeSelection,
  withExplorerSourceNames,
} from "../../src/utils/verification";

it("preserves zero optimizer runs and leaves missing sources for the explorer to diagnose", () => {
  const input = {
    sources: { "A.sol": { content: "contract A {}" } },
    settings: { optimizer: { enabled: true, runs: 0 } },
  };
  expect(parseStandardInput(JSON.stringify(input))).toEqual(input);
  const contractName = "https://host/A.sol:A";
  expect(withExplorerSourceNames("{}", contractName)).toEqual({
    sourceCode: "{}",
    contractName,
  });
});

it("refuses to merge files or library maps under one explorer path", () => {
  const root = "https://host/A.sol";
  const files = { [root]: {}, "https/host/A.sol": {} };
  for (const input of [
    { sources: files },
    { sources: { [root]: {} }, settings: { libraries: files } },
  ]) {
    expect(() =>
      withExplorerSourceNames(JSON.stringify(input), `${root}:A`),
    ).toThrow(/conflict.*https\/host\/A.sol/);
  }
});

/** Append a CBOR map with the IPFS and compiler version fields. */
function withCbor(code: number[], filler: number): `0x${string}` {
  const payload = [
    0xa2,
    0x64,
    ...new TextEncoder().encode("ipfs"),
    0x58,
    34,
    0x12,
    0x20,
    ...Array(32).fill(filler),
    0x64,
    ...new TextEncoder().encode("solc"),
    0x43,
    0,
    8,
    26,
  ];
  const bytes = [...code, ...payload, 0x00, payload.length];
  return bytesToHex(new Uint8Array(bytes));
}

const RUNTIME = [0x60, 0x80, 0x60, 0x40, 0x52, 0x00, 0x00, 0x00, 0x00, 0xf3];

describe("Contracts > utils > verification", () => {
  describe("stripCborMetadata", () => {
    it("strips a plausible CBOR suffix", () => {
      const input = hexToBytes(withCbor([1, 2, 3], 9));
      expect([...stripCborMetadata(input)]).toEqual([1, 2, 3]);
    });

    it("retains runtime bytes which only resemble a metadata trailer", () => {
      for (const suffix of [
        "a10001", // empty of the promised key and value
        "a264736f6c634300081a000a", // second entry missing
        "a164736f6c634300081aff000b", // trailing byte
        "a16178010004", // unrelated map
        "a1646970667343010203000a", // short ipfs bytes
        `a164697066737822${"61".repeat(34)}002a`, // text instead of bytes
        "a26178f564736f6c634300081a000d", // unknown boolean alongside solc
        "a264736f6c634300081964736f6c634300081a0013", // conflicting solc versions
      ])
        expect(matchesDeployedBytecode(`0x6080${suffix}`, "0x6080").match).toBe(
          false,
        );
    });

    it("recognizes both legacy Swarm hash keys", () => {
      for (const key of ["627a7a7230", "627a7a7231"]) {
        const code = hexToBytes(`0x6080a165${key}5820${"ab".repeat(32)}0029`);
        expect([...stripCborMetadata(code)]).toEqual([0x60, 0x80]);
      }
    });

    it("allows an experimental flag alongside the compiler version", () => {
      const code = hexToBytes(
        "0x6080a26c6578706572696d656e74616cf564736f6c634300081a0018",
      );
      expect([...stripCborMetadata(code)]).toEqual([0x60, 0x80]);
    });

    it("recognizes a solc-only trailer without a content hash", () => {
      expect(
        matchesDeployedBytecode("0x6080a164736f6c634300081a000a", "0x6080")
          .match,
      ).toBe(true);
    });

    it("leaves code without a CBOR suffix untouched", () => {
      const input = new Uint8Array([1, 2, 3, 4]);
      expect([...stripCborMetadata(input)]).toEqual([1, 2, 3, 4]);
    });

    it("leaves code with an implausible length untouched", () => {
      const input = new Uint8Array([1, 2, 0xff, 0xff]);
      expect([...stripCborMetadata(input)]).toEqual([1, 2, 0xff, 0xff]);
    });
  });

  describe("matchesDeployedBytecode", () => {
    it("does not strip the entire program when a map starts at offset zero", () => {
      expect(
        matchesDeployedBytecode(withCbor([], 1), withCbor([], 2)).match,
      ).toBe(false);
    });

    it("does not silently pad an incomplete byte in either program", () => {
      expect(matchesDeployedBytecode("0xabc", "0x0abc").match).toBe(false);
      expect(matchesDeployedBytecode("0x0abc", "0xabc").match).toBe(false);
    });

    it("matches identical code with different metadata suffixes", () => {
      const onchain = withCbor(RUNTIME, 0x11);
      const compiled = withCbor(RUNTIME, 0x22);
      expect(matchesDeployedBytecode(onchain, compiled).match).toBe(true);
    });

    it("reports a mismatch with the differing offset", () => {
      const other = [...RUNTIME];
      other[2] = 0x61;
      const res = matchesDeployedBytecode(
        withCbor(RUNTIME, 0x11),
        withCbor(other, 0x11),
      );
      expect(res.match).toBe(false);
      expect(res.reason).toContain("offset 0x2");
    });

    it("reports a length mismatch after metadata strip", () => {
      const res = matchesDeployedBytecode(
        withCbor(RUNTIME, 0x11),
        withCbor([...RUNTIME, 0x00], 0x11),
      );
      expect(res.match).toBe(false);
      expect(res.reason).toContain("length mismatch");
    });

    it("refuses a mask outside the runtime even if it would hide every difference", () => {
      for (const range of [
        { start: -1, length: 3 },
        { start: 1, length: 2 },
        { start: 1, length: 0.5 },
      ]) {
        for (const refs of [
          { immutableReferences: { "7": [range] } },
          { linkReferences: { "src.sol": { Lib: [range] } } },
        ]) {
          const result = matchesDeployedBytecode("0x6080", "0x6090", refs);
          expect(result.match).toBe(false);
          expect(result.reason).toContain("range");
        }
      }
    });

    it("masks immutable ranges on both sides", () => {
      // On-chain has the constructor-set value at bytes 5..8; the compiled
      // artifact has zeros there.
      const onchainCode = [...RUNTIME];
      onchainCode[5] = 0xde;
      onchainCode[6] = 0xad;
      onchainCode[7] = 0xbe;
      onchainCode[8] = 0xef;
      const res = matchesDeployedBytecode(
        withCbor(onchainCode, 0x11),
        withCbor(RUNTIME, 0x22),
        { immutableReferences: { "7": [{ start: 5, length: 4 }] } },
      );
      expect(res.match).toBe(true);
    });

    it("ignores a linked address even when both builds have a nonzero reference", () => {
      const code = (byte: number) =>
        bytesToHex(Uint8Array.from([0x73, ...Array(20).fill(byte), 0x00]));
      expect(
        matchesDeployedBytecode(code(1), code(2), {
          linkReferences: { "A.sol": { Lib: [{ start: 1, length: 20 }] } },
        }).match,
      ).toBe(true);
    });

    it("still detects differences outside masked ranges", () => {
      const onchainCode = [...RUNTIME];
      onchainCode[5] = 0xde;
      onchainCode[1] = 0x99; // outside the immutable range
      const res = matchesDeployedBytecode(
        withCbor(onchainCode, 0x11),
        withCbor(RUNTIME, 0x22),
        { immutableReferences: { "7": [{ start: 5, length: 1 }] } },
      );
      expect(res.match).toBe(false);
    });
  });

  describe("selectVerifyTarget", () => {
    const output: SolcStandardOutput = {
      contracts: {
        "input.sol": {
          Token: { evm: { deployedBytecode: { object: "6080" } } },
          IToken: { evm: { deployedBytecode: { object: "" } } },
        },
        "https://host/x/Lib.sol": {
          Lib: { evm: { deployedBytecode: { object: "6081" } } },
        },
      },
    };

    it("resolves a qualified name (splitting at the last colon)", () => {
      expect(
        selectVerifyTarget(output, "https://host/x/Lib.sol:Lib")
          .deployedBytecode,
      ).toBe("0x6081");
      expect(
        selectVerifyTarget(output, "input.sol:Token").deployedBytecode,
      ).toBe("0x6080");
    });

    it("resolves a unique plain name across files", () => {
      expect(selectVerifyTarget(output, "Lib").deployedBytecode).toBe("0x6081");
    });

    it("reports unresolved library placeholders before decoding the bytecode", () => {
      const unlinked = {
        evm: { deployedBytecode: { object: `73__$${"0".repeat(34)}$__` } },
      };
      expect(() =>
        selectVerifyTarget(
          { contracts: { "A.sol": { A: unlinked } } },
          "A.sol:A",
        ),
      ).toThrow("libraries");
    });

    it("throws for unknown or bytecode-less contracts", () => {
      expect(() => selectVerifyTarget(output, "input.sol:Nope")).toThrow(
        /not found/,
      );
      expect(() => selectVerifyTarget(output, "input.sol:IToken")).toThrow(
        /not found/,
      );
    });

    it("throws listing files when a plain name is ambiguous", () => {
      const dup: SolcStandardOutput = {
        contracts: {
          "a.sol": { X: { evm: { deployedBytecode: { object: "60" } } } },
          "b.sol": { X: { evm: { deployedBytecode: { object: "61" } } } },
        },
      };
      expect(() => selectVerifyTarget(dup, "X")).toThrow(/several files/);
    });
  });

  describe("withDeployedBytecodeSelection", () => {
    it("replaces outputSelection and keeps other settings", () => {
      const json = JSON.stringify({
        language: "Solidity",
        sources: { "a.sol": { content: "contract A {}" } },
        settings: {
          optimizer: { enabled: true, runs: 200 },
          outputSelection: { "*": { "*": ["evm.bytecode.object"] } },
        },
      });
      const out = JSON.parse(withDeployedBytecodeSelection(json));
      expect(out.settings.outputSelection["*"]["*"]).toEqual([
        "abi",
        "evm.deployedBytecode",
      ]);
      expect(out.settings.optimizer).toEqual({ enabled: true, runs: 200 });
      expect(out.sources["a.sol"].content).toBe("contract A {}");
    });

    it("throws on non-JSON source", () => {
      expect(() => withDeployedBytecodeSelection("contract A {}")).toThrow(
        /Standard JSON/,
      );
    });
  });
});
