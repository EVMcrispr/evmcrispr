import type { BindingsManager, CompletionItem } from "@evmcrispr/sdk";
import { abiBindingKey, BindingsSpace, fieldItem } from "@evmcrispr/sdk";
import { type DaoContext, getPermissions, resolveApp } from "../dao";
import type { AppIdentifier, PermissionMap } from "../types";
import { extractRoleNames } from "./apps";
import { appDisplayName, isRepoIdentifier } from "./identifiers";

// ---------------------------------------------------------------------------
// WeakMap-backed DAO tracking for the completions / eager-execution path.
// Each BindingsManager instance (created fresh per completion request) gets
// its own DAO slot.
// ---------------------------------------------------------------------------

const completionDAOs = new WeakMap<BindingsManager, DaoContext>();
const daoCaches = new WeakMap<BindingsManager, Map<string, DaoContext>>();

/** Set the DAO for the given bindings context (last connect wins). */
export function setCompletionDAO(
  bindings: BindingsManager,
  dao: DaoContext,
): void {
  completionDAOs.set(bindings, dao);
}

/** Get the DAO for the given bindings context, if any. */
export function getCompletionDAO(
  bindings: BindingsManager,
): DaoContext | undefined {
  return completionDAOs.get(bindings);
}

/** Cache a DAO object for the given cache BindingsManager. */
export function setCachedDAO(
  cache: BindingsManager,
  key: string,
  dao: DaoContext,
  chainId: number,
  resolver?: string,
): void {
  let map = daoCaches.get(cache);
  if (!map) {
    map = new Map();
    daoCaches.set(cache, map);
  }
  map.set(JSON.stringify([chainId, resolver, key]), dao);
}

/** Retrieve a cached DAO object from the given cache BindingsManager. */
export function getCachedDAO(
  cache: BindingsManager,
  key: string,
  chainId: number,
  resolver?: string,
): DaoContext | undefined {
  return daoCaches.get(cache)?.get(JSON.stringify([chainId, resolver, key]));
}

/** App arguments take addresses. Include the installation index when
 * names repeat, and qualify the helper even without an import list. */
export function appItems(
  bindings: BindingsManager,
  accepts: (permissions: PermissionMap) => boolean = () => true,
): CompletionItem[] {
  const dao = getCompletionDAO(bindings);
  if (!dao) return [];
  return getPermissions(dao).flatMap(([label, permissions], i) => {
    if (!accepts(permissions)) return [];
    const app = dao.apps[i];
    const name = appDisplayName(app.name, app.registryName);
    const safe =
      isRepoIdentifier(name) &&
      /^[a-z]/.test(name) &&
      name !== "true" &&
      name !== "false";
    return [
      {
        ...fieldItem(label),
        insertText: safe ? `@aragonos:app(${label})` : app.address,
      },
    ];
  });
}

export const getAppRoles = (
  bindingsManager: BindingsManager,
  appAddressOrIdentifier: AppIdentifier,
  chainId: number,
): string[] => {
  const dao = getCompletionDAO(bindingsManager);

  const appCodeAddress = dao
    ? resolveApp(dao, appAddressOrIdentifier)?.codeAddress
    : undefined;
  const appAbi = appCodeAddress
    ? bindingsManager.getBindingValue(
        abiBindingKey(chainId, appCodeAddress),
        BindingsSpace.ABI,
      )
    : undefined;

  if (!appAbi || !appCodeAddress) {
    return [];
  }

  return extractRoleNames(appAbi);
};
