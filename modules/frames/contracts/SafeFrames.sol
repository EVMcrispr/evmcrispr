// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeFramesProfile, ISafeProfile, ISafeFrames} from "./SafeFramesProfile.sol";

interface ISafeK1 {
    function isInitialized(address account) external view returns (bool);
    function getOwner(address account) external view returns (address);
}

/// One deployment per local profile, shared by compatible Safe proxies.
contract SafeFrames is SafeFramesProfile, ISafeFrames {
    address private immutable original;
    address private immutable adapter;
    address private immutable validator;
    uint8 private immutable route;
    address private immutable self = address(this);

    error MissingOpcodes();

    constructor(address singleton, address handler, address k1, uint8 dispatch) {
        require(block.chainid == 31337 && singleton.codehash == SINGLETON_HASH, Denied());
        if (handler == address(0)) {
            require(k1 == address(0) && dispatch == 0, Denied());
        } else {
            require(dispatch <= 1, Denied());
            require(handler.codehash == 0x2d8eab0dd28a7be859edd6f78d0f055a1d1fcaa43fad41ca47b4be588bbf3114, Denied());
            require(k1.codehash == 0x92e1a56640488abb13c1f7476453bed4dfb2e898a73c6e53d8640900b8e6fcfe, Denied());
        }
        route = dispatch;
        original = singleton;
        adapter = handler;
        validator = k1;
    }

    // Preserve all other Safe selectors, ETH receive, return bytes and reverts.
    fallback() external payable {
        require(address(this) != self, Denied());
        address singleton = original;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), singleton, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }

    function supportsApprovalMode(uint8 mode) external view returns (bool) {
        require(msg.data.length == 36 && slot(0) == self, Denied());
        return mode == 3;
    }

    function executionRoute() external view returns (uint8) {
        require(msg.data.length == 4 && slot(0) == self, Denied());
        return route;
    }

    function verify(bytes calldata data) external view returns (uint8) {
        require(msg.sender == address(0xaa), Denied());
        require(keccak256(msg.data) == keccak256(abi.encodeCall(this.verify, (data))), Denied());
        (address selected, address[] memory signers) = abi.decode(data, (address, address[]));
        require(keccak256(data) == keccak256(abi.encode(selected, signers)), Denied());
        address wallet = address(this);
        uint256 threshold = checkProfile(self, adapter, route);
        uint256 index = selected == address(0) ? threshold : 1;
        require(signers.length == index, Denied());
        require(txParam(2) == uint160(wallet) && txParam(10) == index && txParam(7) == 0, Denied());
        require(txParam(4) <= 0.01 ether && frameParam(index, 0) == uint160(wallet), Denied());
        require(frameParam(index, 2) == 1 && frameParam(index, 3) == 3 && frameParam(index, 8) == 0, Denied());
        checkAuthority(selected, signers);
        for (uint256 i; i < index; ++i) {
            require(frameParam(i, 2) == 3, Denied());
            bytes memory claim = abi.encodePacked(hex"2020", bytes12(0), signers[i], bytes32(0));
            uint256 ptr;
            assembly ("memory-safe") { ptr := add(claim, 32) }
            require(hasClaim(0x81a1, ptr, claim.length) == 1, Denied());
        }
        uint256 count = txParam(9);
        if (route == 1) {
            require(count == index + 2, Denied());
            checkBatch(index + 1);
        } else {
            checkDirect(index, count);
        }
        assembly ("memory-safe") { mstore(0, 3) }
        approve(0, 32, 3);
        revert MissingOpcodes();
    }

    function checkDirect(uint256 index, uint256 count) private view {
        address wallet = address(this);
        require(count >= index + 2 && count <= index + 9, Denied());
        for (uint256 i = index + 1; i < count; ++i) {
            uint256 target = frameParam(i, 0);
            require(target != 0 && target != uint160(wallet) && frameParam(i, 8) > 0, Denied());
            require(frameParam(i, 2) == 2 && frameParam(i, 4) == 0, Denied());
            require(frameParam(i, 3) == (i + 1 == count ? 0 : 4), Denied());
        }
    }

    // Only canonical execute(BATCH_DEFAULT, abi.encode(Execution[])).
    // Each payment adds one array offset and four words (empty callData).
    function checkBatch(uint256 i) private view {
        require(frameParam(i, 0) == uint160(address(this)) && frameParam(i, 8) == 0, Denied());
        require(frameParam(i, 2) == 2 && frameParam(i, 3) == 0, Denied());
        uint256 length = frameParam(i, 4);
        require(length >= 164 + 160 && length <= 164 + 8 * 160, Denied());
        bytes memory data = new bytes(length);
        uint256 dest;
        assembly ("memory-safe") { dest := add(data, 32) }
        frameCopy(dest, 0, length, i);

        require(bytes4(data) == bytes4(keccak256("execute(bytes32,bytes)")), Denied());
        require(word(data, 4) == 1 << 248 && word(data, 36) == 64, Denied());
        require(word(data, 68) == length - 100 && word(data, 100) == 32, Denied());
        uint256 n = word(data, 132);
        require(n <= 8 && length == 164 + n * 160, Denied());
        for (uint256 j; j < n; ++j) {
            uint256 offset = n * 32 + j * 128;
            require(word(data, 164 + j * 32) == offset, Denied());
            uint256 start = 164 + offset;
            uint256 target = word(data, start);
            require(target != 0 && target <= type(uint160).max && target != uint160(address(this)), Denied());
            require(word(data, start + 32) > 0, Denied());
            require(word(data, start + 64) == 96 && word(data, start + 96) == 0, Denied());
        }
    }

    // Offsets are computed from the checked length and count above.
    function word(bytes memory data, uint256 offset) private pure returns (uint256 result) {
        assembly ("memory-safe") { result := mload(add(add(data, 32), offset)) }
    }

    function checkAuthority(address selected, address[] memory signers) private view {
        address wallet = address(this);
        ISafeProfile safe = ISafeProfile(wallet);
        if (selected == address(0)) {
            require(safe.isOwner(signers[0]), Denied());
            if (signers.length == 2) {
                require(signers[0] != signers[1] && safe.isOwner(signers[1]), Denied());
            }
        } else {
            require(selected == validator && safe.isModuleInstalled(1, validator, ""), Denied());
            require(ISafeK1(validator).isInitialized(wallet) && ISafeK1(validator).getOwner(wallet) == signers[0], Denied());
            require(signers[0] != address(0) && signers[0] != wallet, Denied());
        }
    }

    // Replaced in unoptimized Yul. Plain Solidity compilation fails closed.
    function txParam(uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameParam(uint256 i, uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameCopy(uint256 dest, uint256 src, uint256 len, uint256 i) private pure { revert MissingOpcodes(); }
    function hasClaim(uint256 verifier, uint256 ptr, uint256 len) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function approve(uint256 ptr, uint256 len, uint256 scope) private pure { revert MissingOpcodes(); }
}
