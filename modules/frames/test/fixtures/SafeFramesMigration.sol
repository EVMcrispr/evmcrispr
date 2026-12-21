// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeFramesProfile, ISafeProfile} from "../../contracts/SafeFramesProfile.sol";

/// Test fixture for native Safe transactions. Only effective under delegatecall
/// from the specified disposable wallet. No caller-supplied migration target.
contract SafeFramesMigration is SafeFramesProfile {
    // Pins for the two deterministic deployments in safe-fork.ts. The runtime
    // includes the verifier's own address, singleton, adapter and K1 immutables.
    bytes32 private constant PLAIN = 0xb302488522d33d1fa585e2af3b7a91a969ad1669a47d7acfa3c12e18d66ac6e7;
    bytes32 private constant ADAPTED = 0x1646c8d71ec83bc7e22144a6392b9be6174eae8cbe1c4b09291cadf2095582c4;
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
