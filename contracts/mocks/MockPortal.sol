// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../interfaces/IFlap.sol";

/// @notice Minimal ERC20 used by MockPortal as the launched tax token.
contract MockTaxToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint256 supply, address holder) {
        name = name_;
        symbol = symbol_;
        totalSupply = supply;
        balanceOf[holder] = supply;
        emit Transfer(address(0), holder, supply);
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "allowance");
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

/// @title MockPortal — local stand-in for Flap Portal (tests only).
/// @notice Simulates: newLauncher forwarding to the factory, and
///         launchTaxTokenV2 creating the token, "seeding the pool" (pool
///         tokens + quote stay locked in this mock), and running the
///         EXPLICIT distribution (approve strategy, then
///         initializeDistribution). Leftover supply stays locked here,
///         mirroring that pool+distribution need not exhaust supply.
contract MockPortal is IPortal {
    struct LaunchRecord {
        address token;
        address launcher;
        uint256 poolQuote;
        uint256 poolToken;
        uint16 buyTaxRate;
        uint16 sellTaxRate;
        uint8 feeSlotCount;
        uint256 feeBpsTotal;
    }

    LaunchRecord[] public launches;
    mapping(address => bool) public launchedBy;

    event PoolSeeded(address indexed token, uint256 poolQuote, uint256 poolToken);
    event TokenLaunched(address indexed launcher, address indexed token);

    function newLauncher(address factory, bytes calldata data)
        external
        payable
        override
        returns (address launcher)
    {
        launcher = ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
    }

    function launchTaxTokenV2(
        CreateTaxTokenParams calldata params,
        Distribution calldata distribution,
        CreatorBuyParams calldata
    ) external payable override returns (address token) {
        require(!launchedBy[msg.sender], "launcher already launched");
        require(
            msg.value == params.poolQuote + params.creatorBuyQuote,
            "msg.value != poolQuote + creatorBuyQuote"
        );
        require(params.buyTaxRate <= 1000 && params.sellTaxRate <= 1000, "tax > 1000bps");
        require(params.feeConfigs.length <= 4, "too many fee slots");
        uint256 feeTotal;
        for (uint256 i = 0; i < params.feeConfigs.length; i++) {
            feeTotal += params.feeConfigs[i].bps;
        }
        if (params.feeConfigs.length > 0) require(feeTotal == 10000, "fee bps != 10000");

        launchedBy[msg.sender] = true;
        MockTaxToken t = new MockTaxToken(params.name, params.symbol, params.totalSupply, address(this));
        token = address(t);

        // Pool tokens + quote remain locked in the mock as the seeded pool.
        emit PoolSeeded(token, params.poolQuote, params.poolToken);

        if (distribution.target == 1) {
            // EXPLICIT: approve strategy exactly `amount`, then notify.
            require(distribution.strategy != address(0), "no strategy");
            t.approve(distribution.strategy, distribution.amount);
            IStrategy(distribution.strategy).initializeDistribution(
                token,
                distribution.amount,
                distribution.configData,
                params.salt
            );
        }

        launches.push(
            LaunchRecord({
                token: token,
                launcher: msg.sender,
                poolQuote: params.poolQuote,
                poolToken: params.poolToken,
                buyTaxRate: params.buyTaxRate,
                sellTaxRate: params.sellTaxRate,
                feeSlotCount: uint8(params.feeConfigs.length),
                feeBpsTotal: feeTotal
            })
        );
        emit TokenLaunched(msg.sender, token);
    }

    function launchCount() external view returns (uint256) {
        return launches.length;
    }
}
