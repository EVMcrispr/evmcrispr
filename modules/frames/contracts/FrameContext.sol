// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// EIP-8141 c1f411a6865502735085d31db56703b33103ff21. solc 0.8.28 has no mnemonics
// for these instructions. Each constructor deploys one fixed program at CREATE nonce 1.
// With empty calldata, both return a Context. FRAMEPARAM takes the index on top,
// so push the parameter first and then TXPARAM(0x0a), the active frame index.
bytes constant CONTEXT_OPS =
    hex"36602d57"           // if calldatasize != 0 jump to specialized operations at 0x2d
    hex"6002b05f52"         // mstore(0, TXPARAM(sender))
    hex"6009b0602052"       // mstore(32, TXPARAM(frameCount))
    hex"6002600ab0b3604052" // mstore(64, FRAMEPARAM(mode, index))
    hex"5f600ab0b3606052"   // mstore(96, FRAMEPARAM(resolvedTarget, index))
    hex"6006600ab0b3608052" // mstore(128, FRAMEPARAM(allowedScope, index))
    hex"60a05ff3";          // return(0, 160)

bytes constant ACCOUNT_OPS =
    hex"5b36600114604f57"   // one byte: jump to approval guard at 0x4f. Otherwise read frame at calldata[0:32]
    hex"5f5f35b35f52"       // mstore(0, FRAMEPARAM(resolvedTarget, index))
    hex"60025f35b3602052"   // mstore(32, FRAMEPARAM(mode, index))
    hex"60075f35b3604052"   // mstore(64, FRAMEPARAM(atomicBatch, index))
    hex"60605ff3"           // return(0, 96)
    // A direct VERIFY targeting this helper must never approve spending its own balance.
    // In the account's DELEGATECALL, ADDRESS has the larger account runtime.
    hex"5b303b381415605b57" // jump to 0x5b if extcodesize(address()) != codesize()
    hex"5f5ffd"             // otherwise revert(0, 0)
    hex"5b5f3560f81c805f52" // scope = calldataload(0) >> 248, mstore(0, scope), leave scope on stack
    hex"60205faa";          // push length 32, offset 0, APPROVE returns one word

bytes constant VALIDATOR_OPS =
    hex"5b365f5f37"         // copy the entire claim to memory at offset 0
    hex"365f6181a1b4"       // push length, offset 0, verifier 0x81a1, HASCLAIM
    hex"5f5260205ff3";      // return the resulting word

contract FrameOpcodes {
    constructor(bytes memory program) {
        assembly ("memory-safe") {
            return(add(program, 32), mload(program))
        }
    }
}

abstract contract FrameContext {
    struct Context {
        address sender;
        uint256 count;
        uint8 mode;
        address target;
        uint8 scope;
    }

    error OpcodeFailure();

    address internal immutable _opcodes;

    constructor(bytes memory operations) {
        _opcodes = address(new FrameOpcodes(bytes.concat(CONTEXT_OPS, operations)));
    }

    function _read(bytes memory input) internal view returns (bytes memory) {
        (bool ok, bytes memory result) = _opcodes.staticcall(input);
        if (!ok || result.length == 0) revert OpcodeFailure();
        return result;
    }

    function _context() internal view returns (Context memory) {
        return abi.decode(_read(""), (Context));
    }
}
