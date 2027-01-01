import type { NativeInfo } from "../../../accounts/src/native-types";

// Replay order is fixed by the signed inputs in test/fixtures/native-sessions.
// Kernel has its own sequence split across the two hosts.
export const profiles = ["nexus", "plain", "safe7579", "protected"] as const;
export type Authority = "owners" | "K1";

export function authorities(profile: string): Authority[] {
  return profile === "safe7579" || profile === "protected"
    ? ["owners", "K1"]
    : ["owners"];
}

export function payment(
  info: NativeInfo,
  authority: Authority,
  rollback: boolean,
) {
  const route =
    authority === "K1"
      ? `--validator ${info.validator}`
      : info.threshold === 2
        ? `--signers [${info.owners.slice(0, 2).join(" ")}]`
        : "";
  // The protected wallet rejects the destination at the same amount.
  // All other wallets exercise a receiver that reverts on 13 wei.
  const denial = rollback && info.profile === "protected";
  return `load accounts
set $nonce @nonce(${info.account})
set $balance @balance(ETH ${info.account})
accounts:tx ${info.account} --via frames ${route} --max-fee 10000000000000000 (
  send 0x000000000000000000000000000000000000beef --value 7
  send 0x000000000000000000000000000000000000${denial ? "9992" : "dead"} --value ${rollback && !denial ? 13 : 12}
)`;
}
