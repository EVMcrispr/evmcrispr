// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

// The EIP-8141 frame opcodes this module's contracts use, as Solidity functions over the opcodes themselves.
// Stock solc cannot emit them: these compile with the solc of github.com/chiranjeev13/solidity, which has each
// opcode as an inline-assembly builtin under `--evm-version <base>+eip8141` (scripts/solc.ts pins the build).
// Operands are in the order of the EIP's stack tables, top of the stack first.

/// What `approve` approves. The numbers are the low bits of a frame's flags.
enum Scope {
    NONE,
    PAYMENT,
    EXECUTION,
    EXECUTION_AND_PAYMENT
}

// TXPARAM ids.
uint256 constant TXPARAM_SENDER = 0x02;
uint256 constant TXPARAM_SIG_HASH = 0x08;

/// APPROVE (0xaa). Approves the frame's scope on behalf of the executing contract and ends the frame the way
/// RETURN does, with no return data.
function approve(Scope scope) {
    assembly ("memory-safe") {
        approve(0, 0, scope)
    }
}

/// TXPARAM (0xb0). A field of the transaction.
function txparam(uint256 param) view returns (uint256 value) {
    assembly ("memory-safe") {
        value := txparam(param)
    }
}

/// SIGDATACOPY (0xb5). `length` bytes of signature entry `signatureIndex`, from `dataOffset`.
function sigdatacopy(uint256 dataOffset, uint256 length, uint256 signatureIndex) view returns (bytes memory output) {
    output = new bytes(length);
    assembly ("memory-safe") {
        sigdatacopy(add(output, 0x20), dataOffset, length, signatureIndex)
    }
}
