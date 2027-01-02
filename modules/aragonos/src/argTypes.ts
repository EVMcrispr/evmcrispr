import type { CustomArgTypes } from "@evmcrispr/sdk";
import { ErrorException, isTagged, readConfigValue } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { isAddress } from "viem";
import { cloneDao, loadDao } from "./dao";
import { _aragonEns } from "./helpers/aragonEns";
import {
  appItems,
  buildAbiBindings,
  isRepoIdentifier,
  isRoleHash,
} from "./utils";
import {
  getCachedDAO,
  setCachedDAO,
  setCompletionDAO,
} from "./utils/completion";

export const types: CustomArgTypes = {
  dao: {
    validate(name, input) {
      const value =
        isTagged(input) && (input.kind === "Address" || input.kind === "Text")
          ? input.value
          : input;
      if (typeof value !== "string") {
        throw new ErrorException(
          `${name} must be a string or address, got ${value}`,
        );
      }
    },
    async resolve(rawValue, ctx) {
      const chainId = ctx.chainId;
      const config = readConfigValue(ctx.bindings, "aragonos", "ensResolver");
      const resolver =
        isTagged(config) && config.kind === "Address"
          ? config.value
          : undefined;
      const cached = getCachedDAO(ctx.cache, rawValue, chainId, resolver);
      if (cached) {
        const clonedDAO = cloneDao(cached);
        setCompletionDAO(ctx.bindings, clonedDAO);
        return buildAbiBindings(clonedDAO, chainId);
      }

      // Create DAO
      try {
        let daoAddress: Address;
        if (isAddress(rawValue)) {
          daoAddress = rawValue;
        } else {
          const daoENSName = `${rawValue}.aragonid.eth`;
          const res = await _aragonEns(daoENSName, ctx.client, resolver);
          if (!res) return [];
          daoAddress = res;
        }

        const dao = await loadDao(
          daoAddress,
          ctx.client,
          !isAddress(rawValue) ? rawValue : undefined,
        );

        // Cache the DAO
        setCachedDAO(ctx.cache, rawValue, cloneDao(dao), chainId, resolver);

        // Track DAO for completions
        setCompletionDAO(ctx.bindings, dao);

        return buildAbiBindings(dao, chainId);
      } catch {
        return [];
      }
    },
  },
  app: {
    validate(name, input) {
      const value =
        isTagged(input) && input.kind === "Address" ? input.value : input;
      if (typeof value !== "string" || !isAddress(value)) {
        throw new ErrorException(
          `${name} must be a valid address, got ${value}`,
        );
      }
    },
    completions(ctx) {
      return appItems(ctx.bindings);
    },
  },
  repo: {
    validate(name, input) {
      const value =
        isTagged(input) && input.kind === "Text" ? input.value : input;
      if (typeof value !== "string") {
        throw new ErrorException(`${name} must be a string, got ${value}`);
      }
      if (!isRepoIdentifier(value)) {
        throw new ErrorException(
          `${name} must be a valid repo identifier, got ${value}`,
        );
      }
    },
  },
  permission: {
    validate(name, input) {
      const value =
        isTagged(input) && (input.kind === "Text" || input.kind === "Bytes")
          ? input.value
          : input;
      if (typeof value !== "string") {
        throw new ErrorException(`${name} must be a string, got ${value}`);
      }
      if (value.startsWith("0x") && !isRoleHash(value)) {
        throw new ErrorException(
          `${name} must be a valid role hash (bytes32), got ${value}`,
        );
      }
    },
  },
};
