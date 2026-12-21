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

interface ISafeFrames {
    function verify(bytes calldata data) external view returns (uint8);
    function supportsApprovalMode(uint8 mode) external view returns (bool);
    function executionRoute() external view returns (uint8);
}

/// Shared by the local verifier and its owner-signed migration fixture.
/// Only Safe 1.5.0. All state belongs to the calling proxy.
abstract contract SafeFramesProfile {
    bytes32 internal constant PROXY_HASH = 0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f;
    bytes32 internal constant SINGLETON_HASH = 0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2;
    // Runtime hashes for the local SafePolicyGuard and Safe7579TestHook.
    bytes32 private constant GUARD_HASH = 0x7d74c54fec0c07abe122b052fb0e32425561505c915e0b957451d4b9775f455f;
    bytes32 private constant HOOK_HASH = 0xd200d92dadaaf64668877848121ec5a6efb5e359db450dc37ac89aaea4188801;
    address private constant SENTINEL = address(1);
    error Denied();

    function slot(bytes32 key) internal view returns (address result) {
        assembly ("memory-safe") { result := sload(key) }
    }

    function checkSelector(ISafeProfile safe, bytes4 selector) private view {
        (, address handler) = safe.getFallbackHandlerBySelector(selector);
        require(handler == address(0), Denied());
    }

    function checkProfile(address singleton, address adapter, uint8 route) internal view returns (uint256 threshold) {
        require(block.chainid == 31337 && address(this).codehash == PROXY_HASH && slot(0) == singleton, Denied());
        require(slot(keccak256("fallback_manager.handler.address")) == adapter, Denied());
        address guard = slot(keccak256("guard_manager.guard.address"));
        require(slot(keccak256("module_manager.module_guard.address")) == guard, Denied());
        bool guarded = guard != address(0);
        require(guarded == (route == 1), Denied());
        ISafeProfile safe = ISafeProfile(address(this));
        threshold = safe.getThreshold();
        require(threshold == 1 || threshold == 2, Denied());

        (address[] memory modules, address next) = safe.getModulesPaginated(SENTINEL, 1);
        require(next == SENTINEL, Denied());
        if (adapter == address(0)) {
            require(!guarded && modules.length == 0, Denied());
        } else {
            require(modules.length == 1 && modules[0] == adapter, Denied());
            checkSelector(safe, ISafeFrames.verify.selector);
            checkSelector(safe, ISafeFrames.supportsApprovalMode.selector);
            checkSelector(safe, ISafeFrames.executionRoute.selector);
            address hook = safe.getActiveHook();
            if (guarded) {
                require(guard.codehash == GUARD_HASH && hook.codehash == HOOK_HASH, Denied());
            } else {
                require(hook == address(0), Denied());
            }
            require(safe.getPrevalidationHook(8) == address(0) && safe.getPrevalidationHook(9) == address(0), Denied());
        }
    }
}
