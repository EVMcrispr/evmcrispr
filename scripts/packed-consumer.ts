// Compiled in isolation from the workspace. A missing declaration import
// can turn these types into any, which also makes the negative cases pass.
import { type Action, type EvmlScript, evml } from "@evmcrispr/core";
import { encodeAction, Num } from "@evmcrispr/sdk";

const target = "0x1111111111111111111111111111111111111111";
const n: bigint = Num("1").toBigInt();
const s: EvmlScript = evml`print ${n}`;
const a: Action = encodeAction(target, "f(uint256)", [n]);
void a;

// @ts-expect-error a script has no such method
s.invalid();
// @ts-expect-error the function signature must be text
encodeAction(target, 5, [n]);
// @ts-expect-error an action is an object
const b: Action = 3;
void b;
