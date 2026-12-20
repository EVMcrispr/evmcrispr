// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFrameValidator, MODULE_TYPE_FRAME_VALIDATOR} from "../interfaces/IFrameValidator.sol";
import {IFrameValidatorConfig} from "../interfaces/IERC8286FrameAccount.sol";
import {FrameContext, VALIDATOR_OPS} from "../FrameContext.sol";

/// Only protocol-verified secp256k1 claims over the canonical transaction digest.
contract Secp256k1FrameValidator is IFrameValidator, FrameContext(VALIDATOR_OPS) {
    error InvalidSigner();

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_FRAME_VALIDATOR;
    }

    function onInstall(bytes calldata data) external pure {
        if (data.length != 32 || abi.decode(data, (address)) == address(0)) revert InvalidSigner();
    }

    function onUninstall(bytes calldata) external pure {}

    function validateFrame(bytes calldata data) external view returns (uint8) {
        if (data.length != 0) return 0;
        Context memory context = _context();
        if (context.mode != 1 || context.target != msg.sender || context.sender != msg.sender) return 0;
        bytes memory config = IFrameValidatorConfig(msg.sender).validatorConfig(address(this));
        if (config.length != 32) return 0;
        address signer = abi.decode(config, (address));
        if (signer == address(0)) return 0;
        // The zero message resolves to the current transaction's signature hash inside HASCLAIM.
        bytes memory claim = abi.encodePacked(hex"2020", bytes32(uint256(uint160(signer))), bytes32(0));
        return abi.decode(_read(claim), (bool)) ? context.scope : 0;
    }
}
