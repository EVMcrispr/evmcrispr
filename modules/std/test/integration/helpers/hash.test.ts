import "../../setup";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { encodeAbiParameters, keccak256, sha256, toHex } from "viem";
import { helpers } from "../../../src/_generated";

const HOLDER = "0xd0Dd6cEF72143E22cCED4867eb0d5F2328715533";

const WORD =
  "0xff000000000000000000000000000000000000000000000000000000000000a1";

describeHelper(
  "@hash",
  {
    cases: [
      {
        name: "return the keccak256 hash by default",
        input: "@hash('an example test')",
        expected: keccak256(toHex("an example test")),
      },
      {
        name: "return the keccak256 hash when selected explicitly",
        input: "@hash('an example test' keccak256)",
        expected: keccak256(toHex("an example test")),
      },
      {
        name: "return the sha256 hash when selected",
        input: "@hash('an example test' sha256)",
        expected: sha256(toHex("an example test")),
      },
      {
        name: "hash the explicit text spelling of hex",
        input: "@hash(@str(0x1234))",
        expected: keccak256(toHex("0x1234")),
      },
      {
        name: "hash a hex value as its bytes",
        input: "@hash(0x1234)",
        expected: keccak256("0x1234"),
      },
      {
        name: "hash a hex value as its bytes with sha256",
        input: "@hash(0x1234 sha256)",
        expected: sha256("0x1234"),
      },
      {
        name: "hash the ABI encoding of an address",
        input: `@hash(@abi.encode("address" ${HOLDER}))`,
        expected: keccak256(
          encodeAbiParameters([{ type: "address" }], [HOLDER]),
        ),
      },
      {
        name: "hash the packed bytes of an address",
        input: `@hash(@abi.encodePacked("address" ${HOLDER}))`,
        expected: keccak256(HOLDER),
      },
      {
        // An address is its 20 bytes, whatever the casing of its hex.
        name: "hash an address as its 20 bytes",
        input: `@hash(${HOLDER})`,
        expected: keccak256(HOLDER),
      },
      {
        name: "hash a 32-byte value as its 32 bytes",
        input: `@hash(${WORD})`,
        expected: keccak256(WORD),
      },
      {
        name: "hash a 32-byte value with sha256",
        input: `@hash(${WORD} sha256)`,
        expected: sha256(WORD),
      },
    ],
    errorCases: [
      {
        name: "require an explicit encoding for a number",
        input: "@hash(255)",
        error: "explicit",
      },
      ...["md5", "bytes", "bytes-sha256"].map((algorithm) => ({
        name: `refuse ${algorithm}`,
        input: `@hash(0x1234 ${algorithm})`,
        error: `unknown hash algorithm "${algorithm}"; expected keccak256 or sha256`,
      })),
      {
        name: "refuse a half byte",
        input: "@hash(0x123)",
        error: "0x123 has an odd number of digits",
      },
    ],
    docCases: [
      {
        description: "Compute a function selector",
        code: `set $sel @hash("transfer(address,uint256)")`,
      },
      {
        description: "Hash the ABI encoding of an address as bytes",
        code: 'set $leaf @hash(@abi.encode("address" 0xd0Dd6cEF72143E22cCED4867eb0d5F2328715533))',
      },
      {
        description: "Hash with sha256 instead of keccak256",
        code: `set $digest @hash("an example" sha256)`,
      },
    ],
    sampleArgs: ["exampleValue", "keccak256"],
  },
  helpers.hash.argDefs,
);
