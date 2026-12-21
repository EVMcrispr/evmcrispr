// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity =0.8.30;

import {IPolicy, Operation} from "contracts/interfaces/IPolicy.sol";
import {AccessSelector} from "contracts/libraries/AccessSelector.sol";

struct Execution {
    address target;
    uint256 value;
    bytes callData;
}

interface IBatchHelper {
    function executeReturn(Execution[] calldata calls) external returns (bytes[] memory);
}

interface IEngine {
    function checkTransaction(address safe, address to, uint256 value, bytes calldata data,
        Operation operation, bytes calldata context) external returns (address);
}

/// Local integration fixture for the reverting executor batch of one pinned
/// Safe7579 adapter. The guard sees the helper delegatecall, not its children.
contract Safe7579BatchPolicy is IPolicy {
    address immutable guard;
    address immutable wallet;
    address immutable adapter;
    address immutable helper;

    constructor(address guard_, address wallet_, address adapter_, address helper_) {
        guard = guard_;
        wallet = wallet_;
        adapter = adapter_;
        helper = helper_;
        // Safe7579DCUtil embedded in the pinned Safe7579 creation artifact.
        require(helper_.codehash == 0x82fdfe9fa24df2d8444d9b7b10151a89bb4625f88206d1b20aa0796f68577237);
    }

    function configure(address safe, AccessSelector.T access, bytes memory data) external view returns (bool) {
        AccessSelector.T expected = AccessSelector.create(helper, IBatchHelper.executeReturn.selector, Operation.DELEGATECALL);
        return msg.sender == guard && safe == wallet && data.length == 0
            && AccessSelector.T.unwrap(access) == AccessSelector.T.unwrap(expected);
    }

    function checkTransaction(address safe, address to, uint256 value, bytes calldata data,
        Operation operation, address module, bytes calldata context, AccessSelector.T) external returns (bytes4) {
        require(msg.sender == guard && safe == wallet && module == adapter && to == helper);
        require(operation == Operation.DELEGATECALL && value == 0 && context.length == 0);
        require(data.length <= 64 + 4 + 8 * 160 && bytes4(data) == IBatchHelper.executeReturn.selector);
        Execution[] memory calls = abi.decode(data[4:], (Execution[]));
        require(calls.length > 0 && calls.length <= 8 && keccak256(data[4:]) == keccak256(abi.encode(calls)));
        for (uint256 i; i < calls.length; ++i) {
            Execution memory item = calls[i];
            require(item.callData.length == 0 && item.value > 0 && item.target != address(0) && item.target != safe);
            // The upstream engine retains the authenticated adapter across nested checks.
            IEngine(guard).checkTransaction(safe, item.target, item.value, "", Operation.CALL, "");
        }
        return IPolicy.checkTransaction.selector;
    }
}
