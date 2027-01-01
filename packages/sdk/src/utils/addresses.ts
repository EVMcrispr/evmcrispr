import type { Address as ViemAddress } from "viem";
import { type Address, addressKey, isAddressValue } from "./value";

type Key = Address | ViemAddress;

/** Keep keys primitive so iteration works with existing viem consumers. */
export class AddressSet extends Set<ViemAddress> {
  constructor(values?: Iterable<Key> | null) {
    super();
    if (values) for (const value of values) this.add(value);
  }

  has(value: Address | string): boolean {
    return super.has(addressKey(value));
  }

  add(value: Key): this {
    return super.add(addressKey(value));
  }

  delete(value: Address | string): boolean {
    return super.delete(addressKey(value));
  }
}

export class AddressMap<T> extends Map<ViemAddress, T> {
  constructor(entries?: Iterable<readonly [Key, T]> | null) {
    super();
    if (entries) for (const [key, value] of entries) this.set(key, value);
  }

  get(key: Address | string): T | undefined {
    return super.get(addressKey(key));
  }
  has(key: Address | string): boolean {
    return super.has(addressKey(key));
  }
  set(key: Key, value: T): this {
    return super.set(addressKey(key), value);
  }
  delete(key: Address | string): boolean {
    return super.delete(addressKey(key));
  }
}

/** Whether two native or typed addresses have the same 20 bytes. */
export function sameAddress(a?: unknown, b?: unknown): boolean {
  return (
    isAddressValue(a) && isAddressValue(b) && addressKey(a) === addressKey(b)
  );
}
