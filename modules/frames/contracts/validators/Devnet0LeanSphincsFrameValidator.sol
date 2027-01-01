// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFrameValidator, MODULE_TYPE_FRAME_VALIDATOR} from "../interfaces/IFrameValidator.sol";
import {IFrameValidatorConfig} from "../interfaces/IERC8286FrameAccount.sol";
import {FrameContext} from "../FrameContext.sol";

// ethereum/EIPs 2a8d5a46. HASCLAIM consumes three stack words. A zero
// message on the stack is literal, so read the digest via TXPARAM.
bytes constant DEVNET0_LEANSPHINCS_OPS =
    hex"5b6008b0"       // TXPARAM(signature hash)
    hex"5f356181a3b4"   // HASCLAIM(verifier, calldataload(0), digest)
    hex"5f5260205ff3";  // return the resulting word

contract Devnet0LeanSphincsFrameValidator is IFrameValidator, FrameContext(DEVNET0_LEANSPHINCS_OPS) {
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
        bytes memory claimKey = abi.encode(keccak256(key));
        return abi.decode(_read(claimKey), (bool)) ? context.scope : 0;
    }
}
