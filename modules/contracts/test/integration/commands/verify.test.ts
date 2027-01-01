import "../../setup";
import { afterEach, beforeAll, beforeEach, describe, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";
import { expect, getPublicClient, getTransports } from "@evmcrispr/test-utils";
import {
  boxListener,
  createInterpreter as createTestInterpreter,
  describeCommand,
  evml,
  Interpreter,
  progressOf,
} from "@evmcrispr/test-utils/evml";
import {
  etherscanVerifiedFixtures,
  etherscanVerifyState,
} from "@evmcrispr/test-utils/msw/etherscan";
import type { PublicClient } from "viem";
import {
  concatHex,
  encodeAbiParameters,
  getAddress,
  getContractAddress,
  pad,
} from "viem";
import {
  compileStandardJson,
  matchesDeployedBytecode,
  selectVerifyTarget,
  withDeployedBytecodeSelection,
  withExplorerSourceNames,
} from "../../../src/utils/verification";

// Reused fixture from packages/test-utils. The address it lives under is
// `0x0000000000000000000000000000000000001234` (lowercased map key) and
// it represents a single-file `Verified` contract, compiler v0.8.20,
// optimizer 200 runs, MIT license, no constructor args.
const VERIFIED_ADDR_LOWER = "0x0000000000000000000000000000000000001234";
const VERIFIED_ADDR = getAddress(VERIFIED_ADDR_LOWER as `0x${string}`);

// Minimal contract creation bytecode reused from deploy.test.ts.
const BYTECODE =
  "0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe6080604052600080fdfea2646970667358221220abcd";
const SALT_1 = pad("0x01", { size: 32 });
const ARACHNID_CREATE2 = "0x4e59b44847b379578588920ca78fbf26c0b4956c";

// Test client runs against gnosis (chain id 100); see test-utils/client.ts.
const TARGET_CHAIN_ID = 100;

// API key is read at command-run time from process.env, so set it once
// before any test imports take effect. The MSW handlers ignore the key.
const ORIGINAL_API_KEY = process.env.VITE_ETHERSCAN_API_KEY;
process.env.VITE_ETHERSCAN_API_KEY = "test-key";

function lower(addr: string): string {
  return addr.toLowerCase();
}

/**
 * Escape a string for safe embedding inside a single-quoted DSL string
 * literal. The DSL parser decodes `\n`, `\r`, `\t`, `\'` and `\\`
 * escapes inside quoted strings (TextMate-style), so any literal
 * backslash in the JSON would otherwise be interpreted as the start of
 * an escape — turning `\n` (two chars) into a real newline and breaking
 * a verbatim round-trip. Doubling backslashes makes the parser decode
 * them back to single backslashes, preserving the JSON exactly.
 */
function escapeForDslString(s: string): string {
  return s.replace(/\\/g, "\\\\");
}

describe("Contracts > commands > verify", () => {
  // Enable submissions to the mock explorer without broadcasting any calls.
  const onAction = async () => undefined;
  const createInterpreter = (script: string, client: PublicClient) =>
    createTestInterpreter(script, client, { onAction });
  let client: PublicClient;

  beforeAll(() => {
    client = getPublicClient();
  });

  beforeEach(() => {
    etherscanVerifyState.reset();
    process.env.VITE_ETHERSCAN_API_KEY = "test-key";
  });

  afterEach(() => {
    // Restore the env var to whatever the surrounding test environment
    // had set (or remove it if it was unset originally).
    if (ORIGINAL_API_KEY === undefined) {
      delete process.env.VITE_ETHERSCAN_API_KEY;
      process.env.VITE_ETHERSCAN_API_KEY = "test-key";
    } else {
      process.env.VITE_ETHERSCAN_API_KEY = ORIGINAL_API_KEY;
    }
  });

  function boxed(script: string, cancelOn?: string) {
    const boxes: Entry[] = [];
    const controller = new AbortController();
    const interpreter = new Interpreter(evml.registry, {
      account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      transports: getTransports(),
      onEntry: boxListener((snapshot) => {
        boxes.push(snapshot);
        if (cancelOn && snapshot.detail?.includes(cancelOn)) controller.abort();
      }),
    });
    interpreter.switchChainId(TARGET_CHAIN_ID);
    return {
      boxes,
      done: interpreter.interpret(script, onAction, {
        signal: controller.signal,
      }),
    };
  }

  // ── Mirror happy paths ────────────────────────────────────────────

  it("never submits source to the explorer during a dry run", async () => {
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    const dry = new Interpreter(evml.registry, {
      transports: getTransports(),
      chainId: TARGET_CHAIN_ID,
    });
    const error = await dry.interpret(script).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
    expect(error).to.include("dry run");
  });

  it("mirror — same address, different chain: re-submits the verified source on the current chain", async () => {
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    const interp = createInterpreter(script, client);
    const actions = await interp.interpret();

    expect(actions).to.eql([]);
    const submitted = etherscanVerifyState.lastSubmit;
    expect(submitted).to.not.equal(undefined);
    if (!submitted) return;
    expect(submitted.get("contractaddress")).to.equal(VERIFIED_ADDR);
    expect(submitted.get("chainid")).to.equal(String(TARGET_CHAIN_ID));
    expect(submitted.get("module")).to.equal("contract");
    expect(submitted.get("action")).to.equal("verifysourcecode");
    expect(submitted.get("codeformat")).to.equal(
      "solidity-standard-json-input",
    );
    expect(submitted.get("compilerversion")).to.equal(
      "v0.8.20+commit.a1b79de6",
    );
    expect(submitted.get("contractname")).to.equal("Verified.sol:Verified");
    expect(submitted.get("licenseType")).to.equal("3"); // MIT

    const sourceCode = submitted.get("sourceCode") ?? "";
    const parsed = JSON.parse(sourceCode);
    expect(parsed.language).to.equal("Solidity");
    expect(parsed.sources["Verified.sol"].content).to.contain(
      "contract Verified",
    );
    expect(parsed.settings.optimizer.enabled).to.equal(true);
    expect(parsed.settings.optimizer.runs).to.equal(200);
    expect(parsed.settings.evmVersion).to.equal("paris");
  });

  it("submission: sends apikey/chainid/module/action as URL query params (Etherscan v2 requirement)", async () => {
    // Etherscan V2's `verifysourcecode` POST rejects requests where these
    // identifiers live in the form body with `Missing or unsupported
    // chainid parameter (required for v2 api)`. This test pins the wire
    // format so a regression to body-only submission can't sneak back in.
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    await createInterpreter(script, client).interpret();

    const urlParams = etherscanVerifyState.lastSubmitUrlParams;
    if (!urlParams) throw new Error("expected lastSubmitUrlParams to be set");
    expect(urlParams.get("apikey")).to.equal("test-key");
    expect(urlParams.get("chainid")).to.equal(String(TARGET_CHAIN_ID));
    expect(urlParams.get("module")).to.equal("contract");
    expect(urlParams.get("action")).to.equal("verifysourcecode");

    // Conversely, the contract payload (large + per-submission) belongs
    // in the form body, not the URL.
    expect(urlParams.has("sourceCode")).to.equal(false);
    expect(urlParams.has("contractaddress")).to.equal(false);
  });

  it("mirror — accepts a viem chain name (e.g. `optimism`) for --mirror-chain", async () => {
    // Optimism = chain id 10. The Etherscan MSW only keys fixtures by
    // address (chainid is just echoed as a query param), so the actual
    // assertion is that the command parses + resolves the name without
    // throwing and successfully submits.
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain optimism --poll-interval 0`;
    const interp = createInterpreter(script, client);
    await interp.interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("expected POST submission");
    expect(submitted.get("contractaddress")).to.equal(VERIFIED_ADDR);
    expect(submitted.get("chainid")).to.equal(String(TARGET_CHAIN_ID));
  });

  it("mirror — different address, same chain: uses --mirror-address for source lookup", async () => {
    const TARGET = "0x000000000000000000000000000000000000fffa";
    const script = `load contracts\ncontracts:verify ${TARGET} --mirror-address ${VERIFIED_ADDR} --poll-interval 0`;
    const interp = createInterpreter(script, client);
    await interp.interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    expect(submitted).to.not.equal(undefined);
    if (!submitted) return;
    expect(submitted.get("contractaddress")).to.equal(getAddress(TARGET));
    // chainid is the *target* chain (gnosis), not the source.
    expect(submitted.get("chainid")).to.equal(String(TARGET_CHAIN_ID));
    expect(submitted.get("compilerversion")).to.equal(
      "v0.8.20+commit.a1b79de6",
    );
  });

  it("mirror — different address AND chain: combines both selectors", async () => {
    const TARGET = "0x000000000000000000000000000000000000fffb";
    const script = `load contracts\ncontracts:verify ${TARGET} --mirror-chain 1 --mirror-address ${VERIFIED_ADDR} --poll-interval 0`;
    const interp = createInterpreter(script, client);
    await interp.interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("expected POST submission");
    expect(submitted.get("contractaddress")).to.equal(getAddress(TARGET));
    expect(submitted.get("contractname")).to.equal("Verified.sol:Verified");
  });

  // ── Mirror normalisation of `SourceCode` shapes ──────────────────

  it("mirror normalisation: strips outer braces from a `{{...}}` Standard JSON wrapper", async () => {
    const ADDR_DOUBLE = "0x0000000000000000000000000000000000002001";
    const standardJson = JSON.stringify({
      language: "Solidity",
      sources: {
        "src/Wrapped.sol": {
          content:
            "// SPDX-License-Identifier: Apache-2.0\npragma solidity ^0.8.0;\ncontract Wrapped { constructor(uint256 n) {} }",
        },
      },
      settings: { optimizer: { enabled: false, runs: 200 } },
    });
    etherscanVerifiedFixtures[ADDR_DOUBLE] = {
      status: "1",
      message: "OK",
      result: [
        {
          SourceCode: `{${standardJson}}`,
          ABI: "[]",
          ContractName: "Wrapped",
          CompilerVersion: "v0.8.21+commit.d9974bed",
          OptimizationUsed: "0",
          Runs: "200",
          ConstructorArguments: "ab".repeat(32),
          EVMVersion: "shanghai",
          Library: "",
          LicenseType: "Unknown", // the header of the source says it
          Proxy: "0",
          Implementation: "",
          SwarmSource: "",
        },
      ],
    };

    try {
      await createInterpreter(
        `load contracts\ncontracts:verify 0x000000000000000000000000000000000000aaaa --mirror-address ${ADDR_DOUBLE} --poll-interval 0`,
        client,
      ).interpret();

      const submitted = etherscanVerifyState.lastSubmit;
      if (!submitted) throw new Error("expected POST submission");

      const submittedSource = submitted.get("sourceCode") ?? "";
      // Outer braces should be stripped — JSON should parse cleanly to the
      // original payload (not the double-wrapped form).
      const parsed = JSON.parse(submittedSource);
      expect(parsed.language).to.equal("Solidity");
      expect(parsed.sources["src/Wrapped.sol"].content).to.contain(
        "contract Wrapped",
      );
      expect(submitted.get("contractname")).to.equal("src/Wrapped.sol:Wrapped");
      expect(submitted.get("constructorArguements")).to.equal("ab".repeat(32));
      expect(submitted.get("compilerversion")).to.equal(
        "v0.8.21+commit.d9974bed",
      );
      expect(submitted.get("licenseType")).to.equal("12"); // Apache-2.0
    } finally {
      delete etherscanVerifiedFixtures[ADDR_DOUBLE];
    }
  });

  it("mirror: keeps unwrapped Standard JSON settings and finds the source declaring the contract", async () => {
    const source = "0x0000000000000000000000000000000000002035";
    const standard = {
      language: "Solidity",
      sources: {
        "imports/Lib.sol": {
          content:
            '// contract Foo {}\nlibrary Lib { string constant info = "contract Foo"; }',
        },
        "src/File.sol": { content: "contract /* version 2 */ Foo {}" },
      },
      settings: { viaIR: true, optimizer: { enabled: true, runs: 0 } },
    };
    etherscanVerifiedFixtures[source] = {
      status: "1",
      message: "OK",
      result: [
        {
          SourceCode: JSON.stringify(standard),
          ContractName: "Foo",
          CompilerVersion: "v0.8.20+commit.a1b79de6",
          ABI: "[]",
        },
      ],
    };
    try {
      await boxed(
        `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-address ${source}`,
      ).done;
      const body = etherscanVerifyState.lastSubmit!;
      expect(JSON.parse(body.get("sourceCode")!)).to.eql(standard);
      expect(body.get("contractname")).to.equal("src/File.sol:Foo");
    } finally {
      delete etherscanVerifiedFixtures[source];
    }
  });

  it("mirror: links unqualified libraries under each real source file", async () => {
    const source = "0x0000000000000000000000000000000000002037";
    const files = {
      "src/A.sol": { content: "contract A {}" },
      "lib/Lib.sol": { content: "library Lib {}" },
    };
    etherscanVerifiedFixtures[source] = {
      status: "1",
      message: "OK",
      result: [
        {
          SourceCode: JSON.stringify(files),
          ContractName: "A",
          CompilerVersion: "v0.8.20+commit.a1b79de6",
          ABI: "[]",
          Library: `Lib:${VERIFIED_ADDR}`,
        },
      ],
    };
    try {
      await boxed(
        `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-address ${source}`,
      ).done;
      const body = etherscanVerifyState.lastSubmit!;
      expect(JSON.parse(body.get("sourceCode")!).settings.libraries).to.eql({
        "src/A.sol": { Lib: VERIFIED_ADDR },
        "lib/Lib.sol": { Lib: VERIFIED_ADDR },
      });
    } finally {
      delete etherscanVerifiedFixtures[source];
    }
  });

  for (const [field, value, message] of [
    ["Runs", "9007199254740993", "optimizer runs"],
    ["CompilerVersion", "", "--compiler"],
    ["SourceCode", "{{broken}}", "Standard JSON"],
  ]) {
    it(`mirror: refuses invalid ${field} before submission`, async () => {
      const source = "0x0000000000000000000000000000000000002038";
      etherscanVerifiedFixtures[source] = {
        status: "1",
        message: "OK",
        result: [
          {
            SourceCode: "contract A {}",
            ContractName: "A",
            CompilerVersion: "v0.8.20+commit.a1b79de6",
            ABI: "[]",
            OptimizationUsed: "1",
            [field]: value,
          },
        ],
      };
      try {
        const error = await boxed(
          `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-address ${source}`,
        ).done.then(
          () => "",
          (e: Error) => e.message,
        );
        expect(error).to.include(message);
        expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
      } finally {
        delete etherscanVerifiedFixtures[source];
      }
    });
  }

  for (const [file, version, runs, reason] of [
    ["Other.sol:Foo", "0.8.26+commit.8a97fa7a", 0, "Other.sol"],
    ["Foo", "0.8.26+commit.8a97fa7a", 0, "qualified"],
    ["A.sol:Foo", "0.8.26", 0, "long version"],
    ["A.sol:Foo", "   ", 0, "--compiler"],
    ["A.sol:Foo", "0.8.26+commit.8a97fa7a", -1, "optimizer runs"],
  ] as const) {
    it(`refuses invalid Standard JSON verification before submission (${reason})`, async () => {
      const source = JSON.stringify({
        language: "Solidity",
        sources: { "A.sol": { content: "contract Foo {}" } },
        settings: { optimizer: { enabled: true, runs } },
      });
      const error = await boxed(
        `load contracts\ncontracts:verify ${VERIFIED_ADDR} --source '${source}' --contract-name "${file}" --compiler "${version}" --poll-interval 0`,
      ).done.then(
        () => "",
        (e: Error) => e.message,
      );
      expect(error).to.include(reason);
      expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
    });
  }

  it("mirror: refuses ambiguous names unless the explorer names the source file", async () => {
    const source = "0x0000000000000000000000000000000000002036";
    const contract = {
      SourceCode: JSON.stringify({
        "one/A.sol": { content: "contract A {}" },
        "two/A.sol": { content: "contract A {}" },
      }),
      ContractName: "A",
      CompilerVersion: "v0.8.20+commit.a1b79de6",
      ABI: "[]",
      OptimizationUsed: "1",
      Runs: "0",
    };
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-address ${source}`;
    etherscanVerifiedFixtures[source] = {
      status: "1",
      message: "OK",
      result: [contract],
    };
    try {
      const error = await boxed(script).done.then(
        () => "",
        (e: Error) => e.message,
      );
      expect(error).to.include("--contract-name");
      expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
      Object.assign(contract, { ContractFileName: "two/A.sol" });
      await boxed(script).done;
      const body = etherscanVerifyState.lastSubmit!;
      expect(body.get("contractname")).to.equal("two/A.sol:A");
      expect(
        JSON.parse(body.get("sourceCode")!).settings.optimizer.runs,
      ).to.equal(0);
    } finally {
      delete etherscanVerifiedFixtures[source];
    }
  });

  it("does not submit half a byte of pre-encoded constructor data", async () => {
    const error = await boxed(
      `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --constructor-args-hex @bytes(1)`,
    ).done.then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).to.include("whole bytes");
    expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
  });

  it("mirror normalisation: wraps a flat multi-file dict into a Standard JSON Input", async () => {
    const ADDR_FLAT = "0x0000000000000000000000000000000000002002";
    const flatDict = JSON.stringify({
      "Foo.sol": {
        content: "// SPDX\npragma solidity ^0.8.0;\ncontract Foo {}",
      },
      "Bar.sol": {
        content: "// SPDX\npragma solidity ^0.8.0;\ncontract Bar {}",
      },
    });
    etherscanVerifiedFixtures[ADDR_FLAT] = {
      status: "1",
      message: "OK",
      result: [
        {
          SourceCode: flatDict,
          ABI: "[]",
          ContractName: "Foo",
          CompilerVersion: "v0.8.20+commit.a1b79de6",
          OptimizationUsed: "1",
          Runs: "10000",
          ConstructorArguments: "",
          EVMVersion: "Default",
          Library: "",
          LicenseType: "MIT",
          Proxy: "0",
          Implementation: "",
          SwarmSource: "",
        },
      ],
    };

    try {
      await createInterpreter(
        `load contracts\ncontracts:verify 0x000000000000000000000000000000000000aaab --mirror-address ${ADDR_FLAT} --poll-interval 0`,
        client,
      ).interpret();

      const submitted = etherscanVerifyState.lastSubmit;
      if (!submitted) throw new Error("expected POST submission");
      const parsed = JSON.parse(submitted.get("sourceCode") ?? "");
      expect(parsed.language).to.equal("Solidity");
      expect(parsed.sources["Foo.sol"].content).to.contain("contract Foo");
      expect(parsed.sources["Bar.sol"].content).to.contain("contract Bar");
      expect(parsed.settings.optimizer.enabled).to.equal(true);
      expect(parsed.settings.optimizer.runs).to.equal(10000);
      // EVMVersion was "Default" so it should be omitted from settings.
      expect(parsed.settings.evmVersion).to.equal(undefined);
    } finally {
      delete etherscanVerifiedFixtures[ADDR_FLAT];
    }
  });

  // ── Self-mirror guard ─────────────────────────────────────────────

  it("self-mirror guard: throws when --mirror-chain + --mirror-address resolve to the current (chain, address)", async () => {
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain ${TARGET_CHAIN_ID} --mirror-address ${VERIFIED_ADDR}`;
    const interp = createInterpreter(script, client);
    let caught: Error | undefined;
    try {
      await interp.interpret();
    } catch (e: any) {
      caught = e;
    }
    expect(caught).to.not.equal(undefined);
    expect(caught!.message).to.include("self-mirror");
  });

  // ── Explicit mode ────────────────────────────────────────────────

  it("explicit: forwards Standard JSON verbatim with codeformat=solidity-standard-json-input", async () => {
    const standardJson = JSON.stringify({
      language: "Solidity",
      sources: {
        "src/Foo.sol": {
          content:
            "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Foo {}",
        },
      },
      settings: { optimizer: { enabled: true, runs: 200 } },
    });
    const ADDR = "0x000000000000000000000000000000000000ffec";
    const script = `load contracts\ncontracts:verify ${ADDR} --source '${escapeForDslString(standardJson)}' --contract-name "src/Foo.sol:Foo" --compiler "0.8.20+commit.a1b79de6" --poll-interval 0`;
    const interp = createInterpreter(script, client);
    await interp.interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("expected POST submission");
    expect(submitted.get("codeformat")).to.equal(
      "solidity-standard-json-input",
    );
    expect(submitted.get("sourceCode")).to.equal(standardJson);
    expect(submitted.get("contractname")).to.equal("src/Foo.sol:Foo");
    expect(submitted.get("compilerversion")).to.equal(
      "v0.8.20+commit.a1b79de6",
    );
    expect(submitted.get("licenseType")).to.equal("3");
    // No constructor args were provided and no mirror to inherit from →
    // the constructorArguements field must be absent.
    expect(submitted.has("constructorArguements")).to.equal(false);
  });

  it("explicit: takes the source, name and compiler of a compilation", async () => {
    const ADDR = "0x000000000000000000000000000000000000ffef";
    const script = `load contracts
set $build @contracts:solidity('pragma solidity 0.8.26; contract A {} contract B {}' contract:B runs:1000 evm:cancun)
contracts:verify ${ADDR} --source $build --poll-interval 0`;
    await createInterpreter(script, client).interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("expected POST submission");
    const { settings } = JSON.parse(submitted.get("sourceCode") ?? "");
    expect(settings.optimizer.runs).to.equal(1000);
    expect(settings.evmVersion).to.equal("cancun");
    expect(submitted.get("contractname")).to.equal("input.sol:B");
    expect(submitted.get("compilerversion")).to.equal(
      "v0.8.26+commit.8a97fa7a",
    );
  }, 120_000);

  it("explicit: a source loaded from a URL is submitted under names without colons", async () => {
    const script = `load contracts
contracts:verify ${VERIFIED_ADDR} --source @contracts:solidity('https://sources.example.com/Parent.sol') --poll-interval 0`;
    await createInterpreter(script, client).interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("nothing was submitted");
    expect(submitted.get("contractname")).to.equal(
      "https/sources.example.com/Parent.sol:Parent",
    );
    const { sources } = JSON.parse(submitted.get("sourceCode") ?? "");
    expect(Object.keys(sources)).to.include(
      "https/sources.example.com/Child.sol",
    );
    expect(Object.keys(sources).join(" ")).to.not.contain(":");
  }, 120_000);

  it("explicit: the renamed sources compile to the code that was deployed", async () => {
    // Relative and absolute URL imports, a library linked by file, and a
    // main file whose URL has no extension.
    const root = "ipfs://bafyroot";
    const input = JSON.stringify({
      language: "Solidity",
      sources: {
        [root]: {
          content: `pragma solidity 0.8.26; import "https://host.example:8080/a/B.sol"; contract A is B { function f(uint256 x) public pure returns (uint256) { return L.g(x) + b(); } }`,
        },
        "https://host.example:8080/a/B.sol": {
          content: `pragma solidity 0.8.26; import "../L.sol"; contract B { function b() public pure returns (uint256) { return 7; } }`,
        },
        "https://host.example:8080/L.sol": {
          content: `pragma solidity 0.8.26; library L { function g(uint256 x) external pure returns (uint256) { return x * 3; } }`,
        },
      },
      settings: {
        optimizer: { enabled: true, runs: 200 },
        viaIR: true,
        libraries: {
          "https://host.example:8080/L.sol": { L: VERIFIED_ADDR },
        },
      },
    });
    const renamed = withExplorerSourceNames(input, `${root}:A`);
    expect(renamed.contractName).to.equal("ipfs/bafyroot.sol:A");
    expect(
      Object.keys(JSON.parse(renamed.sourceCode).sources).join(" "),
    ).to.not.contain(":");

    const compile = async (json: string, name: string) =>
      selectVerifyTarget(
        await compileStandardJson(
          withDeployedBytecodeSelection(json),
          "0.8.26+commit.8a97fa7a",
        ),
        name,
      ).deployedBytecode;
    const deployed = await compile(input, `${root}:A`);
    expect(deployed.toLowerCase()).to.contain(VERIFIED_ADDR_LOWER.slice(-4));
    expect(
      matchesDeployedBytecode(
        deployed,
        await compile(renamed.sourceCode, renamed.contractName),
      ),
    ).to.eql({ match: true });
  }, 120_000);

  it("explicit: sources whose main file has no colon are submitted untouched", () => {
    const input = `{ "sources": { "src/Foo.sol": { "content": "" } } }`;
    expect(withExplorerSourceNames(input, "src/Foo.sol:Foo")).to.eql({
      sourceCode: input,
      contractName: "src/Foo.sol:Foo",
    });
  });

  it("explicit: --constructor + --constructor-args produce expected ABI-encoded constructorArguements", async () => {
    const standardJson = JSON.stringify({
      language: "Solidity",
      sources: {
        "src/Tok.sol": {
          content: "// SPDX\npragma solidity ^0.8.0;\ncontract Tok {}",
        },
      },
      settings: { optimizer: { enabled: false, runs: 200 } },
    });
    const ADDR = "0x000000000000000000000000000000000000ffed";
    const script = `load contracts\ncontracts:verify ${ADDR} --source '${escapeForDslString(standardJson)}' --contract-name "src/Tok.sol:Tok" --compiler "0.8.20+commit.a1b79de6" --constructor "constructor(uint256,address)" --constructor-args [1e18 0x000000000000000000000000000000000000beef] --poll-interval 0`;
    const interp = createInterpreter(script, client);
    await interp.interpret();

    const expected = encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }],
      [1000000000000000000n, "0x000000000000000000000000000000000000beef"],
    ).slice(2);
    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("expected POST submission");
    expect(submitted.get("constructorArguements")).to.equal(expected);
  });

  it("explicit: --constructor-args-hex passes pre-encoded args verbatim", async () => {
    const standardJson = JSON.stringify({
      language: "Solidity",
      sources: {
        "src/Tok.sol": {
          content: "// SPDX\npragma solidity ^0.8.0;\ncontract Tok {}",
        },
      },
      settings: { optimizer: { enabled: false, runs: 200 } },
    });
    const ADDR = "0x000000000000000000000000000000000000ffee";
    const HEX =
      "0x000000000000000000000000000000000000000000000000000000000000002a";
    const script = `load contracts\ncontracts:verify ${ADDR} --source '${escapeForDslString(standardJson)}' --contract-name "src/Tok.sol:Tok" --compiler "0.8.20+commit.a1b79de6" --constructor-args-hex ${HEX} --poll-interval 0`;
    const interp = createInterpreter(script, client);
    await interp.interpret();

    const submitted = etherscanVerifyState.lastSubmit;
    if (!submitted) throw new Error("expected POST submission");
    // 0x prefix is stripped before sending to Etherscan.
    expect(submitted.get("constructorArguements")).to.equal(HEX.slice(2));
  });

  // ── deploy + verify chains for CREATE2 / CREATE3 ──────────────────

  it("CREATE2 deploy + verify mirror: targets the predicted CREATE2 address", async () => {
    const predicted = getContractAddress({
      opcode: "CREATE2",
      from: ARACHNID_CREATE2,
      salt: SALT_1,
      bytecode: BYTECODE as `0x${string}`,
    });
    // The mirror source can stay on the existing 0x...1234 fixture; we
    // just validate that `verify` resolves $tok to `predicted` and posts
    // it as `contractaddress`.
    etherscanVerifiedFixtures[lower(predicted)] =
      etherscanVerifiedFixtures[VERIFIED_ADDR_LOWER];
    try {
      const script = `load contracts\ncontracts:deploy ${BYTECODE} --create2 ${SALT_1} => [$tok]\ncontracts:verify $tok --mirror-chain 1 --poll-interval 0`;
      const interp = createInterpreter(script, client);
      await interp.interpret();

      const submitted = etherscanVerifyState.lastSubmit;
      if (!submitted) throw new Error("expected POST submission");
      expect(submitted.get("contractaddress")).to.equal(predicted);
    } finally {
      delete etherscanVerifiedFixtures[lower(predicted)];
    }
  });

  it("CREATE2 deploy + verify with matching --constructor encodes the same args as deploy", async () => {
    const ctorEncoded = encodeAbiParameters(
      [{ type: "address" }],
      ["0x000000000000000000000000000000000000beef"],
    );
    const initCode = concatHex([BYTECODE as `0x${string}`, ctorEncoded]);
    const predicted = getContractAddress({
      opcode: "CREATE2",
      from: ARACHNID_CREATE2,
      salt: SALT_1,
      bytecode: initCode,
    });
    etherscanVerifiedFixtures[lower(predicted)] =
      etherscanVerifiedFixtures[VERIFIED_ADDR_LOWER];
    try {
      const script = [
        "load contracts",
        `contracts:deploy ${BYTECODE} --create2 ${SALT_1} --constructor "constructor(address)" --constructor-args [0x000000000000000000000000000000000000beef] => [$tok]`,
        `contracts:verify $tok --mirror-chain 1 --constructor "constructor(address)" --constructor-args [0x000000000000000000000000000000000000beef] --poll-interval 0`,
      ].join("\n");
      const interp = createInterpreter(script, client);
      await interp.interpret();

      const submitted = etherscanVerifyState.lastSubmit;
      if (!submitted) throw new Error("expected POST submission");
      expect(submitted.get("contractaddress")).to.equal(predicted);
      expect(submitted.get("constructorArguements")).to.equal(
        ctorEncoded.slice(2),
      );
    } finally {
      delete etherscanVerifiedFixtures[lower(predicted)];
    }
  });

  // ── Polling: pending → pass, and timeout ──────────────────────────

  it("stops polling as soon as the run is cancelled", async () => {
    const pending = {
      status: "0",
      message: "NOTOK",
      result: "Pending in queue",
    };
    etherscanVerifyState.statusQueue = [pending, pending];
    const { done } = boxed(
      `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0.1`,
      "Pending in queue",
    );
    await done.catch(() => {});
    // The host can return while the command is still sleeping.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(etherscanVerifyState.statusQueue).to.have.length(1);
  });

  for (const result of [
    "Fail - did not pass verification",
    "Fail - unable to check if already verified",
  ]) {
    it(`does not report success for "${result}"`, async () => {
      etherscanVerifyState.statusResponse = {
        status: "0",
        message: "NOTOK",
        result,
      };
      const error = await boxed(
        `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`,
      ).done.then(
        () => "",
        (e: Error) => e.message,
      );
      expect(error).to.include(result);
    });
  }

  it("refuses invalid timing before submitting the source", async () => {
    for (const [option, value] of [
      ["timeout", "0"],
      ["timeout", "-1"],
      ["poll-interval", "-1"],
      ["timeout", "1e13"],
      ["poll-interval", "1e13"],
      ["timeout", "1e400"],
    ]) {
      etherscanVerifyState.reset();
      const error = await boxed(
        `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --${option} ${value}`,
      ).done.then(
        () => "",
        (e: Error) => e.message,
      );
      expect(error).to.include(`--${option}`);
      expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
    }
  });

  it("limits the delay before the next status poll to the remaining timeout", async () => {
    etherscanVerifyState.statusResponse = {
      status: "0",
      message: "NOTOK",
      result: "Pending in queue",
    };
    const started = Date.now();
    const error = await boxed(
      `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 2 --timeout 0.1`,
    ).done.then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).to.include("timed out after 0.1s");
    expect(Date.now() - started).to.be.lessThan(1500);
  });

  it("polling: keeps polling on `Pending in queue` and succeeds on subsequent `Pass - Verified`", async () => {
    etherscanVerifyState.statusQueue = [
      { status: "0", message: "NOTOK", result: "Pending in queue" },
      { status: "1", message: "OK", result: "Pass - Verified" },
    ];
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    const { boxes, done } = boxed(script);
    await done;
    expect(etherscanVerifyState.statusQueue.length).to.equal(0);
    const last = boxes.at(-1)!;
    expect(last.title).to.match(/^Verify \w+ on Etherscan$/);
    expect(last.state).to.equal("done");
    expect(last.detail).to.equal("Verified");
    expect(progressOf(last)).to.eql([3, 3]);
    expect(last.history!).to.eql([
      "Submitting the source",
      "Submitted. Waiting for Etherscan",
      "Pending in queue",
    ]);
    expect(Object.values(last.links ?? {})[0]).to.include(
      `/address/${VERIFIED_ADDR}#code`,
    );
  });

  it("polling: gives up after --timeout", async () => {
    etherscanVerifyState.statusQueue = Array.from({ length: 1000 }, () => ({
      status: "0",
      message: "NOTOK",
      result: "Pending in queue",
    }));
    const started = Date.now();
    const error = await boxed(
      `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0.05 --timeout 1`,
    ).done.then(
      () => undefined,
      (err: Error) => err,
    );
    expect(error?.message).to.include("timed out after 1s");
    expect(Date.now() - started).to.be.lessThan(10_000);
  });

  it("box: says the explorer's words when it refuses, without its markup", async () => {
    etherscanVerifyState.statusResponse = {
      status: "0",
      message: "NOTOK",
      result: "Fail - Unable to verify [here](https://evil.example)",
    };
    const { boxes, done } = boxed(
      `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`,
    );
    await done.catch(() => {});
    expect(boxes.at(-1)!.state).to.equal("failed");
    expect(boxes.at(-1)!.detail).to.equal(
      "Fail - Unable to verify here(https:/evil.example)",
    );
  });

  it("polling: throws on `Fail - Unable to verify`", async () => {
    etherscanVerifyState.statusResponse = {
      status: "0",
      message: "NOTOK",
      result: "Fail - Unable to verify",
    };
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    const interp = createInterpreter(script, client);
    let caught: Error | undefined;
    try {
      await interp.interpret();
    } catch (e: any) {
      caught = e;
    }
    expect(caught).to.not.equal(undefined);
    expect(caught!.message).to.include("Fail - Unable to verify");
  });

  it("submit: treats `Contract source code already verified` as success (no throw, no poll)", async () => {
    etherscanVerifyState.submitResponse = {
      status: "0",
      message: "NOTOK",
      result: "Contract source code already verified",
    };
    // Make any status poll blow up so we can assert polling was skipped.
    etherscanVerifyState.statusResponse = {
      status: "0",
      message: "NOTOK",
      result: "Fail - status poll should not have run",
    };
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    const actions = await createInterpreter(script, client).interpret();
    expect(actions).to.eql([]);
  });

  it("submit: throws when Etherscan rejects the submission upfront", async () => {
    etherscanVerifyState.submitResponse = {
      status: "0",
      message: "NOTOK",
      result: "Daily rate limit exceeded",
    };
    const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --poll-interval 0`;
    const interp = createInterpreter(script, client);
    let caught: Error | undefined;
    try {
      await interp.interpret();
    } catch (e: any) {
      caught = e;
    }
    expect(caught).to.not.equal(undefined);
    expect(caught!.message).to.include("Etherscan rejected submission");
    expect(caught!.message).to.include("Daily rate limit exceeded");
  });

  it("missing API key: mirror fetch works keyless (Blockscout) but submission throws a clear error", async () => {
    delete process.env.VITE_ETHERSCAN_API_KEY;
    try {
      const script = `load contracts\ncontracts:verify ${VERIFIED_ADDR} --mirror-chain 1`;
      const interp = createInterpreter(script, client);
      let caught: Error | undefined;
      try {
        await interp.interpret();
      } catch (e: any) {
        caught = e;
      }
      expect(caught).to.not.equal(undefined);
      expect(caught!.message).to.include("VITE_ETHERSCAN_API_KEY");
      expect(etherscanVerifyState.lastSubmit).to.equal(undefined);
    } finally {
      process.env.VITE_ETHERSCAN_API_KEY = "test-key";
    }
  });

  it("mirror: throws when the source address is not verified on the source chain", async () => {
    // 0x...beef is not in `etherscanVerifiedFixtures`, so `getsourcecode`
    // returns the unverified envelope.
    const script = `load contracts\ncontracts:verify 0x000000000000000000000000000000000000fade --mirror-address 0x00000000000000000000000000000000000000ee --poll-interval 0`;
    const interp = createInterpreter(script, client);
    let caught: Error | undefined;
    try {
      await interp.interpret();
    } catch (e: any) {
      caught = e;
    }
    expect(caught).to.not.equal(undefined);
    expect(caught!.message).to.include("no verified source");
  });
});

// ── Argument / opt validation (string-error cases via describeCommand) ──

describeCommand("verify", {
  module: "contracts",
  preamble: "load contracts",
  describeName: "Contracts > commands > verify validation",
  errorCases: [
    {
      name: "should be rejected inside batch (batchable: false)",
      script: `batch (
  contracts:verify ${VERIFIED_ADDR} --mirror-chain 1
)`,
      error: 'command "verify" cannot be used inside batch',
    },
    {
      name: "explicit mode requires --source/--contract-name/--compiler",
      script: `contracts:verify ${VERIFIED_ADDR}`,
      error: "explicit mode requires",
    },
    {
      name: "a compilation --source excludes --contract-name and --compiler",
      script: `contracts:verify ${VERIFIED_ADDR} --source [0x6080 '{}' "input.sol:Foo" "0.8.26+commit.8a97fa7a"] --contract-name Bar`,
      error: "already says",
    },
    {
      name: "a list that is not a compilation is rejected",
      script: `contracts:verify ${VERIFIED_ADDR} --source ["a" "b"]`,
      error: "[bytecode json name compiler]",
    },
    {
      name: "--constructor requires --constructor-args",
      script: `contracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --constructor "constructor(uint256)"`,
      error: "verify --constructor requires --constructor-args",
    },
    {
      name: "--constructor-args requires --constructor",
      script: `contracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --constructor-args [1]`,
      error: "verify --constructor-args requires --constructor",
    },
    {
      name: "--constructor-args-hex is mutually exclusive with --constructor",
      script: `contracts:verify ${VERIFIED_ADDR} --mirror-chain 1 --constructor "constructor(uint256)" --constructor-args [1] --constructor-args-hex 0xdeadbeef`,
      error: "mutually exclusive",
    },
    {
      name: "--mirror-chain rejects unknown chain names with a clear error",
      script: `contracts:verify ${VERIFIED_ADDR} --mirror-chain notarealchain --poll-interval 0`,
      error: "must be a chain id or a camelCase viem chain name",
    },
  ],
});
