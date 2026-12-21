// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

struct Execution {
    address target;
    uint256 value;
    bytes callData;
}

interface IWallet {
    function executeFromExecutor(bytes32 mode, bytes calldata data) external returns (bytes[] memory);
}

/// Experimental ERC-8286 contract dispatch and ERC-7579 type-2 executor.
/// One wallet, one active grant. Use scripts/compile-treasury.ts for inline opcodes.
contract TreasuryExecutor {
    struct LegacyPolicy {
        uint8 version;
        uint8 threshold;
        bytes[] keys;
        address treasury;
        uint128 maxTotalValue;
        uint128 maxFee;
    }

    struct Policy {
        uint8 version;
        uint8 threshold;
        bytes[] keys;
        address[] recipients;
        uint128 maxTotalValue;
        uint128 maxFee;
    }

    address public immutable wallet;
    uint256 private immutable chain;
    bytes32 public policyId;
    uint64 public revision;
    uint128 public remaining;
    Policy private policy;

    event PolicyChanged(bytes32 indexed id, uint64 revision);
    error Denied();
    error MissingOpcodes();

    constructor(address account) {
        require(account.code.length != 0, Denied());
        wallet = account;
        chain = block.chainid;
    }

    receive() external payable {}

    function isModuleType(uint256 id) external pure returns (bool) { return id == 2; }
    function isInitialized(address account) external view returns (bool) {
        return account == wallet && policyId != 0;
    }
    function executionRoute() external pure returns (uint8) { return 1; }
    function supportsApprovalMode(uint8 mode) external pure returns (bool) { return mode == 3; }
    function supportsExecutionMode(bytes32 mode) external pure returns (bool) { return mode == 0; }

    function onInstall(bytes calldata data) external {
        require(msg.sender == wallet && policyId == 0, Denied());
        // Both canonical dynamic tuples start with the offset and version.
        uint8 version = abi.decode(data[32:64], (uint8));
        Policy memory p;
        if (version == 1) {
            LegacyPolicy memory old = abi.decode(data, (LegacyPolicy));
            require(keccak256(data) == keccak256(abi.encode(old)), Denied());
            address[] memory single = new address[](1);
            single[0] = old.treasury;
            p = Policy(version, old.threshold, old.keys, single, old.maxTotalValue, old.maxFee);
        } else {
            require(version == 2, Denied());
            p = abi.decode(data, (Policy));
            require(keccak256(data) == keccak256(abi.encode(p)), Denied());
        }
        require(p.recipients.length > 0 && p.recipients.length <= 3, Denied());
        address previous;
        for (uint256 i; i < p.recipients.length; ++i) {
            address recipient = p.recipients[i];
            require(recipient > previous && recipient != wallet && recipient != address(this), Denied());
            previous = recipient;
        }
        require(p.maxTotalValue != 0 && p.maxFee != 0, Denied());
        require(p.threshold > 0 && p.threshold <= p.keys.length && p.keys.length <= 3, Denied());
        uint256 classical;
        for (uint256 i; i < p.keys.length; ++i) {
            bytes memory key = p.keys[i];
            require((key.length == 20 || key.length == 40) && keccak256(key) != keccak256(new bytes(key.length)), Denied());
            if (key.length == 20) ++classical;
            for (uint256 j; j < i; ++j) require(keccak256(key) != keccak256(p.keys[j]), Denied());
        }
        require(p.threshold <= classical + 1, Denied());
        policy = p;
        remaining = p.maxTotalValue;
        policyId = keccak256(data);
        emit PolicyChanged(policyId, ++revision);
    }

    function onUninstall(bytes calldata) external {
        require(msg.sender == wallet && policyId != 0, Denied());
        delete policyId;
        delete remaining;
        emit PolicyChanged(0, ++revision);
    }

    // Unused fee funds remain recoverable by the original wallet, even
    // when an adapter removed the executor without completing cleanup.
    function recoverFees() external {
        require(msg.sender == wallet, Denied());
        (bool ok,) = payable(wallet).call{value: address(this).balance}("");
        require(ok, Denied());
    }

    // Only the specific signed grant may approve. No external validator calls.
    function verify(bytes calldata data) external view returns (uint8) {
        require(msg.sender == address(0xaa) && chain == block.chainid && policyId != 0, Denied());
        bytes32 id;
        uint64 rev;
        bytes memory indices;
        uint256[] memory amounts;
        bytes memory canonical;
        if (policy.version == 1) {
            (id, rev, amounts) = abi.decode(data, (bytes32, uint64, uint256[]));
            indices = new bytes(amounts.length);
            canonical = abi.encode(id, rev, amounts);
        } else {
            (id, rev, indices, amounts) = abi.decode(data, (bytes32, uint64, bytes, uint256[]));
            require(indices.length == amounts.length, Denied());
            canonical = abi.encode(id, rev, indices, amounts);
        }
        require(id == policyId && rev == revision && amounts.length > 0 && amounts.length <= 8, Denied());
        require(keccak256(msg.data) == keccak256(abi.encodeCall(this.verify, (canonical))), Denied());

        uint256 index = txParam(10);
        require(txParam(2) == uint160(address(this)) && txParam(9) == index + 2 && txParam(7) == 0, Denied());
        require(txParam(4) <= policy.maxFee && index == policy.threshold, Denied());
        checkFrame(index, 1, 3);
        checkFrame(index + 1, 2, 0);
        for (uint256 i; i < index; ++i) require(frameParam(i, 2) == 3, Denied());

        uint256 votes;
        for (uint256 i; i < policy.keys.length; ++i) {
            bytes memory key = policy.keys[i];
            bool pq = key.length == 40;
            bytes memory claim = pq
                ? abi.encodePacked(hex"2828", key, bytes32(0), bytes8(0))
                : abi.encodePacked(hex"2020", bytes12(0), key, bytes32(0));
            uint256 ptr;
            assembly ("memory-safe") { ptr := add(claim, 32) }
            votes += hasClaim(pq ? 0x81a3 : 0x81a1, ptr, claim.length);
        }
        require(votes == index, Denied());

        // Rebuild every byte, including both selectors, the modes, ABI offsets and padding.
        Execution[] memory calls = new Execution[](amounts.length);
        uint256 total;
        for (uint256 i; i < calls.length; ++i) {
            uint256 recipient = uint8(indices[i]);
            require(recipient < policy.recipients.length && amounts[i] != 0, Denied());
            total += amounts[i];
            calls[i] = Execution(policy.recipients[recipient], amounts[i], "");
        }
        require(total <= remaining, Denied());
        bytes memory inner = abi.encodeCall(IWallet.executeFromExecutor, (bytes32(bytes1(0x01)), abi.encode(calls)));
        bytes memory expected = abi.encodeCall(this.execute, (bytes32(0), abi.encodePacked(wallet, uint256(0), inner)));
        require(frameParam(index + 1, 4) == expected.length, Denied());
        bytes memory actual = new bytes(expected.length);
        uint256 dest;
        assembly ("memory-safe") { dest := add(actual, 32) }
        frameCopy(dest, 0, actual.length, index + 1);
        require(keccak256(actual) == keccak256(expected), Denied());
        assembly ("memory-safe") { mstore(0, 3) }
        approve(0, 32, 3);
        revert MissingOpcodes();
    }

    function checkFrame(uint256 i, uint256 mode, uint256 flags) private view {
        require(frameParam(i, 0) == uint160(address(this)) && frameParam(i, 2) == mode
            && frameParam(i, 3) == flags && frameParam(i, 8) == 0, Denied());
    }

    function permitted(address target) private view returns (bool) {
        for (uint256 i; i < policy.recipients.length; ++i) {
            if (policy.recipients[i] == target) return true;
        }
        return false;
    }

    function execute(bytes32 mode, bytes calldata data) external {
        require(msg.sender == address(this) && policyId != 0 && mode == 0, Denied());
        require(address(bytes20(data[:20])) == wallet && uint256(bytes32(data[20:52])) == 0, Denied());
        require(bytes4(data[52:56]) == IWallet.executeFromExecutor.selector, Denied());
        (bytes32 batch, bytes memory payload) = abi.decode(data[56:], (bytes32, bytes));
        require(batch == bytes32(bytes1(0x01)), Denied());
        Execution[] memory calls = abi.decode(payload, (Execution[]));
        require(calls.length > 0 && calls.length <= 8, Denied());
        uint256 total;
        for (uint256 i; i < calls.length; ++i) {
            require(permitted(calls[i].target) && calls[i].callData.length == 0 && calls[i].value > 0, Denied());
            total += calls[i].value;
        }
        require(total <= remaining, Denied());
        remaining -= uint128(total);
        IWallet(wallet).executeFromExecutor(batch, abi.encode(calls));
    }

    // Replaced in unoptimized Yul. Plain Solidity compilation fails closed.
    function txParam(uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameParam(uint256 i, uint256 id) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function frameCopy(uint256 dest, uint256 src, uint256 len, uint256 i) private pure { revert MissingOpcodes(); }
    function hasClaim(uint256 verifier, uint256 ptr, uint256 len) private pure returns (uint256 result) { revert MissingOpcodes(); }
    function approve(uint256 ptr, uint256 len, uint256 scope) private pure { revert MissingOpcodes(); }
}
