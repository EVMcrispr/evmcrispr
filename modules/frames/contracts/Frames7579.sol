// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IKernel {
    function rootValidator() external view returns (bytes21);
    function validationConfig(bytes21 root) external view returns (uint32 nonce, address hook);
    function selectorConfig(bytes4 selector) external view returns (address hook, address target, bytes1 callType);
    function execute(bytes32 mode, bytes calldata data) external payable;
}

interface IECDSARoot {
    function ecdsaValidatorStorage(address wallet) external view returns (address);
}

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

/// Local Kernel 0.3.1 and Nexus 1.2.0 fixtures. The deployer must qualify
/// the implementations and validators, including Nexus's default K1 binding.
/// Wallets own all installation and owner state. This module writes no storage.
contract Frames7579 {
    struct Payment {
        address target;
        uint256 value;
    }

    struct Execution {
        address target;
        uint256 value;
        bytes callData;
    }

    // Runtime hashes of the proxies deployed by the two fixture factories.
    bytes32 private constant KERNEL_PROXY = 0xaaa52c8cc8a0e3fd27ce756cc6b4e70c51423e9b597b11f32d3e49f8b1fc890d;
    bytes32 private constant NEXUS_PROXY = 0x37f47513090b87acd09e20f11f5536ac41e0a4403b6d782f4073e3cebfb263ab;

    address private immutable module = address(this);
    address private immutable kernelImplementation;
    address private immutable kernelValidator;
    address private immutable nexusImplementation;
    IK1 private immutable nexusValidator;

    error Denied();
    error MissingOpcodes();

    constructor(address kernelImpl, address ecdsa, address nexusImpl, address k1) {
        require(block.chainid == 31337 && kernelImpl.code.length != 0 && ecdsa.code.length != 0
            && nexusImpl.code.length != 0 && k1.code.length != 0, Denied());
        kernelImplementation = kernelImpl;
        kernelValidator = ecdsa;
        nexusImplementation = nexusImpl;
        nexusValidator = IK1(k1);
    }

    // Both approval paths run by delegatecall. Check the proxy's actual
    // ERC-1967 slot independently of any external discovery response.
    function checkProxy(bytes32 proxyHash, address expectedImplementation) private view {
        require(block.chainid == 31337 && address(this).codehash == proxyHash, Denied());
        address implementation;
        assembly ("memory-safe") {
            implementation := sload(0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)
        }
        require(implementation == expectedImplementation, Denied());
    }

    function checkContext(bytes32 proxyHash, address expectedImplementation) private view {
        checkProxy(proxyHash, expectedImplementation);
        require(txParam(2) == uint160(address(this)) && txParam(10) == 1 && txParam(7) == 0, Denied());
        require(txParam(4) <= 0.01 ether && frameParam(0, 2) == 3, Denied());
        checkFrame(1, 1, 3);
    }

    function supportsApprovalMode(uint8 mode) external view returns (bool) {
        installedRoute(36);
        return mode == 3;
    }

    function executionRoute() external view returns (uint8) {
        return installedRoute(4);
    }

    // Discovery describes an installation, never a particular owner's authority.
    function installedRoute(uint256 length) private view returns (uint8) {
        if (address(this) == module) {
            require(msg.data.length == length + 20 && msg.sender.codehash == NEXUS_PROXY
                && nexusInstalled(msg.sender), Denied());
            return 0;
        }
        checkProxy(KERNEL_PROXY, kernelImplementation);
        require(msg.data.length == length && kernelInstalled(address(this)), Denied());
        return 1;
    }

    function verify(bytes calldata data) external view returns (uint8) {
        if (address(this) == module) return verifyNexus(data);
        require(msg.sender == address(0xaa), Denied());
        checkContext(KERNEL_PROXY, kernelImplementation);
        require(data.length <= 64 + 8 * 64, Denied());
        Payment[] memory payments = abi.decode(data, (Payment[]));
        require(payments.length > 0 && payments.length <= 8, Denied());
        bytes memory expected = abi.encodeCall(this.verify, (abi.encode(payments)));
        require(keccak256(msg.data) == keccak256(expected), Denied());
        require(txParam(9) == 3 && frameParam(1, 4) == expected.length, Denied());
        checkFrame(2, 2, 0);
        checkKernelOwner();
        checkBatch(payments);
        approveBoth();
    }

    function approveBoth() private pure {
        assembly ("memory-safe") { mstore(0, 3) }
        approve(0, 32, 3);
        revert MissingOpcodes();
    }

    function checkFrame(uint256 i, uint256 mode, uint256 flags) private view {
        require(frameParam(i, 0) == uint160(address(this)) && frameParam(i, 2) == mode
            && frameParam(i, 3) == flags && frameParam(i, 8) == 0, Denied());
    }

    function checkKernelOwner() private view {
        IKernel kernel = IKernel(address(this));
        require(kernelInstalled(address(this)), Denied());
        bytes21 root = kernel.rootValidator();
        require(root == bytes21(abi.encodePacked(hex"01", kernelValidator)), Denied());
        (, address rootHook) = kernel.validationConfig(root);
        require(rootHook == address(1), Denied());
        address owner = IECDSARoot(kernelValidator).ecdsaValidatorStorage(address(this));
        require(owner != address(0), Denied());
        checkClaim(owner);
    }

    function checkBatch(Payment[] memory payments) private view {
        Execution[] memory calls = new Execution[](payments.length);
        for (uint256 i; i < payments.length; ++i) {
            Payment memory p = payments[i];
            require(p.target != address(0) && p.target != address(this) && p.value != 0, Denied());
            calls[i] = Execution(p.target, p.value, "");
        }
        bytes memory expected = abi.encodeCall(IKernel.execute, (bytes32(bytes1(0x01)), abi.encode(calls)));
        require(frameParam(2, 4) == expected.length, Denied());
        bytes memory actual = new bytes(expected.length);
        uint256 dest;
        assembly ("memory-safe") { dest := add(actual, 32) }
        frameCopy(dest, 0, actual.length, 2);
        require(keccak256(actual) == keccak256(expected), Denied());
    }

    function isModuleType(uint256 kind) external pure returns (bool) {
        return kind == 2 || kind == 3;
    }

    // Kernel installs its delegatecall selector without a module callback.
    function onInstall(bytes calldata data) external view {
        require(address(this) == module && data.length == 0 && msg.sender.codehash == NEXUS_PROXY, Denied());
        require(INexus(msg.sender).getImplementation() == nexusImplementation, Denied());
    }

    // There is no state to clear. Removal must work even after a wallet upgrade.
    function onUninstall(bytes calldata) external pure {}

    /// Reports installed roles only. Kernel exposes no implementation getter.
    function isInitialized(address account) external view returns (bool) {
        if (account.codehash == KERNEL_PROXY) return kernelInstalled(account);
        return account.codehash == NEXUS_PROXY && nexusInstalled(account);
    }

    // An upgraded proxy may revert or return data with a different ABI.
    function matches(address account, bytes memory query, bytes memory expected) private view returns (bool) {
        (bool success, bytes memory result) = account.staticcall(query);
        return success && keccak256(result) == keccak256(expected);
    }

    function kernelInstalled(address account) private view returns (bool) {
        bytes memory expected = abi.encode(address(1), module, bytes1(0xff));
        return kernelSelector(account, this.verify.selector, expected)
            && kernelSelector(account, this.supportsApprovalMode.selector, expected)
            && kernelSelector(account, this.executionRoute.selector, expected);
    }

    function kernelSelector(address account, bytes4 selector, bytes memory expected) private view returns (bool) {
        return matches(account, abi.encodeCall(IKernel.selectorConfig, (selector)), expected);
    }

    function nexusInstalled(address account) private view returns (bool) {
        return matches(account, abi.encodeCall(INexus.getImplementation, ()), abi.encode(nexusImplementation))
            && nexusSelector(account, this.verify.selector)
            && nexusSelector(account, this.supportsApprovalMode.selector)
            && nexusSelector(account, this.executionRoute.selector)
            && matches(account, abi.encodeCall(INexus.isModuleInstalled, (2, module, "")), abi.encode(true));
    }

    function nexusSelector(address account, bytes4 selector) private view returns (bool) {
        return matches(account, abi.encodeCall(INexus.getFallbackHandlerBySelector, (selector)),
            abi.encode(bytes1(0xfe), module));
    }

    // Nexus appends the original caller to fallback calldata (ERC-2771).
    // Only the fixed, argument-free callback can be delegated.
    function verifyNexus(bytes calldata data) private view returns (uint8) {
        require(msg.sender.codehash == NEXUS_PROXY && data.length == 0 && msg.data.length == 88, Denied());
        require(keccak256(msg.data) == keccak256(abi.encodePacked(
            abi.encodeCall(this.verify, (bytes(""))), address(0xaa))), Denied());
        require(nexusInstalled(msg.sender), Denied());
        bytes[] memory result = INexus(msg.sender).executeFromExecutor(
            bytes32(bytes1(0xff)), abi.encodePacked(module, this.approveNexus.selector)
        );
        require(result.length == 1 && result[0].length == 32, Denied());
        uint8 mode = abi.decode(result[0], (uint8));
        require(mode == 3, Denied());
        return mode;
    }

    // Reached in the wallet's context through Nexus's installed-executor check.
    function approveNexus() external view {
        require(msg.sender == module && msg.data.length == 4, Denied());
        checkContext(NEXUS_PROXY, nexusImplementation);
        require(frameParam(1, 4) == 68, Denied());
        checkNexusOwner();
        uint256 count = txParam(9);
        require(count >= 3 && count <= 10, Denied());
        for (uint256 i = 2; i < count; ++i) {
            uint256 target = frameParam(i, 0);
            require(target != 0 && target != uint160(address(this)) && frameParam(i, 8) > 0, Denied());
            require(frameParam(i, 2) == 2 && frameParam(i, 4) == 0, Denied());
            require(frameParam(i, 3) == (i + 1 == count ? 0 : 4), Denied());
        }
        approveBoth();
    }

    function checkNexusOwner() private view {
        INexus nexus = INexus(address(this));
        // Direct SENDER payments skip execute(). Refuse any hook or registry.
        require(nexus.getActiveHook() == address(0) && nexus.getRegistry() == address(0), Denied());
        // In the pinned ModuleManager these queries compare each hook to the supplied address.
        require(nexus.isModuleInstalled(8, address(0), "") && nexus.isModuleInstalled(9, address(0), ""), Denied());
        require(nexusValidator.isInitialized(address(this)), Denied());
        address owner = nexusValidator.getOwner(address(this));
        require(owner != address(0) && owner != address(this), Denied());
        checkClaim(owner);
    }

    function checkClaim(address owner) private view {
        bytes memory claim = abi.encodePacked(hex"2020", bytes12(0), owner, bytes32(0));
        uint256 ptr;
        assembly ("memory-safe") { ptr := add(claim, 32) }
        require(hasClaim(0x81a1, ptr, claim.length) == 1, Denied());
    }

    // Replaced in unoptimized Yul. Plain Solidity compilation fails closed.
    function txParam(uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameParam(uint256 i, uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameCopy(uint256 dest, uint256 src, uint256 len, uint256 i) private pure { revert MissingOpcodes(); }
    function hasClaim(uint256 verifier, uint256 ptr, uint256 len) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function approve(uint256 ptr, uint256 len, uint256 scope) private pure { revert MissingOpcodes(); }
}
