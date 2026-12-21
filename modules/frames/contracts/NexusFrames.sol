// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface INexus {
    function getImplementation() external view returns (address);
    function getRegistry() external view returns (address);
    function getActiveHook() external view returns (address);
    function getFallbackHandlerBySelector(bytes4 selector) external view returns (bytes1, address);
    function isModuleInstalled(uint256 kind, address module, bytes calldata context) external view returns (bool);
    // The fallback requests a static call even though Nexus also supports stateful executions.
    function executeFromExecutor(bytes32 mode, bytes calldata data) external view returns (bytes[] memory);
}

interface IK1 {
    function isInitialized(address account) external view returns (bool);
    function getOwner(address account) external view returns (address);
}

/// Local Nexus 1.2.0 fixture only. Pin the default K1 validator and implementation
/// against the wallet deployment before installing this trusted executor.
contract NexusFrames {
    address private immutable wallet;
    address private immutable implementation;
    address private immutable module = address(this);
    IK1 private immutable validator;

    error Denied();
    error MissingOpcodes();

    constructor(address account, address k1) {
        require(block.chainid == 31337 && k1 != address(0), Denied());
        wallet = account;
        implementation = INexus(account).getImplementation();
        validator = IK1(k1);
    }

    function isModuleType(uint256 kind) external pure returns (bool) {
        return kind == 2 || kind == 3;
    }

    function onInstall(bytes calldata data) external view {
        require(msg.sender == wallet && data.length == 0, Denied());
    }

    function onUninstall(bytes calldata) external view {
        require(msg.sender == wallet, Denied());
    }

    function isInitialized(address account) public view returns (bool) {
        if (account != wallet) return false;
        (bytes1 callType, address handler) = INexus(wallet).getFallbackHandlerBySelector(this.verifyNexus.selector);
        return callType == 0xfe && handler == module && INexus(wallet).isModuleInstalled(2, module, "");
    }

    // Nexus appends the original caller to fallback calldata (ERC-2771).
    // Only this module's fixed, argument-free verification code can be delegated.
    function verifyNexus() external view {
        require(address(this) == module && msg.sender == wallet && msg.data.length == 24, Denied());
        require(address(bytes20(msg.data[4:])) == address(0xaa), Denied());
        INexus(wallet).executeFromExecutor(
            bytes32(bytes1(0xff)), abi.encodePacked(module, this.approveNexus.selector)
        );
    }

    // Reached in wallet context through Nexus's installed-executor check.
    function approveNexus() external view {
        require(block.chainid == 31337 && address(this) == wallet && msg.sender == module, Denied());
        require(txParam(2) == uint160(wallet) && txParam(10) == 1 && txParam(7) == 0, Denied());
        require(txParam(4) <= 0.01 ether && frameParam(0, 2) == 3, Denied());
        require(frameParam(1, 0) == uint160(wallet) && frameParam(1, 2) == 1
            && frameParam(1, 3) == 3 && frameParam(1, 4) == 4 && frameParam(1, 8) == 0, Denied());
        checkOwner();
        uint256 count = txParam(9);
        require(count >= 3 && count <= 10, Denied());
        for (uint256 i = 2; i < count; ++i) {
            uint256 target = frameParam(i, 0);
            require(target != 0 && target != uint160(wallet) && frameParam(i, 8) > 0, Denied());
            require(frameParam(i, 2) == 2 && frameParam(i, 4) == 0, Denied());
            require(frameParam(i, 3) == (i + 1 == count ? 0 : 4), Denied());
        }
        approve(0, 0, 3);
        revert MissingOpcodes();
    }

    function checkOwner() private view {
        INexus nexus = INexus(wallet);
        require(nexus.getImplementation() == implementation && isInitialized(wallet), Denied());
        // Direct SENDER payments skip execute(). Refuse any hook or registry.
        require(nexus.getActiveHook() == address(0) && nexus.getRegistry() == address(0), Denied());
        // In the pinned ModuleManager these queries compare each hook to the supplied address.
        require(nexus.isModuleInstalled(8, address(0), "") && nexus.isModuleInstalled(9, address(0), ""), Denied());
        require(validator.isInitialized(wallet), Denied());
        address owner = validator.getOwner(wallet);
        require(owner != address(0) && owner != wallet, Denied());
        bytes memory claim = abi.encodePacked(hex"2020", bytes12(0), owner, bytes32(0));
        uint256 ptr;
        assembly ("memory-safe") { ptr := add(claim, 32) }
        require(hasClaim(0x81a1, ptr, claim.length) == 1, Denied());
    }

    // Replaced in unoptimized Yul. Plain Solidity compilation fails closed.
    function txParam(uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameParam(uint256 i, uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function hasClaim(uint256 verifier, uint256 ptr, uint256 len) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function approve(uint256 ptr, uint256 len, uint256 scope) private pure { revert MissingOpcodes(); }
}
