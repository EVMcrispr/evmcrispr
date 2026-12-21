// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeFramesProfile, ISafeProfile} from "../../contracts/SafeFramesProfile.sol";

/// Test fixture for native Safe transactions. Only effective under delegatecall
/// from the specified disposable wallet. No caller-supplied migration target.
contract SafeFramesMigration is SafeFramesProfile {
    // Pins for the two deterministic deployments in safe-fork.ts. The runtime
    // includes the verifier's own address, singleton, adapter and K1 immutables.
    bytes32 private constant PLAIN = 0x14f3cfcc7632d1fed262154711610e5dc5ac3bd0cd5f78fa1c43c9ea21a073af;
    bytes32 private constant ADAPTED = 0x911f6cbfdd2f778cae406741f473cf70398006e44085d0a6e10f4bb05cd805d6;
    address private immutable adapter;
    address private immutable wallet;
    address private immutable original;
    address private immutable replacement;

    constructor(address account, address before_, address after_, address handler) {
        require(block.chainid == 31337 && before_ != after_ && before_.codehash == SINGLETON_HASH && after_.code.length != 0);
        bytes32 profile = keccak256(abi.encode(before_, handler, after_.codehash));
        require(profile == PLAIN || profile == ADAPTED);
        adapter = handler;
        wallet = account;
        original = before_;
        replacement = after_;
    }

    function activate() external {
        checkProfile(original, adapter);
        if (adapter != address(0)) {
            (, address handler) = ISafeProfile(wallet).getFallbackHandlerBySelector(
                bytes4(keccak256("verifySafe(address,address[])"))
            );
            require(handler == address(0));
        }
        transition(original, replacement);
    }

    function restore() external {
        transition(replacement, original);
    }

    function transition(address expected, address next) private {
        require(block.chainid == 31337 && address(this) == wallet && next.code.length != 0);
        uint256 current;
        assembly ("memory-safe") { current := sload(0) }
        require(current == uint160(expected));
        assembly ("memory-safe") { sstore(0, next) }
    }
}
