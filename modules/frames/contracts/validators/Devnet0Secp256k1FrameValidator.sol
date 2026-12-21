// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFrameValidator, MODULE_TYPE_FRAME_VALIDATOR} from "../interfaces/IFrameValidator.sol";
import {IFrameValidatorConfig} from "../interfaces/IERC8286FrameAccount.sol";
import {FrameContext} from "../FrameContext.sol";

// ethereum/EIPs 2a8d5a46. HASCLAIM consumes three stack words. A zero
// message on the stack is literal, so read the digest via TXPARAM.
bytes constant DEVNET0_SECP256K1_OPS =
    hex"5b6008b0"       // TXPARAM(signature hash)
    hex"5f356181a1b4"   // HASCLAIM(verifier, calldataload(0), digest)
    hex"5f5260205ff3";  // return the resulting word

contract Devnet0Secp256k1FrameValidator is IFrameValidator, FrameContext(DEVNET0_SECP256K1_OPS) {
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
        bytes memory claimKey = abi.encode(signer);
        return abi.decode(_read(claimKey), (bool)) ? context.scope : 0;
    }
}
