// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./interfaces/IFlap.sol";

/// @title PrivateLauncher — commit-reveal fair launch on Flap Portal.
/// @notice Privacy / anti-sniper design:
///  - Commit phase: every participant deposits exactly `ticketCap` BNB with
///    only a hash on-chain: keccak256(abi.encode(buyer, amount, secret)).
///    All deposits are identical, so neither the intended amount nor the
///    allocation weight is visible while the book is building. A sniper
///    cannot see (or react to) anyone else's size.
///  - Reveal phase: amount+secret are disclosed, the excess over `amount`
///    is refunded immediately, and allocation weight = amount.
///  - Allocation is strictly pro-rata to revealed amount. Commit/reveal
///    order has zero effect on price or share: everyone gets the pool's
///    opening price. A public queue seed (hash chain over reveals) only
///    orders claims cosmetically; it cannot change economics.
///  - Launch: anyone may finalize after the reveal deadline if the raise
///    met `targetRaise`. The launcher seeds the Flap pool with
///    poolQuote = poolQuoteBps share of total revealed and poolToken per
///    `poolTokenRatioBps`; the remaining supply (reserve) is distributed
///    EXPLICIT back to this contract as its own IStrategy, and contributors
///    claim pro-rata. If the target is missed, everyone refunds in full
///    (unrevealed commits minus a configurable small penalty, which also
///    applies after a successful launch to discourage ghost commits).
contract PrivateLauncher is ILauncher, IStrategy {
    struct Config {
        string name;
        string symbol;
        string meta;
        uint256 totalSupply;
        uint16 poolTokenRatioBps; // share of supply seeded into the pool
        uint256 targetRaise; // wei of revealed BNB required to launch
        uint256 ticketCap; // fixed commit deposit (wei); amount <= ticketCap
        uint64 commitDeadline;
        uint64 revealDeadline;
        uint16 buyTaxBps; // <= 1000
        uint16 sellTaxBps; // <= 1000
        uint32 taxDuration;
        uint32 antiFarmerDuration;
        uint16 poolQuoteBps; // share of revealed BNB seeded as poolQuote
        uint16 unrevealedPenaltyBps; // penalty on never-revealed commits
        address commissionReceiver;
        string titleZh;
        string titleEn;
        string summaryZh;
        string summaryEn;
    }

    struct Participant {
        bytes32 commitment;
        uint256 revealedAmount;
        bool revealed;
        bool claimed;
        bool refunded;
    }

    address public immutable portal;
    address public immutable creator;
    Config public config;

    mapping(address => Participant) public participants;
    address[] public participantList;
    uint256 public totalRevealed;
    uint256 public revealCount;
    bytes32 public queueSeed; // public hash chain over reveals (claim order only)

    bool public launched;
    bool public refundEnabled;
    address public token;
    uint256 public reserve; // tokens held for pro-rata claims
    uint256 public poolQuoteUsed;
    uint256 public penaltiesAccrued;
    bool private _distributionReceived;
    uint256 private _lock = 1;

    event Committed(address indexed buyer, bytes32 commitment);
    event Revealed(address indexed buyer, uint256 amount);
    event Launched(address indexed token, uint256 poolQuote, uint256 poolToken, uint256 reserve);
    event RefundsEnabled(uint256 totalRevealed, uint256 targetRaise);
    event Claimed(address indexed buyer, uint256 tokenAmount, uint256 bnbAmount);
    event Refunded(address indexed buyer, uint256 bnbAmount, bool wasRevealed);
    event PenaltiesWithdrawn(address indexed creator, uint256 amount);

    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address portal_, address creator_, Config memory cfg) {
        require(portal_ != address(0) && creator_ != address(0), "zero addr");
        require(cfg.totalSupply > 0, "supply");
        require(cfg.poolTokenRatioBps > 0 && cfg.poolTokenRatioBps < 10000, "ratio");
        require(cfg.targetRaise > 0 && cfg.ticketCap > 0, "raise/cap");
        require(cfg.commitDeadline > block.timestamp, "commit deadline past");
        require(cfg.revealDeadline > cfg.commitDeadline, "reveal <= commit");
        require(cfg.buyTaxBps <= 1000 && cfg.sellTaxBps <= 1000, "tax > 1000bps");
        require(cfg.poolQuoteBps > 0 && cfg.poolQuoteBps <= 10000, "poolQuoteBps");
        require(cfg.unrevealedPenaltyBps <= 10000, "penaltyBps");
        uint256 reserveAmt = cfg.totalSupply - (cfg.totalSupply * cfg.poolTokenRatioBps) / 10000;
        require(reserveAmt <= type(uint128).max, "reserve > uint128");
        portal = portal_;
        creator = creator_;
        config = cfg;
        queueSeed = keccak256(abi.encode(address(this), cfg.name, cfg.symbol));
    }

    // ------------------------------------------------------------- phases
    function phase() external view returns (string memory) {
        if (launched) return "launched";
        if (refundEnabled) return "refund";
        if (block.timestamp < config.commitDeadline) return "commit";
        if (block.timestamp < config.revealDeadline) return "reveal";
        return "awaiting-finalize";
    }

    function poolTokenAmount() public view returns (uint256) {
        return (config.totalSupply * config.poolTokenRatioBps) / 10000;
    }

    function reserveAmount() public view returns (uint256) {
        return config.totalSupply - poolTokenAmount();
    }

    // ------------------------------------------------------------- commit
    /// @notice Deposit exactly ticketCap with a hidden amount.
    ///         commitment = keccak256(abi.encode(msg.sender, amount, secret)),
    ///         0 < amount <= ticketCap. One commit per address (anti-spam:
    ///         splitting across addresses gains nothing under pro-rata).
    function commit(bytes32 commitment) external payable {
        require(block.timestamp < config.commitDeadline, "commit closed");
        require(msg.value == config.ticketCap, "deposit must equal ticketCap");
        require(commitment != bytes32(0), "empty commitment");
        Participant storage p = participants[msg.sender];
        require(p.commitment == bytes32(0), "already committed");
        p.commitment = commitment;
        participantList.push(msg.sender);
        emit Committed(msg.sender, commitment);
    }

    // ------------------------------------------------------------- reveal
    function reveal(uint256 amount, bytes32 secret) external nonReentrant {
        require(block.timestamp >= config.commitDeadline, "reveal not open");
        require(block.timestamp < config.revealDeadline, "reveal closed");
        Participant storage p = participants[msg.sender];
        require(p.commitment != bytes32(0), "no commit");
        require(!p.revealed, "already revealed");
        require(amount > 0 && amount <= config.ticketCap, "amount out of range");
        require(
            keccak256(abi.encode(msg.sender, amount, secret)) == p.commitment,
            "commitment mismatch"
        );
        p.revealed = true;
        p.revealedAmount = amount;
        totalRevealed += amount;
        revealCount += 1;
        queueSeed = keccak256(abi.encode(queueSeed, msg.sender, amount));
        emit Revealed(msg.sender, amount);
        uint256 excess = config.ticketCap - amount;
        if (excess > 0) {
            (bool ok, ) = msg.sender.call{value: excess}("");
            require(ok, "excess refund failed");
        }
    }

    /// @notice Cosmetic claim ordering from the public queue seed.
    ///         Lower = earlier in the queue. Has no economic effect.
    function claimPriority(address buyer) external view returns (uint256) {
        return uint256(keccak256(abi.encode(queueSeed, buyer)));
    }

    /// @notice Pro-rata token allocation for a revealed participant.
    function allocationOf(address buyer) public view returns (uint256) {
        Participant storage p = participants[buyer];
        if (!p.revealed || totalRevealed == 0) return 0;
        return (p.revealedAmount * reserveAmount()) / totalRevealed;
    }

    // ------------------------------------------------------------- launch
    /// @notice Permissionless finalize. `salt` must be mined so the Portal's
    ///         CREATE2 token address ends in 7777 (Flap requirement).
    function finalizeLaunch(bytes32 salt) external nonReentrant {
        require(!launched && !refundEnabled, "already finalized");
        require(block.timestamp >= config.revealDeadline, "reveal still open");
        require(totalRevealed >= config.targetRaise, "target not met: use enableRefunds");

        uint256 poolQuote = (totalRevealed * config.poolQuoteBps) / 10000;
        uint256 poolToken = poolTokenAmount();
        uint256 reserveAmt = reserveAmount();

        FeeConfig[] memory fees = new FeeConfig[](2);
        fees[0] = FeeConfig({feeType: 2, bps: 7000, configData: ""}); // LP_BPS
        fees[1] = FeeConfig({feeType: 1, bps: 3000, configData: ""}); // DEFLATION

        CreateTaxTokenParams memory params = CreateTaxTokenParams({
            name: config.name,
            symbol: config.symbol,
            meta: config.meta,
            totalSupply: config.totalSupply,
            salt: salt,
            quoteToken: address(0),
            dexId: 0,
            poolQuote: poolQuote,
            poolToken: poolToken,
            buyTaxRate: config.buyTaxBps,
            sellTaxRate: config.sellTaxBps,
            taxDuration: config.taxDuration,
            antiFarmerDuration: config.antiFarmerDuration,
            feeConfigs: fees,
            antiSniperMode: 0, // commit-reveal is the anti-sniper mechanism
            exemptWindow: 0,
            exemptAddrs: new address[](0),
            creatorBuyQuote: 0,
            extensionID: 0,
            extensionData: "",
            commissionReceiver: config.commissionReceiver
        });
        Distribution memory dist = Distribution({
            target: 1, // EXPLICIT
            strategy: address(this),
            amount: uint128(reserveAmt),
            configData: ""
        });
        CreatorBuyParams memory buy = CreatorBuyParams({minOutputAmount: 0, permitData: ""});

        launched = true;
        poolQuoteUsed = poolQuote;
        reserve = reserveAmt;
        // Portal approves us `reserveAmt` and calls initializeDistribution
        // during this call; msg.value = poolQuote + creatorBuyQuote(0).
        token = IPortal(portal).launchTaxTokenV2{value: poolQuote}(params, dist, buy);
        require(token != address(0), "portal returned zero token");
        require(_distributionReceived, "distribution not received");
        emit Launched(token, poolQuote, poolToken, reserveAmt);
    }

    /// @notice IStrategy hook: pull the EXPLICIT distribution from Portal.
    function initializeDistribution(
        address token_,
        uint256 amount,
        bytes calldata,
        bytes32
    ) external override {
        require(msg.sender == portal, "only portal");
        require(!_distributionReceived, "distribution already received");
        _distributionReceived = true;
        require(
            IERC20Minimal(token_).transferFrom(msg.sender, address(this), amount),
            "distribution transfer failed"
        );
    }

    // ------------------------------------------------------------- claim
    /// @notice Claim pro-rata tokens plus any BNB not seeded into the pool
    ///         (when poolQuoteBps < 10000), also pro-rata.
    function claim() external nonReentrant {
        require(launched, "not launched");
        Participant storage p = participants[msg.sender];
        require(p.revealed, "not revealed");
        require(!p.claimed, "already claimed");
        p.claimed = true;
        uint256 tokenAmount = (p.revealedAmount * reserve) / totalRevealed;
        uint256 leftover = totalRevealed - poolQuoteUsed;
        uint256 bnbAmount = (p.revealedAmount * leftover) / totalRevealed;
        require(IERC20Minimal(token).transfer(msg.sender, tokenAmount), "token transfer failed");
        if (bnbAmount > 0) {
            (bool ok, ) = msg.sender.call{value: bnbAmount}("");
            require(ok, "bnb refund failed");
        }
        emit Claimed(msg.sender, tokenAmount, bnbAmount);
    }

    // ------------------------------------------------------------- refunds
    function enableRefunds() external {
        require(!launched && !refundEnabled, "already finalized");
        require(block.timestamp >= config.revealDeadline, "reveal still open");
        require(totalRevealed < config.targetRaise, "target met: launch instead");
        refundEnabled = true;
        emit RefundsEnabled(totalRevealed, config.targetRaise);
    }

    /// @notice Refund path for both outcomes:
    ///         - target missed: revealed get `amount` back in full;
    ///           unrevealed get ticketCap minus penalty.
    ///         - launched: only unrevealed commits refund here (minus
    ///           penalty); revealed participants use claim().
    function claimRefund() external nonReentrant {
        require(launched || refundEnabled, "not finalized");
        Participant storage p = participants[msg.sender];
        require(p.commitment != bytes32(0), "no commit");
        require(!p.refunded, "already refunded");
        require(!(launched && p.revealed), "revealed: use claim");
        p.refunded = true;
        uint256 amount;
        if (p.revealed) {
            amount = p.revealedAmount;
        } else {
            uint256 penalty = (config.ticketCap * config.unrevealedPenaltyBps) / 10000;
            penaltiesAccrued += penalty;
            amount = config.ticketCap - penalty;
        }
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "refund failed");
        emit Refunded(msg.sender, amount, p.revealed);
    }

    function withdrawPenalties() external nonReentrant {
        require(msg.sender == creator, "only creator");
        require(launched || refundEnabled, "not finalized");
        uint256 amount = penaltiesAccrued;
        require(amount > 0, "no penalties");
        penaltiesAccrued = 0;
        (bool ok, ) = creator.call{value: amount}("");
        require(ok, "withdraw failed");
        emit PenaltiesWithdrawn(creator, amount);
    }

    // ------------------------------------------------------------- Flap UI
    function description() external view override returns (string memory) {
        return string.concat(
            '{"v":1,"name":"', config.name,
            '","symbol":"', config.symbol,
            '","quoteToken":"0x0000000000000000000000000000000000000000',
            '","targetRaise":"', _toString(config.targetRaise),
            '","poolTokenRatio":"', _toString(config.poolTokenRatioBps),
            '","titleZh":"', config.titleZh,
            '","titleEn":"', config.titleEn,
            '","summaryZh":"', config.summaryZh,
            '","summaryEn":"', config.summaryEn,
            '"}'
        );
    }

    function participantCount() external view returns (uint256) {
        return participantList.length;
    }

    function _toString(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        uint256 digits;
        uint256 tmp = value;
        while (tmp > 0) {
            digits++;
            tmp /= 10;
        }
        bytes memory buf = new bytes(digits);
        while (value > 0) {
            buf[--digits] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        return string(buf);
    }
}
