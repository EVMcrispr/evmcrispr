import {
  decryptPayload,
  IPFSResolver,
  isCid,
  isEncryptedEnvelope,
  unsupportedMinVersion,
} from "@evmcrispr/core";

export type ReadLinkResult =
  | {
      success: true;
      cid: string;
      title: string;
      script: string;
      /** A shared script, or the current script of an exported space. */
      kind: "script" | "space";
      encrypted: boolean;
    }
  | { success: false; error: string };

/**
 * The CID and key of a share link: `https://<host>/#/<cid>[?query]#<key>`,
 * or `<cid>#<key>`, or a bare CID. A link pasted through a chat app can come
 * back with the key's `#` encoded as `%23`; it is read as a `#`.
 */
export function parseLink(
  link: string,
): { cid: string; key?: string } | undefined {
  const text = link.trim();
  const hash = text.includes("#/") ? text.slice(text.indexOf("#/") + 2) : text;
  const m = /^([^?#%/]+)(?:\?[^#]*?)?(?:(?:#|%23)([A-Za-z0-9_-]+))?$/.exec(
    hash,
  );
  if (!m || !isCid(m[1])) return undefined;
  return { cid: m[1], key: m[2] };
}

const resolver = new IPFSResolver();

/**
 * Reads the script behind a share link made by the terminal or by
 * `createLink`. The pin is fetched from IPFS and checked against its CID;
 * an encrypted one is decrypted with the key from the link's fragment.
 */
export async function readLink(args: {
  link: string;
  key?: string;
}): Promise<ReadLinkResult> {
  const parsed = parseLink(args.link);
  if (!parsed)
    return {
      success: false,
      error:
        "Not an EVMcrispr share link: expected https://<host>/#/<cid>#<key>, <cid>#<key> or a CID",
    };
  const { cid } = parsed;
  const key = args.key ?? parsed.key;

  let text: string;
  try {
    text = await resolver.evml(cid);
  } catch (err) {
    return {
      success: false,
      error: `Could not fetch ${cid} from IPFS: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  // A plain-text pin is the script itself.
  if (data === null || typeof data !== "object")
    return {
      success: true,
      cid,
      title: "",
      script: text,
      kind: "script",
      encrypted: false,
    };

  const requiredVersion = unsupportedMinVersion(data);
  if (requiredVersion)
    return {
      success: false,
      error: `This link needs EVMcrispr ${requiredVersion} or above to read`,
    };

  if (isEncryptedEnvelope(data)) {
    if (!key)
      return {
        success: false,
        error:
          "This link is encrypted and has no key: pass the full link, including everything after its last #",
      };
    try {
      const payload = await decryptPayload(data, key);
      return {
        success: true,
        cid,
        title: payload.title,
        script: payload.script,
        kind: payload.kind,
        encrypted: true,
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const bare = data as { title?: unknown; script?: unknown };
  if (typeof bare.title === "string" && typeof bare.script === "string")
    return {
      success: true,
      cid,
      title: bare.title,
      script: bare.script,
      kind: "script",
      encrypted: false,
    };
  return { success: false, error: `${cid} holds no EVMcrispr script` };
}
