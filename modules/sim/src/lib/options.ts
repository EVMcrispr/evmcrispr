import { ErrorException } from "@evmcrispr/sdk";
import type { SimMode } from "..";
import { SIMULATION_MODES } from "../argTypes";
import type { TenderlyAuth } from "./forks";

/** The backend a script or a host asks for, and what it needs to start. */
export function scopeOptions(
  using: string | undefined,
  authToken: string | undefined,
): { using?: SimMode; auth?: TenderlyAuth } {
  const mode = using as SimMode | undefined;
  if (mode !== undefined && !SIMULATION_MODES.includes(mode))
    throw new ErrorException(
      `Unknown simulation backend: "${mode}". Supported: ${SIMULATION_MODES.join(", ")}`,
    );
  const tenderly = mode === "tenderly" || mode === "tenderly-multichain";
  if (!tenderly && (mode !== undefined || !authToken)) return { using: mode };
  // set up your access-key, if you don't have one or you want to generate
  // a new one follow https://dashboard.tenderly.co/account/authorization
  if (!authToken)
    throw new ErrorException(
      `--using ${mode} requires --auth-token user/project/accessKey`,
    );
  const [user, project, accessKey] = authToken.split("/");
  if (!accessKey)
    throw new ErrorException(
      "Invalid --auth-token option. Expected format: user/project/accessKey",
    );
  return { using: mode, auth: { user, project, accessKey } };
}
