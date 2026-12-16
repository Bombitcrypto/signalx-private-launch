// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./interfaces/IFlap.sol";
import "./PrivateLauncher.sol";

/// @title PrivateLauncherFactory — Flap LauncherFactory for PrivateLauncher.
/// @notice Mainnet path: creators call Portal.newLauncher(factory, data);
///         Portal then calls newLauncher(creator, data) here, so newLauncher
///         is guarded to the Portal only. The factory must additionally be
///         audited/enabled by Flap and inherit Flap's official
///         LauncherFactoryBase before mainnet use (see contracts/README.md).
///         `createLauncherDirect` exists ONLY for testnet/demo before Flap
///         enables the factory: it hard-reverts on BNB Chain mainnet (56).
contract PrivateLauncherFactory is ILauncherFactory {
    address public immutable portal;
    address public owner;
    address public vaultImplementation;
    address[] public launchers;
    mapping(address => bool) public isLauncher;

    event LauncherCreated(address indexed creator, address indexed launcher, bool viaPortal);
    event VaultImplementationUpgraded(address indexed impl);

    constructor(address portal_) {
        require(portal_ != address(0), "zero portal");
        portal = portal_;
        owner = msg.sender;
    }

    /// @notice Portal-only entry point (mainnet + enabled testnet path).
    function newLauncher(address creator, bytes calldata data)
        external
        payable
        override
        returns (address launcher)
    {
        require(msg.sender == portal, "only portal");
        launcher = _create(creator, data);
        emit LauncherCreated(creator, launcher, true);
    }

    /// @notice TESTNET/DEMO ONLY: create a launcher without going through
    ///         Portal, for use before Flap enables this factory. Reverts on
    ///         BNB Chain mainnet. Note a directly-created launcher can still
    ///         call Portal.launchTaxTokenV2, but Flap may reject launchers
    ///         not registered via Portal until the factory is enabled.
    function createLauncherDirect(bytes calldata data) external returns (address launcher) {
        require(block.chainid != 56, "direct creation disabled on mainnet");
        launcher = _create(msg.sender, data);
        emit LauncherCreated(msg.sender, launcher, false);
    }

    function _create(address creator, bytes calldata data) internal returns (address) {
        PrivateLauncher.Config memory cfg = abi.decode(data, (PrivateLauncher.Config));
        PrivateLauncher launcher = new PrivateLauncher(portal, creator, cfg);
        launchers.push(address(launcher));
        isLauncher[address(launcher)] = true;
        return address(launcher);
    }

    function factorySpecVersion() external pure override returns (string memory) {
        return "lf-v1";
    }

    /// @notice Schema of the abi-encoded PrivateLauncher.Config in `data`.
    function launcherDataSchema() external pure override returns (string memory) {
        return
            "tuple(string name,string symbol,string meta,uint256 totalSupply,"
            "uint16 poolTokenRatioBps,uint256 targetRaise,uint256 ticketCap,"
            "uint64 commitDeadline,uint64 revealDeadline,uint16 buyTaxBps,"
            "uint16 sellTaxBps,uint32 taxDuration,uint32 antiFarmerDuration,"
            "uint16 poolQuoteBps,uint16 unrevealedPenaltyBps,"
            "address commissionReceiver,string titleZh,string titleEn,"
            "string summaryZh,string summaryEn)";
    }

    /// @notice Flap vault hook. PrivateLauncher keeps its reserve itself and
    ///         does not use a separate vault today; the implementation
    ///         address is recorded for forward compatibility with the spec.
    function upgradeVaultImplementation(address impl) external override {
        require(msg.sender == owner, "only owner");
        vaultImplementation = impl;
        emit VaultImplementationUpgraded(impl);
    }

    function launcherCount() external view returns (uint256) {
        return launchers.length;
    }
}
