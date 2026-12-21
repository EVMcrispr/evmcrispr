// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Callback observations never confer authority. The installed configuration
/// is committed by the wallet and supplied independently at selection.
contract GrantValidator {
    uint8 public mode;
    event Callback(address indexed wallet, bytes32 indexed id, bool installing);

    function setMode(uint8 value) external { mode = value; }

    function onGrantInstallV1(bytes32 id, bytes calldata, bytes calldata config) external returns (bytes4) {
        require(mode != 1 && config.length == 32 && abi.decode(config, (address)) != address(0));
        emit Callback(msg.sender, id, true);
        if (mode == 2) return bytes4(0);
        if (mode == 4) {
            (bool ok,) = msg.sender.staticcall(abi.encodeWithSignature("frameValidatorState(address)", address(this)));
            require(!ok);
        }
        if (mode == 6) assembly ("memory-safe") { return(0, 3) }
        return this.onGrantInstallV1.selector;
    }

    function onGrantRevokeV1(bytes32 id, bytes calldata, bytes calldata) external returns (bytes4) {
        require(mode != 3);
        if (mode == 5) assembly ("memory-safe") { invalid() }
        emit Callback(msg.sender, id, false);
        return this.onGrantRevokeV1.selector;
    }
}
