// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Shared internal storage only. Always read and written in the wallet.
library FrameGrants {
    // keccak256(abi.encode(uint256(keccak256("evmcrispr.frames.validators.v1")) - 1)) & ~bytes32(uint256(255))
    bytes32 internal constant ROOT = 0xbb1e849e7e38d370aa98a02edf7a105f3fde04c62117845bfbe7cac027038f00;

    struct Grant {
        uint256 generation;
        bytes32 id;
        bytes32 contextHash;
        bytes32 configHash;
        bytes32 codeHash;
        uint8 profile;
    }

    /// @custom:storage-location erc7201:evmcrispr.frames.validators.v1
    struct Layout {
        uint256 schema;
        uint256 revision;
        uint256 generation;
        uint256 locked;
        mapping(address => Grant) grants;
    }

    struct State {
        uint256 revision;
        uint256 generation;
        bool active;
        bytes32 id;
        bytes32 contextHash;
        bytes32 configHash;
        bytes32 codeHash;
    }

    error Unavailable();

    function layout() internal view returns (Layout storage l) {
        assembly ("memory-safe") { l.slot := ROOT }
        require(l.locked == 0 && l.generation <= l.revision, Unavailable());
        require(l.revision == 0 ? l.schema == 0 : l.schema == 1, Unavailable());
    }

    function read(address validator, uint8 profile) internal view returns (State memory state) {
        Layout storage l = layout();
        state.revision = l.revision;
        state.generation = l.generation;
        Grant storage g = l.grants[validator];
        if (g.id == 0 || g.generation != l.generation || l.revision == 0) return state;
        state.id = g.id;
        state.contextHash = g.contextHash;
        state.configHash = g.configHash;
        state.codeHash = g.codeHash;
        state.active = profile == g.profile && validator.code.length != 0 && validator.codehash == g.codeHash;
    }
}
