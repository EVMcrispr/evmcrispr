import "../../setup";
import { beforeAll, expect } from "bun:test";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { helpers } from "../../../src/_generated";
import { fetchReleaseList, loadCompiler } from "../../../src/utils/solcLoader";

// One shared source across cases so the compile cache means a single real
// solc run per (source, options) pair.
const SRC =
  "pragma solidity 0.8.26; contract Counter { uint256 public n; function inc() public { n++; } }";
const SRC_ARG = `'${SRC}'`;
const URL_COUNTER = "https://sources.example.com/Counter.sol";
const URL_PARENT = "https://sources.example.com/Parent.sol";

const NPM_SRC =
  'pragma solidity 0.8.26; import "@fake/lib@1.0.0/contracts/FakeLib.sol"; contract UsesLib { function four() public pure returns (uint256) { return FakeLib.twice(2); } }';

// Pre-warm the compiler download (~9 MB on first use) so individual tests
// stay well inside the per-test timeout.
beforeAll(async () => {
  const { releases } = await fetchReleaseList();
  await loadCompiler(releases["0.8.26"]);
}, 120_000);

describeHelper(
  "@contracts:solidity",
  {
    module: "contracts",
    cases: [
      {
        name: "compiles inline source to [bytecode json name compiler]",
        input: `@contracts:solidity(${SRC_ARG})`,
        validate: (result) => {
          expect(result).toHaveLength(4);
          const [bytecode, json, name, compiler] = result;
          expect(bytecode.startsWith("0x60")).toBe(true);
          expect(bytecode.length).toBeGreaterThan(100);
          const input = JSON.parse(json);
          expect(input.language).toBe("Solidity");
          expect(input.sources["input.sol"].content).toBe(SRC);
          expect(input.settings.optimizer).toEqual({
            enabled: true,
            runs: 200,
          });
          expect(input.settings.viaIR).toBeUndefined();
          expect(name).toBe("input.sol:Counter");
          expect(compiler).toBe("0.8.26+commit.8a97fa7a");
        },
      },
      {
        name: "compiles a URL source",
        input: `@contracts:solidity('${URL_COUNTER}')`,
        validate: ([bytecode, , name]) => {
          expect(bytecode.startsWith("0x60")).toBe(true);
          expect(name).toBe(`${URL_COUNTER}:Counter`);
        },
      },
      {
        name: "reflects runs: / via-ir: named options in the settings",
        input: `@contracts:solidity(${SRC_ARG} runs:1000 via-ir:true)`,
        validate: ([, json]) => {
          const { settings } = JSON.parse(json);
          expect(settings.optimizer).toEqual({ enabled: true, runs: 1000 });
          expect(settings.viaIR).toBe(true);
        },
      },
      {
        name: "honors the contract: option",
        input: `@contracts:solidity('pragma solidity 0.8.26; contract A {} contract B {}' contract:B)`,
        validate: ([, , name]) => {
          expect(name).toBe("input.sol:B");
        },
      },
      {
        name: "honors an explicit version pin",
        input: `@contracts:solidity('pragma solidity ^0.8.0; contract Pinned {}' version:0.8.20)`,
        validate: ([, , , compiler]) => {
          expect(compiler).toBe("0.8.20+commit.a1b79de6");
        },
      },
      {
        name: "crawls relative imports from a URL root",
        input: `@contracts:solidity('${URL_PARENT}')`,
        validate: ([bytecode, json]) => {
          expect(bytecode.startsWith("0x60")).toBe(true);
          expect(Object.keys(JSON.parse(json).sources)).toEqual([
            URL_PARENT,
            "https://sources.example.com/Child.sol",
          ]);
        },
      },
      {
        name: "resolves version-pinned npm imports from a verified registry tarball",
        input: `@contracts:solidity('${NPM_SRC}')`,
        validate: ([bytecode, json]) => {
          expect(bytecode.startsWith("0x60")).toBe(true);
          expect(Object.keys(JSON.parse(json).sources).sort()).toEqual([
            "@fake/lib@1.0.0/contracts/FakeLib.sol",
            "@fake/lib@1.0.0/contracts/FakeUtil.sol",
            "input.sol",
          ]);
        },
      },
    ],
    errorCases: [
      {
        name: "should fail on a 404 source URL",
        input: `@contracts:solidity('https://sources.example.com/Missing.sol')`,
        error: "@solidity: 404",
      },
      {
        name: "should fail when the source has no deployable contract",
        input: `@contracts:solidity('pragma solidity 0.8.26; interface IThing { function f() external; }')`,
        error: "no deployable contract",
      },
      {
        name: "should fail listing candidates when several contracts are deployable",
        input: `@contracts:solidity('pragma solidity 0.8.26; contract A {} contract B {}')`,
        error: "several deployable contracts",
      },
      {
        name: "should fail on unknown options",
        input: `@contracts:solidity(${SRC_ARG} turbo:on)`,
        error: 'unknown named argument "turbo:"',
      },
      {
        name: "should fail on an unsatisfiable pragma (below the 0.6.0 floor)",
        input: `@contracts:solidity('pragma solidity ^0.4.24; contract Old {}')`,
        error: "no solc release",
      },
      {
        name: "should fail on an unknown pinned release",
        input: `@contracts:solidity(${SRC_ARG} version:9.9.9)`,
        error: 'unknown solc release "9.9.9"',
      },
      {
        name: "should fail on npm imports without a version pin",
        input: `@contracts:solidity('pragma solidity 0.8.26; import "@fake/lib/contracts/FakeLib.sol"; contract A {}')`,
        error: "must pin an exact package version",
      },
      {
        name: "should fail on relative imports in inline source",
        input: `@contracts:solidity('pragma solidity 0.8.26; import "./Lib.sol"; contract A {}')`,
        error: "not supported in inline source",
      },
      {
        name: "should fail on a Solidity compile error",
        input: `@contracts:solidity('pragma solidity 0.8.26; contract Broken { function f() public { revert( } }')`,
        error: "compilation failed",
      },
    ],
    sampleArgs: [SRC_ARG],
    docCases: [
      {
        description: "Compile and deploy an inline contract",
        code: `set $src <<<SOL
pragma solidity 0.8.26;
contract Counter {
  uint256 public n;
  function inc() public { n++; }
}
SOL
contracts:deploy $counter @contracts:solidity($src)`,
      },
      {
        description:
          "Compile a contract hosted at a URL with custom compiler options",
        code: `set $url 'https://sources.example.com/Counter.sol'
contracts:deploy $counter @contracts:solidity($url runs:1000 via-ir:true)`,
      },
      {
        description: "Take the pieces of the compilation",
        code: `set $url 'https://sources.example.com/Counter.sol'
set [$bytecode $json $name $compiler] @contracts:solidity($url)
print $name $compiler`,
      },
    ],
  },
  helpers.solidity.argDefs,
);
