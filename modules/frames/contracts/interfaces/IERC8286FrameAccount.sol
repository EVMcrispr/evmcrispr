// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {
    IERC7579AccountConfig, IERC7579ModuleConfig
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";

interface IERC8286FrameAccount is IERC7579AccountConfig, IERC7579ModuleConfig {
    function verify(bytes calldata data) external returns (uint8 approvalMode);
    function supportsApprovalMode(uint8 approvalMode) external view returns (bool);
    function executionRoute() external view returns (uint8);
}

/// Reference account extension. The key stays in the account's storage, including during validation.
interface IFrameValidatorConfig {
    function validatorConfig(address validator) external view returns (bytes memory);
}
