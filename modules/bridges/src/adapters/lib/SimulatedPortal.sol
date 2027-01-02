// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.30;

// A fork funds one escrow per source message. Its address ties it to the
// exact call, including the portal and sequence. A revert undoes the spend.
contract WithdrawalEscrow {
    bool spent;

    function forward(address portal, bytes calldata message) external {
        require(!spent && address(this) == address(uint160(uint256(keccak256(abi.encodePacked(portal, message))))));
        spent = true;
        (bool ok,) = portal.call{value: address(this).balance}(message);
        require(ok);
    }
}

// Stands in for the portal on the fork while a wallet executes a claim.
// Delegate ordinary calls (including l2Sender) to the original proxy code.
contract SimulatedPortal {
    event Delivered(bytes32 indexed id);

    function deliver(uint256, address sender, address target, uint256 value, bytes calldata data) external payable {
        bytes32 id = keccak256(abi.encodePacked(address(this), msg.data));
        require(msg.sender == address(uint160(uint256(id))) && msg.value == value);
        uint256 previous;
        assembly { previous := sload(50) }
        require(previous == 0xdead);
        assembly { sstore(50, sender) }
        (bool ok,) = target.call{value: value}(data);
        require(ok);
        assembly { sstore(50, previous) }
        emit Delivered(id);
    }

    fallback(bytes calldata data) external payable returns (bytes memory) {
        address original = address(uint160(uint256(keccak256(abi.encodePacked("evmcrispr.sim.portal", address(this))))));
        (bool ok, bytes memory result) = original.delegatecall(data);
        if (!ok) assembly { revert(add(result, 32), mload(result)) }
        return result;
    }
}
