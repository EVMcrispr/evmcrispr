// The ABIs of contracts/*.sol (test/unit/contracts.test.ts holds them to
// the compiler's). Both builds of a contract share one ABI.
import { parseAbi } from "viem";

export const frameAccountAbi = parseAbi([
  "error ERC7579DecodingError()",
  "error ERC7579UnsupportedExecType(bytes1 execType)",
  "error FailedCall()",
  "error InvalidShortString()",
  "error NotAClone()",
  "error OutOfRangeAccess()",
  "error StringTooLong(string str)",
  "error Unauthorized()",
  "error UnsupportedExecutionMode(bytes32 mode)",
  "error UnsupportedModuleType(uint256 moduleTypeId)",
  "event EIP712DomainChanged()",
  "event ERC7579TryExecuteFail(uint256 batchExecutionIndex, bytes returndata)",
  "event ModuleInstalled(uint256 moduleTypeId, address module)",
  "event ModuleUninstalled(uint256 moduleTypeId, address module)",
  "function accountId() pure returns (string)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
  "function execute(bytes32 mode, bytes executionCalldata) payable",
  "function executeFromExecutor(bytes32 mode, bytes executionCalldata) payable returns (bytes[] returnData)",
  "function installModule(uint256 moduleTypeId, address module, bytes initData)",
  "function isModuleInstalled(uint256 moduleTypeId, address module, bytes) view returns (bool)",
  "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4 result)",
  "function onERC1155BatchReceived(address, address, uint256[], uint256[], bytes) returns (bytes4)",
  "function onERC1155Received(address, address, uint256, uint256, bytes) returns (bytes4)",
  "function onERC721Received(address, address, uint256, bytes) returns (bytes4)",
  "function owner() view returns (address)",
  "function supportsExecutionMode(bytes32 encodedMode) pure returns (bool)",
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
  "function supportsModule(uint256 moduleTypeId) pure returns (bool)",
  "function uninstallModule(uint256 moduleTypeId, address module, bytes deInitData)",
  "function verify(uint8 scope)",
  "receive() external payable",
]);

export const frameAccountFactoryAbi = parseAbi([
  "constructor(address implementation_)",
  "error CloneArgumentsTooLong()",
  "error Create2EmptyBytecode()",
  "error FailedDeployment()",
  "error InsufficientBalance(uint256 balance, uint256 needed)",
  "error ZeroOwner()",
  "event AccountCreated(address indexed owner, uint256 salt, address account)",
  "function createAccount(address owner, uint256 salt) returns (address account)",
  "function getAddress(address owner, uint256 salt) view returns (address)",
  "function implementation() view returns (address)",
]);

export const frameSponsorAbi = parseAbi([
  "constructor(address owner_, address sponsored_) payable",
  "function owner() view returns (address)",
  "function sponsored() view returns (address)",
  "function verify()",
  "function withdraw(address to, uint256 amount)",
  "receive() external payable",
]);
