import "../../setup";
import { encodeAction, Num } from "@evmcrispr/sdk";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import { SOME_ADDRESS, TOKEN_DISTRO } from "../../fixtures";

const MANAGER = "0x1111111111111111111111111111111111111111";
const setDurationData = encodeAction(TOKEN_DISTRO, "setDuration(uint256)", [
  Num(1n),
]).data!;

describeCommand("schedule", {
  describeName:
    "AccessControl > commands > schedule <manager> <target> <signature> [params] [--when]",
  module: "acl",
  preamble: "load acl",
  errorCases: [
    {
      name: "does not discard a live argument when scheduling a zero-argument call",
      script: `batch !(
  acl:schedule ${MANAGER} ${TOKEN_DISTRO} "pause()" ${TOKEN_DISTRO}::!{duration()(uint256)}
)`,
      error: "pause expects 0 arguments, got 1",
    },
    {
      name: "does not turn a negative fraction into the earliest execution time",
      script: `acl:schedule ${MANAGER} ${TOKEN_DISTRO} setDuration(uint256) 1 --when @num(-1 / 2)`,
      error: "--when must not round to zero",
    },
  ],
  cases: [
    {
      name: "should encode a schedule action with when = 0 by default",
      script: `acl:schedule ${MANAGER} ${TOKEN_DISTRO} setDuration(uint256) 1`,
      expectedActions: [
        encodeAction(MANAGER, "schedule(address,bytes,uint48)", [
          TOKEN_DISTRO,
          setDurationData,
          Num(0n),
        ]),
      ],
    },
    {
      name: "should encode an explicit --when timestamp",
      script: `acl:schedule ${MANAGER} ${TOKEN_DISTRO} setDuration(uint256) 1 --when 1700000000`,
      expectedActions: [
        encodeAction(MANAGER, "schedule(address,bytes,uint48)", [
          TOKEN_DISTRO,
          setDurationData,
          Num(1700000000n),
        ]),
      ],
    },
  ],
});

describeCommand("execute-scheduled", {
  describeName:
    "AccessControl > commands > execute-scheduled <manager> <target> <signature> [params] [--value]",
  module: "acl",
  preamble: "load acl",
  cases: [
    {
      name: "should encode an execute action",
      script: `acl:execute-scheduled ${MANAGER} ${TOKEN_DISTRO} setDuration(uint256) 1`,
      expectedActions: [
        encodeAction(MANAGER, "execute(address,bytes)", [
          TOKEN_DISTRO,
          setDurationData,
        ]),
      ],
    },
    {
      name: "should forward --value",
      script: `acl:execute-scheduled ${MANAGER} ${TOKEN_DISTRO} setDuration(uint256) 1 --value 1e18`,
      expectedActions: [
        encodeAction(
          MANAGER,
          "execute(address,bytes)",
          [TOKEN_DISTRO, setDurationData],
          { value: 1000000000000000000n },
        ),
      ],
    },
  ],
});

describeCommand("cancel-scheduled", {
  describeName:
    "AccessControl > commands > cancel-scheduled <manager> <caller> <target> <signature> [params]",
  module: "acl",
  preamble: "load acl",
  cases: [
    {
      name: "should encode a cancel action",
      script: `acl:cancel-scheduled ${MANAGER} ${SOME_ADDRESS} ${TOKEN_DISTRO} setDuration(uint256) 1`,
      expectedActions: [
        encodeAction(MANAGER, "cancel(address,address,bytes)", [
          SOME_ADDRESS,
          TOKEN_DISTRO,
          setDurationData,
        ]),
      ],
    },
  ],
});
