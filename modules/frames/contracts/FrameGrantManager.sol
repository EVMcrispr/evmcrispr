// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FrameGrants} from "./FrameGrants.sol";
import {IKernel, IECDSARoot, INexus, IK1} from "./Frames7579.sol";
import {ISafeProfile} from "./SafeFramesProfile.sol";

interface IGrantProfile {
    function grantManager(uint8 profile) external view returns (address);
    function frameConfigVersion() external view returns (uint256);
    function supportsFrameMode(bytes32 mode) external view returns (bool);
    function executionRoute() external view returns (uint8);
    function supportsApprovalMode(uint8 mode) external view returns (bool);
}

interface IGrantCallbacks {
    function onGrantInstallV1(bytes32 id, bytes calldata context, bytes calldata config) external returns (bytes4);
    function onGrantRevokeV1(bytes32 id, bytes calldata context, bytes calldata data) external returns (bytes4);
}

/// Local, immutable delegatecall target. A deployment is shared only by
/// wallets with the same profile and implementation. No storage of its own.
contract FrameGrantManager {
    struct Change {
        uint8 action;
        address validator;
        bytes32 codeHash;
        bytes32 id;
        uint256 revision;
        uint256 expiry;
    }

    uint8 private constant INSTALL = 1;
    uint8 private constant REVOKE = 2;
    uint8 private constant RESET = 3;
    uint8 private constant KERNEL = 0;
    uint8 private constant NEXUS = 1;
    uint8 private constant PROTECTED = 4;
    bytes32 private constant DOMAIN_TYPE =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant CHANGE_TYPE = keccak256(
        "Change(uint8 profile,address helper,bytes32 helperHash,uint8 action,address validator,bytes32 codeHash,bytes32 id,bytes32 contextHash,bytes32 dataHash,uint256 revision,uint256 expiry)"
    );

    address private immutable self = address(this);
    uint8 private immutable profile;
    address private immutable implementation;
    bytes32 private immutable implementationHash;
    address private immutable authority;
    bytes32 private immutable authorityHash;
    address private immutable extension;
    bytes32 private immutable extensionHash;
    address private immutable entryPoint;

    error Denied();
    event GrantInstalled(address indexed validator, bytes32 indexed id, uint256 revision);
    event GrantRevoked(address indexed validator, bytes32 indexed id, uint256 revision, bool cleaned);
    event GrantsReset(uint256 revision, uint256 generation);

    constructor(uint8 kind, address impl, address validator, address reader, address ep) {
        require(block.chainid == 31337 && kind <= PROTECTED && impl.code.length > 0 && reader.code.length > 0, Denied());
        if (kind <= NEXUS) require(validator.code.length > 0 && ep.code.length > 0, Denied());
        else require(validator == address(0) && ep == address(0)
            && impl.codehash == 0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2, Denied());
        profile = kind;
        implementation = impl;
        implementationHash = impl.codehash;
        authority = validator;
        authorityHash = validator.codehash;
        extension = reader;
        extensionHash = reader.codehash;
        entryPoint = ep;
        require(IGrantProfile(reader).grantManager(kind) == address(this), Denied());
    }

    function manage(Change calldata change, bytes calldata context, bytes calldata data, bytes calldata signatures)
        external
    {
        require(keccak256(msg.data) == keccak256(abi.encodeCall(this.manage, (change, context, data, signatures))), Denied());
        require(change.expiry >= block.timestamp && block.chainid == 31337, Denied());
        FrameGrants.Layout storage l = FrameGrants.layout();
        require(change.revision == l.revision, Denied());
        bytes32 hash = digest(change, context, data);
        authorize(hash, signatures, change.action == INSTALL);
        l.locked = 1;
        if (change.action == INSTALL) {
            install(l, change, context, data, hash, signatures);
        } else if (change.action == REVOKE) {
            revoke(l, change, context, data);
        } else {
            require(change.action == RESET && change.validator == address(0)
                && change.codeHash == 0 && change.id == 0 && context.length == 0 && data.length == 0, Denied());
            ++l.generation;
            emit GrantsReset(++l.revision, l.generation);
        }
        l.schema = 1;
        l.locked = 0;
    }

    function digest(Change calldata c, bytes calldata context, bytes calldata data) private view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(
            DOMAIN_TYPE, keccak256("FrameGrants"), keccak256("1"), block.chainid, address(this)
        ));
        bytes32 message = keccak256(abi.encode(
            CHANGE_TYPE, profile, self, self.codehash, c.action, c.validator, c.codeHash, c.id,
            c.action == RESET ? bytes32(0) : keccak256(context),
            c.action == RESET ? bytes32(0) : keccak256(data), c.revision, c.expiry
        ));
        return keccak256(abi.encodePacked(hex"1901", domain, message));
    }

    function authorize(bytes32 hash, bytes calldata signatures, bool installing) private view {
        require(address(this) != self && implementation.codehash == implementationHash, Denied());
        uint256 count = 1;
        address owner;
        if (profile <= NEXUS) {
            require(msg.sender == entryPoint && authority.codehash == authorityHash, Denied());
            bytes32 slot;
            assembly ("memory-safe") {
                slot := sload(0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)
            }
            require(slot == bytes32(uint256(uint160(implementation))), Denied());
            if (profile == KERNEL) {
                require(address(this).codehash == 0xaaa52c8cc8a0e3fd27ce756cc6b4e70c51423e9b597b11f32d3e49f8b1fc890d, Denied());
                bytes21 root = IKernel(address(this)).rootValidator();
                require(root == bytes21(abi.encodePacked(hex"01", authority)), Denied());
                owner = IECDSARoot(authority).ecdsaValidatorStorage(address(this));
            } else {
                require(address(this).codehash == 0x37f47513090b87acd09e20f11f5536ac41e0a4403b6d782f4073e3cebfb263ab, Denied());
                require(IK1(authority).isInitialized(address(this)), Denied());
                owner = IK1(authority).getOwner(address(this));
            }
        } else {
            require(address(this).codehash == 0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f, Denied());
            uint256 singleton;
            assembly ("memory-safe") { singleton := sload(0) }
            require((singleton == uint160(extension) && extension.codehash == extensionHash)
                || (!installing && singleton == uint160(implementation)), Denied());
            count = ISafeProfile(address(this)).getThreshold();
        }
        require(count != 0 && signatures.length == 65 * count, Denied());
        address previous;
        for (uint256 i; i < count; ++i) {
            bytes calldata sig = signatures[65 * i:65 * (i + 1)];
            bytes32 s = bytes32(sig[32:64]);
            require(uint256(s) <= 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0, Denied());
            address signer = ecrecover(hash, uint8(sig[64]), bytes32(sig[:32]), s);
            require(signer > previous && signer.code.length == 0, Denied());
            require(profile <= NEXUS ? signer == owner : ISafeProfile(address(this)).isOwner(signer), Denied());
            previous = signer;
        }
        if (installing) checkExtension();
    }

    // The pinned extension's version getter checks all seven handlers and
    // controls. Authenticate its dispatch before trusting that answer.
    function checkExtension() private view {
        require(extension.codehash == extensionHash, Denied());
        bytes4 selector = IGrantProfile.frameConfigVersion.selector;
        if (profile == KERNEL) {
            (address hook, address target, bytes1 kind) = IKernel(address(this)).selectorConfig(selector);
            require(hook == address(1) && target == extension && kind == 0xff, Denied());
        } else if (profile == NEXUS) {
            (bytes1 kind, address target) = INexus(address(this)).getFallbackHandlerBySelector(selector);
            require(target == extension && kind == 0xfe, Denied());
        }
        IGrantProfile wallet = IGrantProfile(address(this));
        bool batch = profile == KERNEL || profile == PROTECTED;
        require(wallet.frameConfigVersion() == 1 && wallet.executionRoute() == (batch ? 1 : 0)
            && wallet.supportsApprovalMode(3) && wallet.supportsFrameMode(bytes32(hex"0201"))
            && wallet.supportsFrameMode(bytes32(hex"0300")) == !batch, Denied());
    }

    function install(FrameGrants.Layout storage l, Change calldata c, bytes calldata context, bytes calldata data,
        bytes32 hash, bytes calldata signatures) private {
        require(c.validator.code.length > 0 && c.validator.codehash == c.codeHash && c.id == 0, Denied());
        FrameGrants.Grant storage old = l.grants[c.validator];
        require(old.id == 0 || old.generation < l.generation, Denied());
        uint256 next = l.revision + 1;
        bytes32 id = keccak256(abi.encode(block.chainid, address(this), profile, c.validator,
            keccak256(context), keccak256(data), l.generation, next));
        bytes memory init = abi.encodeCall(IGrantCallbacks.onGrantInstallV1, (id, context, data));
        (bool success, bytes memory result) = c.validator.call(init);
        require(success && result.length == 32 && bytes32(result) == bytes32(IGrantCallbacks.onGrantInstallV1.selector)
            && c.validator.codehash == c.codeHash, Denied());
        // Check callback effects before publishing the record or its event.
        authorize(hash, signatures, true);
        l.grants[c.validator] = FrameGrants.Grant(l.generation, id, keccak256(context), keccak256(data), c.codeHash, profile);
        l.revision = next;
        emit GrantInstalled(c.validator, id, next);
    }

    function revoke(FrameGrants.Layout storage l, Change calldata c, bytes calldata context, bytes calldata data) private {
        FrameGrants.Grant storage g = l.grants[c.validator];
        require(c.id != 0 && g.id == c.id && g.generation == l.generation && g.profile == profile
            && g.contextHash == keccak256(context) && g.codeHash == c.codeHash, Denied());
        delete l.grants[c.validator];
        ++l.revision;
        bool cleaned;
        if (c.validator.code.length > 0 && c.validator.codehash == c.codeHash) {
            bytes memory callData = abi.encodeCall(IGrantCallbacks.onGrantRevokeV1, (c.id, context, data));
            address target = c.validator;
            bytes32 expected = bytes32(IGrantCallbacks.onGrantRevokeV1.selector);
            // Reserve enough gas for the event and unlock, and never copy
            // more than one word from an optional cleanup callback.
            if (gasleft() > 90000) {
                assembly ("memory-safe") {
                    let ok := call(50000, target, 0, add(callData, 32), mload(callData), 0, 32)
                    cleaned := and(ok, and(eq(returndatasize(), 32), eq(mload(0), expected)))
                }
            }
        }
        emit GrantRevoked(c.validator, c.id, l.revision, cleaned);
    }
}
