// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFrameValidator, MODULE_TYPE_FRAME_VALIDATOR} from "../interfaces/IFrameValidator.sol";
import {IFrameValidatorConfig} from "../interfaces/IERC8286FrameAccount.sol";
import {FrameContext} from "../FrameContext.sol";

// Append to CONTEXT_OPS without changing the existing contracts' compiler metadata.
bytes constant LEAN_SPHINCS_OPS =
    hex"5b365f5f37"         // copy the entire claim to memory at offset 0
    hex"365f6181a3b4"       // push length, offset 0, verifier 0x81a3, HASCLAIM
    hex"5f5260205ff3";      // return the resulting word

/// Accept only a protocol-verified leanSPHINCS claim for the account's raw public key.
contract LeanSphincsFrameValidator is IFrameValidator, FrameContext(LEAN_SPHINCS_OPS) {
    error InvalidPublicKey();

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_FRAME_VALIDATOR;
    }

    function _validKey(bytes memory key) private pure returns (bool) {
        return key.length == 36 && keccak256(key) != keccak256(new bytes(36));
    }

    function onInstall(bytes calldata data) external pure {
        if (!_validKey(data)) revert InvalidPublicKey();
    }

    function onUninstall(bytes calldata) external pure {}

    function validateFrame(bytes calldata data) external view returns (uint8) {
        if (data.length != 0) return 0;
        Context memory context = _context();
        if (context.mode != 1 || context.target != msg.sender || context.sender != msg.sender) return 0;
        bytes memory key = IFrameValidatorConfig(msg.sender).validatorConfig(address(this));
        if (!_validKey(key)) return 0;
        // The zero message resolves to the current transaction's signature hash inside HASCLAIM.
        bytes memory claim = abi.encodePacked(hex"2420", key, bytes32(0));
        return abi.decode(_read(claim), (bool)) ? context.scope : 0;
    }
}
