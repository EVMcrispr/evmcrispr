import { ErrorException } from "../errors";
import type { CommandReport } from "../types/report";

const notRunning = (): never => {
  throw new ErrorException("this command only works in a script that runs");
};

/** The report of a call nobody runs (a hover): nothing it says is shown. */
export const silentReport: CommandReport = {
  note() {},
  warn() {},
  exact() {},
  busy() {},
  task: notRunning,
  entry: notRunning,
  passed() {},
  simulation: false,
};
