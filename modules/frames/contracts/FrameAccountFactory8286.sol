// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {FrameAccount8286} from "./FrameAccount8286.sol";

contract FrameAccountFactory8286 {
    event AccountCreated(address indexed account, address indexed validator, uint8 route, uint256 salt);
    error ConfigurationChanged();

    function createAccount(uint8 route, address validator, bytes calldata initData, uint256 salt)
        external
        returns (address account)
    {
        account = getAddress(route, validator, initData, salt);
        if (account.code.length == 0) {
            account = address(new FrameAccount8286{salt: bytes32(salt)}(route, validator, initData));
            emit AccountCreated(account, validator, route, salt);
        } else {
            // CREATE2 binds the original code and constructor arguments, but modules can change.
            FrameAccount8286 existing = FrameAccount8286(payable(account));
            address[] memory current = existing.getFrameValidators();
            if (current.length != 1 || current[0] != validator || existing.executorCount() != 0
                || existing.executionRoute() != route || keccak256(existing.validatorConfig(validator)) != keccak256(initData)) {
                revert ConfigurationChanged();
            }
        }
    }

    function getAddress(uint8 route, address validator, bytes calldata initData, uint256 salt)
        public
        view
        returns (address)
    {
        bytes32 hash = keccak256(abi.encodePacked(type(FrameAccount8286).creationCode, abi.encode(route, validator, initData)));
        return Create2.computeAddress(bytes32(salt), hash);
    }
}
