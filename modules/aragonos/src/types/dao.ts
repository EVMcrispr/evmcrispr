import type { Address } from "viem";

import type { AppResource } from "./app";

/** @internal */
export type AppResourceCache = Map<Address, AppResource>;
