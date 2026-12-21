import type { Hex } from "viem";
import { localAdapter } from "./adapter";

// Bindings exist only on the test page. No key material or signing service.
declare const frameFixture: () => Promise<string>;
declare const frameSign: (message: Hex) => Promise<Hex>;
declare const frameVerify: (
  key: Hex,
  message: Hex,
  signature: Hex,
) => Promise<boolean>;
declare const saveReceipt: (hash: Hex, receipt: string) => Promise<void>;
declare const readReceipt: (hash: Hex) => Promise<string>;
export default async function () {
  return localAdapter(
    await frameFixture(),
    {
      sign: (message) => frameSign(message),
      verify: (key, message, signature) => frameVerify(key, message, signature),
    },
    saveReceipt,
    readReceipt,
  );
}
