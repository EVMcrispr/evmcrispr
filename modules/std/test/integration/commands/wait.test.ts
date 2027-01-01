import "../../setup";
import { describeCommand } from "@evmcrispr/test-utils/evml";

describeCommand("wait", {
  describeName: "Std > commands > wait <duration>",
  cases: [
    {
      name: "keeps fractional seconds until the host schedules the timer",
      script: "wait 0.125",
      expectedActions: [
        { type: "terminal", command: "wait", args: { seconds: 0.125 } },
      ],
    },
    {
      name: "should return a wait terminal action",
      script: "wait 60",
      expectedActions: [
        { type: "terminal", command: "wait", args: { seconds: 60 } },
      ],
    },
  ],
  errorCases: [
    {
      name: "rejects a negative duration",
      script: "wait -1",
      error: "nonnegative",
    },
    {
      name: "refuses a duration too large to represent in milliseconds",
      script: "wait 1e30",
      error: "milliseconds",
    },
    {
      name: "should fail with too many arguments",
      script: "wait 60 extra",
      error: "invalid number of arguments",
    },
    {
      name: "should fail with too few arguments",
      script: "wait",
      error: "invalid number of arguments",
    },
  ],
});
