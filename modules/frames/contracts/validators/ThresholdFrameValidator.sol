// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IFrameValidator, MODULE_TYPE_FRAME_VALIDATOR} from "../interfaces/IFrameValidator.sol";
import {IERC8286FrameAccount, IFrameValidatorConfig} from "../interfaces/IERC8286FrameAccount.sol";
import {FrameContext} from "../FrameContext.sol";

// Appended to CONTEXT_OPS at 0x2d. The private callers select operations by input length.
bytes constant THRESHOLD_OPS =
    hex"5b36600114605957"   // 1 byte -> transaction parameters
    hex"36602014606957"     // 32 bytes -> frame parameters
    hex"36604014609457"     // 64 bytes -> VERIFY calldata
    // Otherwise input is a verifier word followed by the claim.
    hex"6020360360205f37"   // copy calldatasize - 32 bytes from offset 32
    hex"602036035f5f35b4"   // HASCLAIM(verifier, 0, length)
    hex"5f5260205ff3"
    hex"5b6004b05f52"       // TXPARAM(maxFee)
    hex"6007b0602052"       // TXPARAM(blobCount)
    hex"60405ff3"
    hex"5b5f5f35b35f52"     // FRAMEPARAM(resolvedTarget, index)
    hex"60025f35b3602052"   // mode
    hex"60045f35b3604052"   // data length
    hex"60065f35b3606052"   // allowed scope
    hex"60085f35b3608052"   // value
    hex"60a05ff3"
    hex"5b5f356020355f5fb2" // FRAMEDATACOPY(0, 0, length, index)
    hex"6020355ff3";

/// Local protocol dispatch for directly deployed ERC-8286 accounts on chain 31337.
/// The host must pin that chain in the signed envelope. The pinned Nethermind
/// transition tool returns 1 for CHAINID even with --state.chainid 31337.
/// A zero sponsoredSender selects an execution account. A nonzero address pins
/// the only sender this payment account will sponsor.
contract ThresholdFrameValidator is IFrameValidator, FrameContext(THRESHOLD_OPS) {
    struct Policy {
        uint8 threshold;
        bytes[] keys;
        address[] targets;
        uint256 maxSpend;
        uint256 maxFee;
        address sponsoredSender;
    }

    error InvalidPolicy();

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_FRAME_VALIDATOR;
    }

    function onInstall(bytes calldata data) external view {
        _policy(data, msg.sender);
    }

    function onUninstall(bytes calldata) external pure {}

    // Canonical flat ABI, with 20-byte secp256k1 addresses or 36-byte leanSPHINCS keys.
    function _policy(bytes memory data, address account) private pure returns (Policy memory p) {
        // Six head words, two array lengths, eight dynamic keys and sixteen targets.
        if (data.length > 32 * (6 + 2 + 8 * 4 + 16)) revert InvalidPolicy();
        (p.threshold, p.keys, p.targets, p.maxSpend, p.maxFee, p.sponsoredSender) =
            abi.decode(data, (uint8, bytes[], address[], uint256, uint256, address));
        if (p.threshold == 0 || p.threshold > p.keys.length || p.keys.length > 8
            || p.targets.length == 0 || p.targets.length > 16
            || p.maxSpend == 0 || p.maxSpend == type(uint256).max
            || p.maxFee == 0 || p.maxFee == type(uint256).max
            || (p.sponsoredSender != address(0) && p.sponsoredSender == account)
            || keccak256(data) != keccak256(abi.encode(
                p.threshold, p.keys, p.targets, p.maxSpend, p.maxFee, p.sponsoredSender
            ))) revert InvalidPolicy();

        for (uint256 i; i < p.keys.length; ++i) {
            bytes memory key = p.keys[i];
            if ((key.length != 20 && key.length != 36) || keccak256(key) == keccak256(new bytes(key.length))) {
                revert InvalidPolicy();
            }
            for (uint256 j; j < i; ++j) {
                if (keccak256(p.keys[j]) == keccak256(key)) revert InvalidPolicy();
            }
        }
        for (uint256 i; i < p.targets.length; ++i) {
            address target = p.targets[i];
            if (target == address(0) || target == account || target == p.sponsoredSender) revert InvalidPolicy();
            for (uint256 j; j < i; ++j) {
                if (p.targets[j] == target) revert InvalidPolicy();
            }
        }
    }

    struct Frame {
        address target;
        uint8 mode;
        uint256 length;
        uint8 scope;
        uint256 value;
    }

    function _frame(uint256 index) private view returns (Frame memory) {
        return abi.decode(_read(abi.encode(index)), (Frame));
    }

    function _quorum(Policy memory p) private view returns (bool) {
        // Count each configured identity once, irrespective of how many proofs it submitted.
        uint256 votes;
        for (uint256 i; i < p.keys.length; ++i) {
            bytes memory key = p.keys[i];
            // HASCLAIM resolves a zero message to the canonical digest of this transaction.
            bytes memory query = key.length == 20
                ? abi.encodePacked(uint256(0x81a1), hex"2020", bytes12(0), key, bytes32(0))
                : abi.encodePacked(uint256(0x81a3), hex"2420", key, bytes32(0));
            if (abi.decode(_read(query), (bool))) ++votes;
        }
        return votes >= p.threshold;
    }

    function _allowed(address[] memory targets, address target) private pure returns (bool) {
        for (uint256 i; i < targets.length; ++i) {
            if (targets[i] == target) return true;
        }
        return false;
    }

    function _verify(uint256 index, Frame memory frame) private view returns (bool) {
        bytes memory expected = abi.encodeCall(IERC8286FrameAccount.verify, (abi.encode(address(this), bytes(""))));
        return frame.mode == 1 && frame.value == 0 && frame.length == expected.length
            && keccak256(_read(abi.encode(index, frame.length))) == keccak256(expected);
    }

    function _layout(Context memory context, Policy memory p) private view returns (bool) {
        uint256 i;
        Frame memory frame = _frame(i);
        while (frame.mode == 3) {
            if (frame.target != address(0x81a1) && frame.target != address(0x81a3)) return false;
            if (++i > 16 || i == context.count) return false;
            frame = _frame(i);
        }
        if (i == 0 || frame.target != context.sender || !_verify(i, frame)) return false;
        ++i;
        address payer = context.sender;
        if (frame.scope == 2) {
            if (i == context.count) return false;
            frame = _frame(i);
            payer = frame.target;
            if (payer == address(0) || payer == context.sender || frame.scope != 1 || !_verify(i, frame)) {
                return false;
            }
            ++i;
        } else if (frame.scope != 3) return false;

        if (i == context.count || context.count - i > 16) return false;
        uint256 remaining = p.maxSpend;
        for (; i < context.count; ++i) {
            frame = _frame(i);
            if (frame.mode != 2 || frame.length != 0 || frame.scope != 0
                || frame.target == context.sender || frame.target == payer
                || frame.value == 0 || frame.value > remaining || !_allowed(p.targets, frame.target)) {
                return false;
            }
            remaining -= frame.value;
        }
        return true;
    }

    function _installed(address account) private view returns (Policy memory) {
        return _policy(IFrameValidatorConfig(account).validatorConfig(address(this)), account);
    }

    // The host must pin the direct reference accounts and their installed modules.
    // The payer reads the pinned sender's config, so a shared key cannot approve both roles.
    function _independent(Policy memory payer) private view returns (bool) {
        Policy memory sender = _installed(payer.sponsoredSender);
        if (sender.sponsoredSender != address(0)) return false;
        for (uint256 i; i < payer.keys.length; ++i) {
            for (uint256 j; j < sender.keys.length; ++j) {
                if (keccak256(payer.keys[i]) == keccak256(sender.keys[j])) return false;
            }
        }
        return true;
    }

    function validateFrame(bytes calldata data) external view returns (uint8) {
        if (data.length != 0) return 0;
        Context memory context = _context();
        if (context.mode != 1 || context.target != msg.sender
            || IERC8286FrameAccount(msg.sender).executionRoute() != 0) return 0;
        Policy memory p = _installed(msg.sender);
        if (p.sponsoredSender == address(0)) {
            if (context.sender != msg.sender || (context.scope != 2 && context.scope != 3)) return 0;
        } else if (context.sender != p.sponsoredSender || context.scope != 1 || !_independent(p)) return 0;

        (uint256 fee, uint256 blobs) = abi.decode(_read(hex"01"), (uint256, uint256));
        if (fee > p.maxFee || blobs != 0 || !_layout(context, p) || !_quorum(p)) return 0;
        return context.scope;
    }
}
