// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// The policy engine uses uint256 for AccessSelector.T and uint8 for Operation.
contract GrantPolicy {
    struct Change {
        uint8 action;
        address validator;
        bytes32 codeHash;
        bytes32 id;
        uint256 revision;
        uint256 expiry;
    }

    bytes4 private constant MANAGE = bytes4(keccak256("manage((uint8,address,bytes32,bytes32,uint256,uint256),bytes,bytes,bytes)"));
    address private immutable guard;
    address private immutable wallet;
    address private immutable manager;
    bytes32 private immutable runtime;

    constructor(address guard_, address wallet_, address manager_, bytes32 runtime_) {
        require(block.chainid == 31337 && manager_.code.length != 0 && manager_.codehash == runtime_);
        guard = guard_;
        wallet = wallet_;
        manager = manager_;
        runtime = runtime_;
    }

    function configure(address safe, uint256 access, bytes calldata data) external view returns (bool) {
        // AccessSelector packs selector and DELEGATECALL at the top, target at the bottom.
        uint256 expected = uint256(bytes32(MANAGE)) | (1 << 216) | uint160(manager);
        return msg.sender == guard && safe == wallet && access == expected && data.length == 0;
    }

    function checkTransaction(address safe, address to, uint256 value, bytes calldata data,
        uint8 operation, address module, bytes calldata context, uint256) external view returns (bytes4)
    {
        require(msg.sender == guard && safe == wallet && module == address(0) && context.length == 0);
        require(operation == 1 && value == 0 && to == manager && to.codehash == runtime && bytes4(data) == MANAGE);
        (Change memory change, bytes memory ctx, bytes memory payload, bytes memory signatures) =
            abi.decode(data[4:], (Change, bytes, bytes, bytes));
        require(change.action >= 1 && change.action <= 3);
        require(keccak256(data[4:]) == keccak256(abi.encode(change, ctx, payload, signatures)));
        return this.checkTransaction.selector;
    }
}
