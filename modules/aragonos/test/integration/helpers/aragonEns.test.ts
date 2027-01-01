import "../../setup";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { helpers } from "../../../src/_generated";

describeHelper(
  "@aragonos:aragonEns",
  {
    module: "aragonos",
    describeName: "AragonOS > helpers > @aragonEns()",
    docCases: [
      {
        description: "Resolve an Aragon ENS name",
        code: `set $addr @aragonos:aragonEns("test.aragonid.eth")\nprint $addr`,
      },
    ],
    cases: [
      {
        name: "resolves the optional ENS suffix as part of the name",
        input: "@aragonos:aragonEns(test aragonid.eth)",
        expected: "0x380498cF5C188BAD479EFbc0Ea1eC40d49D5C58d",
      },
      {
        name: "should resolve a repo ENS name to an address",
        input:
          "@aragonos:aragonEns(hooked-token-manager-no-controller.open.aragonpm.eth)",
        expected: "0x7762A148DeA89C5099c0B14c260a2e24bB3AD264",
      },
      {
        name: "should resolve a DAO ENS name to an address",
        input: "@aragonos:aragonEns(test.aragonid.eth)",
        expected: "0x380498cF5C188BAD479EFbc0Ea1eC40d49D5C58d",
      },
    ],
    errorCases: [
      {
        name: "should fail when ENS name cannot be resolved",
        input:
          "@aragonos:aragonEns(nonexistent-name-that-should-not-resolve.aragonid.eth)",
        error: "couldn't be resolved",
      },
    ],
    sampleArgs: [
      "mydao.aragonid.eth",
      "0x98Df287B6C145399Aaa709692c8D308357bC085D",
    ],
  },
  helpers.aragonEns.argDefs,
);
