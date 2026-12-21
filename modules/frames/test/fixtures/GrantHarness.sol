// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// The context is a second, valid owner-signed Safe transaction for the next nonce.
contract GrantHarness {
    event Nested(bool success);

    function onGrantInstallV1(bytes32, bytes calldata nested, bytes calldata) external returns (bytes4) {
        (bool state,) = msg.sender.staticcall(abi.encodeWithSignature("frameValidatorState(address)", address(this)));
        (bool member,) = msg.sender.staticcall(
            abi.encodeWithSignature("isFrameValidatorInstalled(address,bytes)", address(this), nested)
        );
        require(!state && !member);
        (bool success,) = msg.sender.call(nested);
        emit Nested(success);
        return this.onGrantInstallV1.selector;
    }
}
