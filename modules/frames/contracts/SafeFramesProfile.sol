// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface ISafeProfile {
    function getThreshold() external view returns (uint256);
    function isOwner(address owner) external view returns (bool);
    function getModulesPaginated(address start, uint256 size) external view returns (address[] memory, address);
    function getActiveHook() external view returns (address);
    function getPrevalidationHook(uint256 kind) external view returns (address);
    function getFallbackHandlerBySelector(bytes4 selector) external view returns (bytes1, address);
    function isModuleInstalled(uint256 kind, address module, bytes calldata context) external view returns (bool);
}

/// Shared by the local verifier and its owner-signed migration fixture.
/// Only Safe 1.5.0. All state belongs to the calling proxy.
abstract contract SafeFramesProfile {
    bytes32 internal constant PROXY_HASH = 0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f;
    bytes32 internal constant SINGLETON_HASH = 0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2;
    address private constant SENTINEL = address(1);
    error Denied();

    function slot(bytes32 key) internal view returns (address result) {
        assembly ("memory-safe") { result := sload(key) }
    }

    function checkProfile(address singleton, address adapter) internal view returns (uint256 threshold) {
        require(block.chainid == 31337 && address(this).codehash == PROXY_HASH && slot(0) == singleton, Denied());
        require(slot(keccak256("fallback_manager.handler.address")) == adapter, Denied());
        // Direct SENDER payments skip guards and hooks.
        require(slot(keccak256("guard_manager.guard.address")) == address(0), Denied());
        require(slot(keccak256("module_manager.module_guard.address")) == address(0), Denied());
        ISafeProfile safe = ISafeProfile(address(this));
        threshold = safe.getThreshold();
        require(threshold == 1 || threshold == 2, Denied());

        (address[] memory modules, address next) = safe.getModulesPaginated(SENTINEL, 1);
        require(next == SENTINEL, Denied());
        if (adapter == address(0)) {
            require(modules.length == 0, Denied());
        } else {
            require(modules.length == 1 && modules[0] == adapter, Denied());
            require(safe.getActiveHook() == address(0) && safe.getPrevalidationHook(8) == address(0)
                && safe.getPrevalidationHook(9) == address(0), Denied());
        }
    }
}
