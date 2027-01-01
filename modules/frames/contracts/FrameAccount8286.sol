// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {
    IERC7579Execution, IERC7579Module, MODULE_TYPE_EXECUTOR
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {ERC7579Utils} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {FrameContext, ACCOUNT_OPS} from "./FrameContext.sol";
import {IERC8286FrameAccount, IFrameValidatorConfig} from "./interfaces/IERC8286FrameAccount.sol";
import {IFrameValidator, MODULE_TYPE_FRAME_VALIDATOR} from "./interfaces/IFrameValidator.sol";

/// Direct-deployed ERC-8286 reference account. Installed executors can issue calls as this account.
contract FrameAccount8286 is
    FrameContext(ACCOUNT_OPS),
    IERC8286FrameAccount,
    IFrameValidatorConfig,
    IERC7579Execution
{
    using EnumerableSet for EnumerableSet.AddressSet;
    using ERC7579Utils for bytes;

    error InvalidRoute();
    error Unauthorized();
    error InvalidSelection();
    error ApprovalDenied();
    error UnsupportedExecutionMode(bytes32 mode);

    address private constant ENTRY_POINT = address(0xaa);
    uint8 private constant PAYMENT = 1;
    uint8 private constant EXECUTION = 2;
    uint8 private constant CONTRACT_ROUTE = 1;
    bytes32 private constant SINGLE = bytes32(0);
    bytes32 private constant BATCH = bytes1(0x01);

    uint8 public executionRoute;
    mapping(uint256 moduleTypeId => EnumerableSet.AddressSet) private _modules;
    mapping(address validator => bytes) public validatorConfig;

    constructor(uint8 route, address validator, bytes memory initData) {
        if (route > CONTRACT_ROUTE) revert InvalidRoute();
        executionRoute = route;
        _install(MODULE_TYPE_FRAME_VALIDATOR, validator, initData);
    }

    modifier onlySelf() {
        if (msg.sender != address(this)) revert Unauthorized();
        _;
    }

    receive() external payable {}

    function accountId() external pure returns (string memory) {
        return "evmcrispr.frame-account-8286.1.0.0";
    }

    function verify(bytes calldata data) external returns (uint8 approvalMode) {
        if (msg.sender != ENTRY_POINT) revert Unauthorized();
        Context memory context = _context();
        if (context.mode != 1 || context.target != address(this)) revert Unauthorized();

        (address validator, bytes memory validatorData) = abi.decode(data, (address, bytes));
        if (!_modules[MODULE_TYPE_FRAME_VALIDATOR].contains(validator)
            || keccak256(data) != keccak256(abi.encode(validator, validatorData))) revert InvalidSelection();
        approvalMode = IFrameValidator(validator).validateFrame(validatorData) & context.scope;
        if ((approvalMode & EXECUTION) != 0
            && (context.sender != address(this) || !_supportsSenderFrames(context.count))) {
            approvalMode &= PAYMENT;
        }
        if (approvalMode == 0 || !supportsApprovalMode(approvalMode)) revert ApprovalDenied();

        // Only this one-byte call runs in the account's context. APPROVE returns the applied mode.
        (bool ok, bytes memory result) = _opcodes.delegatecall(abi.encodePacked(approvalMode));
        if (!ok || result.length != 32 || abi.decode(result, (uint8)) != approvalMode) revert OpcodeFailure();
    }

    function supportsApprovalMode(uint8 mode) public pure virtual returns (bool) {
        return mode != 0 && mode <= (PAYMENT | EXECUTION);
    }

    function _supportsSenderFrames(uint256 count) private view returns (bool) {
        bool contractRoute = executionRoute == CONTRACT_ROUTE;
        bool linked;
        bool standalone;
        bool atomic;
        uint256 senders;
        for (uint256 i; i < count; ++i) {
            (address target, uint8 mode, bool next) = abi.decode(_read(abi.encode(i)), (address, uint8, bool));
            if (mode == 2) {
                if (contractRoute && target != address(this)) return false;
                ++senders;
                if (linked || next) atomic = true;
                else standalone = true;
            }
            // Even a DEFAULT frame may link to a final SENDER with its own atomic bit unset.
            linked = next;
        }
        bytes32 callType = senders == 1 ? bytes32(bytes1(0x02)) : bytes32(bytes1(0x03));
        return (!atomic || supportsExecutionMode(callType))
            && (!standalone || supportsExecutionMode(callType | bytes2(0x0001)));
    }

    function supportsExecutionMode(bytes32 mode) public pure virtual returns (bool) {
        return mode == SINGLE || mode == BATCH || mode == bytes2(0x0200) || mode == bytes2(0x0201)
            || mode == bytes2(0x0300) || mode == bytes2(0x0301);
    }

    function execute(bytes32 mode, bytes calldata data) external payable onlySelf {
        _execute(mode, data);
    }

    function executeFromExecutor(bytes32 mode, bytes calldata data) external payable returns (bytes[] memory) {
        if (!_modules[MODULE_TYPE_EXECUTOR].contains(msg.sender)) revert Unauthorized();
        return _execute(mode, data);
    }

    function _execute(bytes32 mode, bytes calldata data) private returns (bytes[] memory) {
        // The four SENDER modes describe transaction layout only.
        if (mode == SINGLE) return data.execSingle(ERC7579Utils.EXECTYPE_DEFAULT);
        if (mode == BATCH) return data.execBatch(ERC7579Utils.EXECTYPE_DEFAULT);
        revert UnsupportedExecutionMode(mode);
    }

    function supportsModule(uint256 id) public pure returns (bool) {
        return id == MODULE_TYPE_EXECUTOR || id == MODULE_TYPE_FRAME_VALIDATOR;
    }

    function isModuleInstalled(uint256 id, address module, bytes calldata) external view returns (bool) {
        return _modules[id].contains(module);
    }

    function getFrameValidators() external view returns (address[] memory) {
        return _modules[MODULE_TYPE_FRAME_VALIDATOR].values();
    }

    function executorCount() external view returns (uint256) {
        return _modules[MODULE_TYPE_EXECUTOR].length();
    }

    function installModule(uint256 id, address module, bytes calldata initData) external onlySelf {
        _install(id, module, initData);
    }

    function _install(uint256 id, address module, bytes memory initData) private {
        if (!supportsModule(id)) revert ERC7579Utils.ERC7579UnsupportedModuleType(id);
        if (module.code.length == 0 || !IERC7579Module(module).isModuleType(id)) {
            revert ERC7579Utils.ERC7579MismatchedModuleTypeId(id, module);
        }
        if (_modules[id].contains(module)) revert ERC7579Utils.ERC7579AlreadyInstalledModule(id, module);
        // No new authority until the callback has succeeded.
        IERC7579Module(module).onInstall(initData);
        if (!_modules[id].add(module)) revert ERC7579Utils.ERC7579AlreadyInstalledModule(id, module);
        if (id == MODULE_TYPE_FRAME_VALIDATOR) validatorConfig[module] = initData;
        emit ModuleInstalled(id, module);
    }

    function uninstallModule(uint256 id, address module, bytes calldata deInitData) external onlySelf {
        if (!_modules[id].remove(module)) revert ERC7579Utils.ERC7579UninstalledModule(id, module);
        if (id == MODULE_TYPE_FRAME_VALIDATOR) delete validatorConfig[module];
        IERC7579Module(module).onUninstall(deInitData);
        emit ModuleUninstalled(id, module);
    }
}
