// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC7579Module} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";

uint256 constant MODULE_TYPE_FRAME_VALIDATOR = 11;

interface IFrameValidator is IERC7579Module {
    function validateFrame(bytes calldata data) external view returns (uint8 approvalMode);
}
