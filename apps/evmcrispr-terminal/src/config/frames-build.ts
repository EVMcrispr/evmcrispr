import { isAbsolute } from "node:path";

// Read only the operator's process environment, never a project .env file.
export function operatorFile(enabled: boolean, file?: string) {
  if (!enabled || !file) return;
  if (
    !isAbsolute(file) ||
    /^[\\/]{2}/.test(file) ||
    /[?#]/.test(file) ||
    (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(file))
  )
    throw Error("EVMCRISPR_FRAMES_HOST requires an absolute local file");
  return file;
}
