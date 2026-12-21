// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeFramesProfile} from "../../contracts/SafeFramesProfile.sol";

/// Test fixture for native Safe transactions. Only effective under delegatecall
/// from the specified disposable wallet. No caller-supplied migration target.
contract SafeFramesMigration is SafeFramesProfile {
    // Pins for the three deterministic deployments in safe-fork.ts. The runtime
    // includes the verifier's own address, singleton, adapter, route and K1 immutables.
    bytes32 private constant PLAIN = 0x9a678047900fc129f196a8ed2335e818eb2faac830b3cbd1534c122543c71b48;
    bytes32 private constant ADAPTED = 0x9189784556cdce9c454e33f994422cadac81d7ac77463edf4e225e436f85e82f;
    bytes32 private constant PROTECTED = 0x01aa30d13bd968e30452427721cfb4cb0736a172f7f1679c6573c5ced5bb9490;
    uint8 private immutable route;
    bytes32 private immutable replacementHash;
    address private immutable adapter;
    address private immutable wallet;
    address private immutable original;
    address private immutable replacement;

    constructor(address account, address before_, address after_, address handler) {
        require(block.chainid == 31337 && before_ != after_ && before_.codehash == SINGLETON_HASH && after_.code.length != 0);
        bytes32 profile = keccak256(abi.encode(before_, handler, after_.codehash));
        require(profile == PLAIN || profile == ADAPTED || profile == PROTECTED);
        route = profile == PROTECTED ? 1 : 0;
        replacementHash = after_.codehash;
        adapter = handler;
        wallet = account;
        original = before_;
        replacement = after_;
    }

    function activate() external {
        checkProfile(original, adapter, route);
        require(replacement.codehash == replacementHash);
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
