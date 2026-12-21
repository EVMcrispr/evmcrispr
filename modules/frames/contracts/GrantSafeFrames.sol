// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISafeK1, SafeFrames} from "./SafeFrames.sol";
import {ISafeProfile} from "./SafeFramesProfile.sol";
import {FrameGrants} from "./FrameGrants.sol";

/// Disposable opt-in singleton. Inherit payment verification and forwarding unchanged.
contract GrantSafeFrames is SafeFrames {
    address private immutable extension = address(this);
    address private immutable handler;
    address private immutable k1;
    bytes32 private immutable handlerHash;
    bytes32 private immutable k1Hash;
    address private immutable manager;
    uint8 private immutable profile;

    constructor(address singleton, address adapter, address validator, uint8 dispatch, address helper)
        SafeFrames(singleton, adapter, validator, dispatch)
    {
        require(helper != address(0), Denied());
        profile = adapter == address(0) ? 2 : 3 + dispatch;
        handler = adapter;
        k1 = validator;
        handlerHash = adapter.codehash;
        k1Hash = validator.codehash;
        manager = helper;
    }

    function grantManager(uint8 expected) external view returns (address) {
        require(address(this) == extension && expected == profile && msg.data.length == 36, Denied());
        return manager;
    }

    function noConflict(ISafeProfile safe, bytes4 selector) private view {
        (, address target) = safe.getFallbackHandlerBySelector(selector);
        require(target == address(0), Denied());
    }

    // Also called during initialization while grant records are locked.
    function frameConfigVersion() external view returns (uint256) {
        require(msg.data.length == 4, Denied());
        checkInstallation();
        return 1;
    }

    function checkInstallation() private view {
        checkProfile(extension, handler, profile == 4 ? 1 : 0);
        if (handler != address(0)) {
            require(handler.codehash == handlerHash && k1.codehash == k1Hash, Denied());
            ISafeProfile safe = ISafeProfile(address(this));
            noConflict(safe, this.frameConfigVersion.selector);
            noConflict(safe, this.supportsFrameMode.selector);
            noConflict(safe, this.isFrameValidatorInstalled.selector);
            noConflict(safe, this.frameValidatorState.selector);
            require(safe.isModuleInstalled(1, k1, "") && ISafeK1(k1).isInitialized(address(this)), Denied());
            address signer = ISafeK1(k1).getOwner(address(this));
            require(signer != address(0) && signer != address(this) && signer.code.length == 0, Denied());
        }
    }

    function supportsFrameMode(bytes32 mode) external view returns (bool) {
        require(msg.data.length == 36, Denied());
        checkInstallation();
        return mode == bytes32(hex"0201") || (profile != 4 && mode == bytes32(hex"0300"));
    }

    function isFrameValidatorInstalled(address validator, bytes calldata context) external view returns (bool) {
        checkInstallation();
        require(keccak256(msg.data) == keccak256(abi.encodeCall(this.isFrameValidatorInstalled, (validator, context))), Denied());
        FrameGrants.State memory state = FrameGrants.read(validator, profile);
        return state.active && state.contextHash == keccak256(context);
    }

    function frameValidatorState(address validator) external view returns (FrameGrants.State memory) {
        require(msg.data.length == 36, Denied());
        checkInstallation();
        return FrameGrants.read(validator, profile);
    }
}
