import { ErrorInvalid } from "@evmcrispr/sdk";
import { keccak256, toHex } from "viem";

export const isRoleHash = (value: string): boolean =>
  /^0x[0-9a-fA-F]{64}$/.test(value);

export const normalizeRole = (role: string): string => {
  if (role.startsWith("0x")) {
    if (!isRoleHash(role)) {
      throw new ErrorInvalid("Invalid role provided", {
        name: "ErrorInvalidRole",
      });
    }
    return role.toLowerCase();
  }

  return keccak256(toHex(role));
};
