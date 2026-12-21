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

/// Local Kernel 0.3.1 experiment. Installed as a trusted delegatecall selector.
/// No storage writes. Compile via scripts/compile-treasury.ts for draft opcodes.
contract KernelFrames {
    struct Payment {
        address target;
        uint256 value;
    }

    struct Execution {
        address target;
        uint256 value;
        bytes callData;
    }

    address private immutable wallet;
    address private immutable validator;
    address private immutable module = address(this);

    error Denied();
    error MissingOpcodes();

    constructor(address account, address ecdsaValidator) {
        require(block.chainid == 31337 && account != address(0) && ecdsaValidator != address(0), Denied());
        wallet = account;
        validator = ecdsaValidator;
    }

    function verifyKernel(Payment[] calldata payments) external view {
        require(block.chainid == 31337 && address(this) == wallet && msg.sender == address(0xaa), Denied());
        require(payments.length > 0 && payments.length <= 8, Denied());
        require(keccak256(msg.data) == keccak256(abi.encodeCall(this.verifyKernel, (payments))), Denied());
        require(txParam(2) == uint160(wallet) && txParam(10) == 1 && txParam(9) == 3 && txParam(7) == 0, Denied());
        require(txParam(4) <= 0.01 ether && frameParam(0, 2) == 3, Denied());
        checkFrame(1, 1, 3);
        checkFrame(2, 2, 0);
        checkOwner();
        checkBatch(payments);
        approve(0, 0, 3);
        revert MissingOpcodes();
    }

    function checkFrame(uint256 i, uint256 mode, uint256 flags) private view {
        require(frameParam(i, 0) == uint160(wallet) && frameParam(i, 2) == mode
            && frameParam(i, 3) == flags && frameParam(i, 8) == 0, Denied());
    }

    function checkOwner() private view {
        IKernel kernel = IKernel(wallet);
        (address hook, address target, bytes1 callType) = kernel.selectorConfig(this.verifyKernel.selector);
        require(hook == address(1) && target == module && callType == 0xff, Denied());
        bytes21 root = kernel.rootValidator();
        require(root == bytes21(abi.encodePacked(hex"01", validator)), Denied());
        (, address rootHook) = kernel.validationConfig(root);
        require(rootHook == address(1), Denied());
        address owner = IECDSARoot(validator).ecdsaValidatorStorage(wallet);
        require(owner != address(0), Denied());
        bytes memory claim = abi.encodePacked(hex"2020", bytes12(0), owner, bytes32(0));
        uint256 ptr;
        assembly ("memory-safe") { ptr := add(claim, 32) }
        require(hasClaim(0x81a1, ptr, claim.length) == 1, Denied());
    }

    function checkBatch(Payment[] calldata payments) private view {
        Execution[] memory calls = new Execution[](payments.length);
        for (uint256 i; i < payments.length; ++i) {
            Payment calldata p = payments[i];
            require(p.target != address(0) && p.target != wallet && p.value != 0, Denied());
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

    // Replaced in unoptimized Yul. Plain Solidity compilation fails closed.
    function txParam(uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameParam(uint256 i, uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameCopy(uint256 dest, uint256 src, uint256 len, uint256 i) private pure { revert MissingOpcodes(); }
    function hasClaim(uint256 verifier, uint256 ptr, uint256 len) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function approve(uint256 ptr, uint256 len, uint256 scope) private pure { revert MissingOpcodes(); }
}
