// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Stands for Arbitrum's ArbSys (0x64) on a fork. The real one is part of
/// Arbitrum's node, so a fork finds no code to run there. Compiled into
/// arb-sys.ts: see there how.
contract ArbSys {
    event L2ToL1Tx(
        address caller,
        address indexed destination,
        uint256 indexed hash,
        uint256 indexed position,
        uint256 arbBlockNum,
        uint256 ethBlockNum,
        uint256 timestamp,
        uint256 callvalue,
        bytes data
    );

    /// Far past the messages Arbitrum has sent, so that Ethereum's outbox
    /// has none of these as spent.
    uint256 private constant FIRST = 1 << 60;
    uint256 private sent;

    function withdrawEth(address destination) external payable returns (uint256) {
        return _send(destination, "");
    }

    function sendTxToL1(address destination, bytes calldata data) external payable returns (uint256) {
        return _send(destination, data);
    }

    function arbBlockNumber() external view returns (uint256) {
        return block.number;
    }

    function arbBlockHash(uint256 number) external view returns (bytes32) {
        return blockhash(number);
    }

    function arbChainID() external view returns (uint256) {
        return block.chainid;
    }

    function _send(address destination, bytes memory data) private returns (uint256 position) {
        position = FIRST + sent++;
        // The leaf the outbox computes for the message.
        bytes32 hash = keccak256(
            abi.encodePacked(
                msg.sender,
                destination,
                block.number,
                block.number,
                block.timestamp,
                msg.value,
                data
            )
        );
        emit L2ToL1Tx(
            msg.sender,
            destination,
            uint256(hash),
            position,
            block.number,
            block.number,
            block.timestamp,
            msg.value,
            data
        );
    }
}
