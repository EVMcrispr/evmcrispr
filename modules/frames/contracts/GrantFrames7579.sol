// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Frames7579, IKernel, IECDSARoot, INexus, IK1} from "./Frames7579.sol";
import {FrameGrants} from "./FrameGrants.sol";

/// Local opt-in installation. The inherited payment verifier and its three
/// selectors are independent of grants. Neither the reader callback nor
/// grantManager is installed on the wallets.
contract GrantFrames7579 is Frames7579 {
    bytes32 private constant NEXUS = 0x37f47513090b87acd09e20f11f5536ac41e0a4403b6d782f4073e3cebfb263ab;
    bytes32 private constant KERNEL = 0xaaa52c8cc8a0e3fd27ce756cc6b4e70c51423e9b597b11f32d3e49f8b1fc890d;
    address private immutable self = address(this);
    address private immutable kernel;
    address private immutable nexus;
    address private immutable root;
    IK1 private immutable defaultK1;
    bytes32 private immutable kernelHash;
    bytes32 private immutable nexusHash;
    bytes32 private immutable rootHash;
    bytes32 private immutable k1Hash;
    address private immutable kernelManager;
    address private immutable nexusManager;

    constructor(address kernelImpl, address ecdsa, address nexusImpl, address k1,
        address forKernel, address forNexus) Frames7579(kernelImpl, ecdsa, nexusImpl, k1)
    {
        require(forKernel != address(0) && forNexus != address(0) && forKernel != forNexus, Denied());
        kernel = kernelImpl;
        root = ecdsa;
        nexus = nexusImpl;
        defaultK1 = IK1(k1);
        kernelHash = kernelImpl.codehash;
        nexusHash = nexusImpl.codehash;
        rootHash = ecdsa.codehash;
        k1Hash = k1.codehash;
        kernelManager = forKernel;
        nexusManager = forNexus;
    }

    function grantManager(uint8 profile) external view returns (address) {
        require(address(this) == self && profile < 2 && msg.data.length == 36, Denied());
        return profile == 0 ? kernelManager : nexusManager;
    }

    function frameConfigVersion() external view returns (uint256) {
        query(abi.encodeCall(this.frameConfigVersion, ()), address(0), false);
        return 1;
    }

    function supportsFrameMode(bytes32 mode) external view returns (bool) {
        query(abi.encodeCall(this.supportsFrameMode, (mode)), address(0), false);
        return mode == bytes32(bytes2(0x0201)) || (address(this) == self && mode == bytes32(bytes2(0x0300)));
    }

    function frameValidatorState(address validator) external view returns (FrameGrants.State memory) {
        return query(abi.encodeCall(this.frameValidatorState, (validator)), validator, true);
    }

    function isFrameValidatorInstalled(address validator, bytes calldata context) external view returns (bool) {
        FrameGrants.State memory state =
            query(abi.encodeCall(this.isFrameValidatorInstalled, (validator, context)), validator, true);
        return state.active && state.contextHash == keccak256(context);
    }

    function query(bytes memory canonical, address validator, bool readState)
        private view returns (FrameGrants.State memory state)
    {
        require(block.chainid == 31337, Denied());
        bool viaNexus = address(this) == self;
        address wallet = viaNexus ? msg.sender : address(this);
        // Nexus appends the original caller. It is never a source of authority.
        uint256 length = canonical.length;
        require(msg.data.length == length + (viaNexus ? 20 : 0)
            && keccak256(msg.data[:length]) == keccak256(canonical), Denied());
        checkInstallation(wallet, viaNexus);
        if (!viaNexus) {
            checkImplementation(kernel);
            if (readState) state = FrameGrants.read(validator, 0);
            return state;
        }

        // STATICCALL through the existing executor. No caller-supplied target,
        // selector or arbitrary payload reaches executeFromExecutor.
        bytes memory request = abi.encodePacked(self, abi.encodeCall(this.readNexus, (validator, readState)));
        (bool success, bytes memory result) = wallet.staticcall(
            abi.encodeCall(INexus.executeFromExecutor, (bytes32(bytes1(0xff)), request))
        );
        require(success && result.length == 128 + 7 * 32, Denied());
        bytes[] memory rows = abi.decode(result, (bytes[]));
        require(rows.length == 1 && rows[0].length == 7 * 32
            && keccak256(result) == keccak256(abi.encode(rows)), Denied());
        return abi.decode(rows[0], (FrameGrants.State));
    }

    // Only the static request above can enter this callback in wallet context.
    // Profile checks during initialization must never read the locked namespace.
    function readNexus(address validator, bool readState) external view returns (FrameGrants.State memory state) {
        require(msg.sender == self && msg.data.length == 68
            && address(this).codehash == NEXUS, Denied());
        checkImplementation(nexus);
        if (readState) state = FrameGrants.read(validator, 1);
    }

    function checkImplementation(address expected) private view {
        bytes32 slot;
        assembly ("memory-safe") {
            slot := sload(0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)
        }
        require(slot == bytes32(uint256(uint160(expected))), Denied());
    }

    function checkInstallation(address wallet, bool viaNexus) private view {
        // The base module checks proxy runtime, all three payment selectors,
        // and on Nexus the implementation and executor role.
        require(wallet.codehash == (viaNexus ? NEXUS : KERNEL) && Frames7579(self).isInitialized(wallet), Denied());
        bytes4[4] memory selectors = [this.frameConfigVersion.selector, this.supportsFrameMode.selector,
            this.frameValidatorState.selector, this.isFrameValidatorInstalled.selector];
        if (viaNexus) {
            require(nexus.codehash == nexusHash && address(defaultK1).codehash == k1Hash, Denied());
            INexus account = INexus(wallet);
            for (uint256 i; i < selectors.length; ++i) {
                (bytes1 kind, address target) = account.getFallbackHandlerBySelector(selectors[i]);
                require(kind == 0xfe && target == self, Denied());
            }
            require(account.getActiveHook() == address(0) && account.getRegistry() == address(0)
                && account.isModuleInstalled(8, address(0), "") && account.isModuleInstalled(9, address(0), "")
                && defaultK1.isInitialized(wallet), Denied());
            checkOwner(wallet, defaultK1.getOwner(wallet));
        } else {
            require(kernel.codehash == kernelHash && root.codehash == rootHash, Denied());
            IKernel account = IKernel(wallet);
            for (uint256 i; i < selectors.length; ++i) {
                (address hook, address target, bytes1 kind) = account.selectorConfig(selectors[i]);
                require(hook == address(1) && target == self && kind == 0xff, Denied());
            }
            bytes21 id = account.rootValidator();
            (, address rootHook) = account.validationConfig(id);
            require(id == bytes21(abi.encodePacked(hex"01", root)) && rootHook == address(1), Denied());
            checkOwner(wallet, IECDSARoot(root).ecdsaValidatorStorage(wallet));
        }
    }

    function checkOwner(address wallet, address owner) private view {
        require(owner != address(0) && owner != wallet && owner.code.length == 0, Denied());
    }
}
