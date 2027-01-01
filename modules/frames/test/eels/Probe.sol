// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FrameAccount8286} from "FrameAccount8286.sol";

// Deliberately adversarial. Installing under type 2 must give no type-11 authority.
contract Probe {
    function isModuleType(uint256 id) external pure returns (bool) {
        return id == 2 || id == 11;
    }

    function onInstall(bytes calldata) external pure {}
    function onUninstall(bytes calldata) external pure {}

    function validateFrame(bytes calldata data) external view returns (uint8) {
        if (data.length == 1) return uint8(data[0]);

        // Re-enter with perfectly valid secp calldata during a real VERIFY.
        (bool ok, bytes memory result) = msg.sender.staticcall(data);
        require(!ok && bytes4(result) == FrameAccount8286.Unauthorized.selector);
        return 0;
    }
}

// Exercise the account's capability checks with a stricter policy.
contract Limited is FrameAccount8286 {
    constructor(uint8 route, address validator, bytes memory config)
        FrameAccount8286(route, validator, config) {}

    function supportsApprovalMode(uint8 mode) public pure override returns (bool) {
        return mode == 3;
    }

    function supportsExecutionMode(bytes32 mode) public pure override returns (bool) {
        return mode == bytes2(0x0201) || mode == bytes2(0x0301);
    }
}
