// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity =0.8.30;

/// Local Safe7579 execution hook. Keep deployment-specific values in storage
/// so the profile can attest one runtime across disposable wallets.
contract Safe7579TestHook {
    address private wallet;
    address private controller;
    uint8 public mode;
    uint256 public preCount;
    uint256 public postCount;

    event Pre(address indexed caller, uint256 value, bytes data);
    event Post(address indexed caller);
    error HookRejected(uint8 mode);

    constructor(address safe) {
        require(block.chainid == 31337);
        wallet = safe;
        controller = msg.sender;
    }

    function setMode(uint8 next) external {
        require(msg.sender == controller && next <= 3);
        mode = next;
    }

    function isModuleType(uint256 kind) external pure returns (bool) {
        return kind == 4;
    }

    function onInstall(bytes calldata) external view {
        require(msg.sender == wallet);
    }

    function preCheck(address caller, uint256 value, bytes calldata data) external returns (bytes memory) {
        require(msg.sender == wallet);
        if (mode == 1 || (mode == 3 && caller == wallet)) revert HookRejected(mode);
        ++preCount;
        emit Pre(caller, value, data);
        return abi.encode(caller);
    }

    function postCheck(bytes calldata hookData) external {
        require(msg.sender == wallet);
        if (mode == 2) revert HookRejected(mode);
        ++postCount;
        emit Post(abi.decode(hookData, (address)));
    }
}
