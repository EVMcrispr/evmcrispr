// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeFramesProfile} from "../../contracts/SafeFramesProfile.sol";

interface IGrantProfile {
    function frameConfigVersion() external view returns (uint256);
}

/// The deployed singleton hashes bind the original Safe, profile, route and manager.
contract GrantSafeMigration is SafeFramesProfile {
    bytes32 private constant PLAIN = 0x4103b579f1c484d24d3fda6a3cd5f54355a09d3f95a9c2f04624ba7fd4676231;
    bytes32 private constant ADAPTED = 0x1b829214be3ab3450545bf4a6a1eb5ff2ac469674ede3127e6f04b577a42c22e;
    bytes32 private constant PROTECTED = 0x348ac8de2251ebdf6d5312f063e5fa6ec8eecc8710fcfa72da1beb02b556d447;
    bytes32 private immutable replacementHash;
    address private immutable wallet;
    address private immutable original;
    address private immutable replacement;

    constructor(address account, address before_, address after_) {
        bytes32 runtime = after_.codehash;
        require(block.chainid == 31337 && before_.codehash == SINGLETON_HASH);
        require(before_ == 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512);
        require(runtime == PLAIN || runtime == ADAPTED || runtime == PROTECTED);
        replacementHash = runtime;
        wallet = account;
        original = before_;
        replacement = after_;
    }

    function activate() external {
        require(replacement.codehash == replacementHash);
        transition(original, replacement);
        // Roll back the slot change on any selector, control or authority conflict.
        require(IGrantProfile(address(this)).frameConfigVersion() == 1);
    }

    function restore() external {
        require(original.codehash == SINGLETON_HASH);
        transition(replacement, original);
    }

    function transition(address expected, address next) private {
        require(block.chainid == 31337 && address(this) == wallet && address(this).codehash == PROXY_HASH);
        require(msg.data.length == 4);
        uint256 current;
        assembly ("memory-safe") { current := sload(0) }
        require(current == uint160(expected));
        assembly ("memory-safe") { sstore(0, next) }
    }
}
