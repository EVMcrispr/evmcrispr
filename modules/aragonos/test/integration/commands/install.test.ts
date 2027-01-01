import "../../setup";

import { it } from "bun:test";
import { type Action, abiBindingKey, BindingsSpace } from "@evmcrispr/sdk";
import { CommandError } from "@evmcrispr/sdk/host";
import { encodeFunctionData, isAddress, parseAbi, parseAbiItem } from "viem";

const encodeActCall = (signature: string, params: any[] = []): string =>
  encodeFunctionData({
    abi: [parseAbiItem(`function ${signature}`)],
    functionName: signature.split("(")[0],
    args: params,
  });

import {
  expect,
  getPublicClient,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { createInterpreter, describeCommand } from "@evmcrispr/test-utils/evml";
import { DAO } from "../../fixtures";
import { APP } from "../../fixtures/mock-app";
import { createTestAction } from "../../test-helpers/actions";
import { findAragonOSCommandNode } from "../../test-helpers/aragonos";
import { giveRole } from "../../test-helpers/roles";

const {
  appId,
  appIdentifier,
  codeAddress,
  initializeParams,
  initializeUnresolvedParams,
  initializeSignature,
} = APP;
const preamble = `load aragonos [install new-token @app @nextApp]\naragonos:connect ${DAO.kernel} (`;

describeCommand("install", {
  describeName: "AragonOS > commands > install <repo> [initParams]",
  module: "aragonos",
  preamble,
  docCases: [
    {
      description: "Install a token-manager app",
      code: "aragonos:connect 0x1fc7e8d8e4bbbef77a4d035aec189373b52125a8 (\n  aragonos:install token-manager @aragonos:app(agent) false 1000e18 => [$tm]\n)",
    },
  ],
  cases: [
    {
      name: "should return a correct install action",
      script: `install ${appIdentifier} ${initializeUnresolvedParams.join(" ")} => [$app]\n)`,
      validate: async (installationActions, interpreter) => {
        const expectedInstallationActions: Action[] = [
          createTestAction("newAppInstance", DAO.kernel, [
            appId,
            codeAddress,
            encodeActCall(initializeSignature, initializeParams),
            false,
          ]),
        ];
        const installedAddress = interpreter.getBinding(
          "$app",
          BindingsSpace.USER,
        );

        expect(installedAddress, "install variable not bound").to.exist;
        expect(isAddress(installedAddress as string)).to.be.true;
        expect(installationActions, "installation actions mismatch").to.eql(
          expectedInstallationActions,
        );
      },
    },
    {
      name: "should return a correct install action given a specific version",
      script: `install ${appIdentifier} ${initializeUnresolvedParams.join(
        " ",
      )} --version 1.0.1 => [$app]\n)`,
      validate: async (installationActions, _interpreter) => {
        const specificVersion = "0x714c925ede405687752c4ad32078137c4f179538";

        const expectedInstallationActions = [
          createTestAction("newAppInstance", DAO.kernel, [
            appId,
            specificVersion,
            encodeActCall(initializeSignature, initializeParams),
            false,
          ]),
        ];

        expect(installationActions, "installation actions mismatch").to.eql(
          expectedInstallationActions,
        );
      },
    },
    {
      name: "should install a second instance of an already installed app",
      setup: (client) =>
        giveRole(
          client,
          DAO.acl,
          TEST_ACCOUNT_ADDRESS,
          DAO.kernel,
          "APP_MANAGER_ROLE",
        ),
      script: `new-token "One" ONE @nextApp => [$one]
install ${appIdentifier} $one false 0 => [$app1]
new-token "Two" TWO @nextApp => [$two]
install ${appIdentifier} $two false 0 => [$app2]
set $resolved1 @app(${appIdentifier})
set $resolved2 @app(${appIdentifier} 1)
)`,
      validate: async (installationActions, interpreter) => {
        const binding = (name: string) =>
          interpreter.getBinding(name, BindingsSpace.USER);

        // Each token is created and given its controller.
        expect(installationActions).to.have.lengthOf(6);
        expect(binding("$app1"), "first install variable mismatch").to.equal(
          binding("$resolved1"),
        );
        expect(binding("$app2"), "second install variable mismatch").to.equal(
          binding("$resolved2"),
        );
      },
    },
  ],
  errorCases: [
    {
      name: "should fail passing an invalid repo identifier",
      script: `install Invalid-Repo ${initializeUnresolvedParams.join(" ")} => [$app]\n)`,
      error: (interpreter) => {
        const c = findAragonOSCommandNode(interpreter.ast, "install")!;
        return new CommandError(
          c,
          `<identifier> must be a valid repo identifier, got Invalid-Repo`,
        );
      },
    },
    {
      name: "should fail when passing a repo that can not be resolved",
      script: `install non-existent-repo ${initializeUnresolvedParams.join(" ")} => [$app]\n)`,
      error: (interpreter) => {
        const c = findAragonOSCommandNode(interpreter.ast, "install")!;
        return new CommandError(
          c,
          `ENS repo name non-existent-repo.aragonpm.eth couldn't be resolved`,
        );
      },
    },
    {
      name: "should fail when passing an invalid --version option",
      script: `install ${appIdentifier} ${initializeUnresolvedParams.join(
        " ",
      )} --version 1e18 => [$app]\n)`,
      error: (interpreter) => {
        const c = findAragonOSCommandNode(interpreter.ast, "install")!;
        return new CommandError(
          c,
          `invalid --version option. Expected a semantic version, but got 1000000000000000000`,
        );
      },
    },
    {
      name: "should fail when passing invalid initialize params",
      script: `install ${appIdentifier} 0x6e00addd18f25f07032818ef4df05b0a6f849af647791821e36448719719ba6a 1e18 false => [$app]\n)`,
      error: (interpreter) => {
        const paramsErrors = [
          "-param _token of type address: must be an address, got 0x6e00addd18f25f07032818ef4df05b0a6f849af647791821e36448719719ba6a. Got 0x6e00addd18f25f07032818ef4df05b0a6f849af647791821e36448719719ba6a",
          '-param _transferable of type bool: Invalid boolean value: "1000000000000000000". Got 1000000000000000000',
          "-param _maxAccountTokens of type uint256: Invalid integer value. Got false",
        ];
        const c = findAragonOSCommandNode(interpreter.ast, "install")!;
        return new CommandError(
          c,
          `error when encoding initialize call:\n${paramsErrors.join("\n")}`,
        );
      },
    },
  ],
});

describeCommand("install", {
  describeName: "AragonOS > commands > install > special cases",
  module: "aragonos",
  errorCases: [
    {
      name: 'should fail when executing it outside a "connect" command',
      script: `load aragonos\naragonos:install ${appIdentifier} 0x0000000000000000000000000000000000000001 false 1000e18 => [$app]`,
      error: (interpreter) => {
        const c = interpreter.ast.body[1];
        return new CommandError(c, 'must be used within a "connect" command');
      },
    },
  ],
});

function withInitializers(signatures: string[]) {
  const interpreter = createInterpreter(
    `${preamble}
      install ${appIdentifier} 42 => [$app]
    )`,
    getPublicClient(),
  );
  interpreter.bindingsManager.setBinding(
    abiBindingKey(100, codeAddress),
    parseAbi(signatures),
    BindingsSpace.ABI,
  );
  return interpreter;
}

it("selects the only initializer with the supplied argument count", async () => {
  const script = withInitializers([
    "function initialize()",
    "function initialize(uint256)",
  ]);
  expect(await script.interpret()).to.eql([
    createTestAction("newAppInstance", DAO.kernel, [
      appId,
      codeAddress,
      encodeActCall("initialize(uint256)", [42n]),
      false,
    ]),
  ]);
});

it("refuses ambiguous initializers even when the first can encode the arguments", async () => {
  const script = withInitializers([
    "function initialize(uint8)",
    "function initialize(uint256)",
  ]);
  let reason: unknown;
  try {
    await script.interpret();
  } catch (error) {
    reason = error;
  }
  expect(reason).to.be.instanceOf(CommandError);
  expect((reason as Error).message).to.include("overloaded");
  expect(script.getBinding("$app", BindingsSpace.USER)).to.equal(undefined);
});
