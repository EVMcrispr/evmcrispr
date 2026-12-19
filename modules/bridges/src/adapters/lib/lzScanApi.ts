import { fetchJson, WebRequestError } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { LZ_SCAN_API } from "../../addresses";

/** Client for the LayerZero Scan message-status API. */
export async function fetchLzMessageStatus(
  txHash: Hex,
): Promise<string | undefined> {
  try {
    const body = await fetchJson<{
      data?: { status?: { name?: string } }[];
    }>(`${LZ_SCAN_API}/messages/tx/${txHash}`, { service: "LayerZero Scan" });
    return body.data?.[0]?.status?.name;
  } catch (err) {
    // Not listed yet.
    if (err instanceof WebRequestError) return undefined;
    throw err;
  }
}
