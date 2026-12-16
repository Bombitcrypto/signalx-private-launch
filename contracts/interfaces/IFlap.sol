// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Minimal Flap Portal interfaces, hand-written from the public spec
///        (docs.flap.sh, Pool Launch / LauncherFactory).
/// @notice IMPORTANT (mainnet audit): these are minimal re-declarations of the
///         documented shapes, written from scratch for this hackathon build.
///         Before any mainnet launch, replace this file with Flap's official
///         interfaces / LauncherFactoryBase and have the factory audited and
///         enabled by Flap (beta program). Field order below follows the
///         documented parameter list; exact integer widths for dexId,
///         antiSniperMode, extensionID and the return value of
///         launchTaxTokenV2 must be confirmed against the official ABI.

/// @dev feeType: 1 DEFLATION, 2 LP_BPS, 3 MARKETING, 4 VAULT, 5 DIVIDEND.
///      Sum of bps across feeConfigs must equal 10000, at most 4 slots.
struct FeeConfig {
    uint8 feeType;
    uint16 bps;
    bytes configData;
}

struct CreateTaxTokenParams {
    string name;
    string symbol;
    string meta;
    uint256 totalSupply;
    bytes32 salt; // mined so the token address ends in 7777
    address quoteToken; // address(0) = native BNB
    uint8 dexId; // 0 = default DEX
    uint256 poolQuote; // quote amount seeded into the pool (wei)
    uint256 poolToken; // token amount seeded into the pool
    uint16 buyTaxRate; // bps, <= 1000
    uint16 sellTaxRate; // bps, <= 1000
    uint256 taxDuration;
    uint256 antiFarmerDuration;
    FeeConfig[] feeConfigs;
    uint8 antiSniperMode; // 0 = off (our commit-reveal replaces it)
    uint256 exemptWindow;
    address[] exemptAddrs;
    uint256 creatorBuyQuote;
    uint256 extensionID;
    bytes extensionData;
    address commissionReceiver;
}

/// @dev target: 0 NONE, 1 EXPLICIT, 2 VAULT.
struct Distribution {
    uint8 target;
    address strategy;
    uint128 amount;
    bytes configData;
}

struct CreatorBuyParams {
    uint256 minOutputAmount;
    bytes permitData;
}

interface IPortal {
    /// @notice Called exactly once by a Launcher. msg.value must equal
    ///         params.poolQuote + params.creatorBuyQuote.
    /// @return token The newly created tax token.
    function launchTaxTokenV2(
        CreateTaxTokenParams calldata params,
        Distribution calldata distribution,
        CreatorBuyParams calldata creatorBuy
    ) external payable returns (address token);

    /// @notice Creator entry point: Portal asks the factory for a Launcher.
    function newLauncher(address factory, bytes calldata data) external payable returns (address launcher);
}

/// @notice Distribution strategy hook. Portal approves `amount` of `token`
///         to the strategy, then calls this; the strategy pulls the tokens.
interface IStrategy {
    function initializeDistribution(
        address token,
        uint256 amount,
        bytes calldata configData,
        bytes32 salt
    ) external;
}

interface ILauncher {
    /// @notice JSON v1: {"v":1,"name":..,"symbol":..,"quoteToken":..,
    ///         "targetRaise":..,"poolTokenRatio":..,"titleZh":..,
    ///         "titleEn":..,"summaryZh":..,"summaryEn":..}
    ///         Every value is a string except v.
    function description() external view returns (string memory);
}

interface ILauncherFactory {
    function newLauncher(address creator, bytes calldata data) external payable returns (address launcher);
    function factorySpecVersion() external pure returns (string memory); // "lf-v1"
    function launcherDataSchema() external pure returns (string memory);
    function upgradeVaultImplementation(address impl) external;
}

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}
