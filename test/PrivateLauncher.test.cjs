const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const CONFIG_TYPE =
  "tuple(string,string,string,uint256,uint16,uint256,uint256,uint64,uint64,uint16,uint16,uint32,uint32,uint16,uint16,address,string,string,string,string)";

function encodeConfig(cfg) {
  return ethers.AbiCoder.defaultAbiCoder().encode([CONFIG_TYPE], [cfg]);
}

function commitmentFor(buyer, amount, secret) {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256", "bytes32"], [buyer, amount, secret])
  );
}

const SECRET = (n) => ethers.keccak256(ethers.toUtf8Bytes("secret-" + n));

describe("PrivateLauncher (commit-reveal fair launch on Flap Portal)", function () {
  let portal, factory, creator, alice, bob, carol, dave;
  const TICKET = ethers.parseEther("1"); // fixed commit deposit
  const SUPPLY = ethers.parseEther("1000000");

  async function makeConfig(overrides = {}) {
    const now = await time.latest();
    const cfg = [
      "SignalX Private", "SXP", "ipfs://meta", SUPPLY,
      5000, // poolTokenRatioBps: 50% to pool, 50% reserve
      ethers.parseEther("1.5"), // targetRaise
      TICKET,
      now + 3600, // commitDeadline
      now + 7200, // revealDeadline
      300, 300, // buy/sell tax bps
      86400, 3600, // taxDuration, antiFarmerDuration
      10000, // poolQuoteBps: all revealed BNB seeds the pool
      500, // unrevealedPenaltyBps: 5%
      creator.address,
      "SignalX 私密发射", "SignalX Private Launch",
      "承诺-揭示公平发射", "Commit-reveal fair launch",
    ];
    for (const [i, v] of Object.entries(overrides)) cfg[Number(i)] = v;
    return cfg;
  }

  async function deployLauncher(overrides) {
    const cfg = await makeConfig(overrides);
    const tx = await factory.connect(creator).createLauncherDirect(encodeConfig(cfg));
    const receipt = await tx.wait();
    const addr = await factory.launchers((await factory.launcherCount()) - 1n);
    const launcher = await ethers.getContractAt("PrivateLauncher", addr);
    return { launcher, cfg, receipt };
  }

  beforeEach(async function () {
    [creator, alice, bob, carol, dave] = await ethers.getSigners();
    portal = await (await ethers.getContractFactory("MockPortal")).deploy();
    factory = await (await ethers.getContractFactory("PrivateLauncherFactory")).deploy(
      await portal.getAddress()
    );
  });

  it("factory: spec version, schema, portal-only guard", async function () {
    expect(await factory.factorySpecVersion()).to.equal("lf-v1");
    const schema = await factory.launcherDataSchema();
    expect(schema).to.include("ticketCap").and.to.include("targetRaise");
    const cfg = await makeConfig();
    // Direct call to newLauncher (not via Portal) must revert.
    await expect(factory.connect(alice).newLauncher(alice.address, encodeConfig(cfg)))
      .to.be.revertedWith("only portal");
    // Via Portal it works and registers the launcher.
    await portal.connect(alice).newLauncher(await factory.getAddress(), encodeConfig(cfg));
    expect(await factory.launcherCount()).to.equal(1n);
    const addr = await factory.launchers(0);
    expect(await factory.isLauncher(addr)).to.equal(true);
    const launcher = await ethers.getContractAt("PrivateLauncher", addr);
    expect(await launcher.creator()).to.equal(alice.address);
  });

  it("description() returns Flap JSON v1 with string values", async function () {
    const { launcher } = await deployLauncher();
    const parsed = JSON.parse(await launcher.description());
    expect(parsed.v).to.equal(1);
    expect(parsed.name).to.equal("SignalX Private");
    expect(parsed.symbol).to.equal("SXP");
    expect(parsed.quoteToken).to.equal(ethers.ZeroAddress);
    expect(parsed.targetRaise).to.equal(ethers.parseEther("1.5").toString());
    expect(parsed.poolTokenRatio).to.equal("5000");
    expect(parsed.titleEn).to.equal("SignalX Private Launch");
    for (const k of ["name", "symbol", "quoteToken", "targetRaise", "poolTokenRatio", "titleZh", "titleEn", "summaryZh", "summaryEn"]) {
      expect(parsed[k], k).to.be.a("string");
    }
  });

  it("commit hides the amount: identical deposits, hash only on-chain", async function () {
    const { launcher } = await deployLauncher();
    const small = commitmentFor(alice.address, ethers.parseEther("0.1"), SECRET(1));
    const big = commitmentFor(bob.address, ethers.parseEther("1"), SECRET(2));
    // Both deposit exactly ticketCap regardless of intended amount.
    await expect(launcher.connect(alice).commit(small, { value: TICKET }))
      .to.emit(launcher, "Committed").withArgs(alice.address, small);
    await launcher.connect(bob).commit(big, { value: TICKET });
    expect(await ethers.provider.getBalance(await launcher.getAddress())).to.equal(TICKET * 2n);
    // Nothing on-chain reveals intended amounts before reveal.
    const pa = await launcher.participants(alice.address);
    expect(pa.revealedAmount).to.equal(0n);
    expect(await launcher.totalRevealed()).to.equal(0n);
    // Wrong deposit and double commit revert.
    await expect(launcher.connect(carol).commit(small, { value: TICKET / 2n }))
      .to.be.revertedWith("deposit must equal ticketCap");
    await expect(launcher.connect(alice).commit(big, { value: TICKET }))
      .to.be.revertedWith("already committed");
  });

  it("reveal: wrong secret reverts, correct reveal refunds excess immediately", async function () {
    const { launcher, cfg } = await deployLauncher();
    const amount = ethers.parseEther("0.4");
    await launcher.connect(alice).commit(commitmentFor(alice.address, amount, SECRET(1)), { value: TICKET });
    await time.increaseTo(cfg[7]); // commitDeadline
    await expect(launcher.connect(alice).reveal(amount, SECRET(99)))
      .to.be.revertedWith("commitment mismatch");
    await expect(launcher.connect(alice).reveal(ethers.parseEther("0.5"), SECRET(1)))
      .to.be.revertedWith("commitment mismatch");
    // Excess 0.6 BNB comes straight back.
    await expect(launcher.connect(alice).reveal(amount, SECRET(1)))
      .to.changeEtherBalances([alice, launcher], [ethers.parseEther("0.6"), -ethers.parseEther("0.6")]);
    expect(await launcher.totalRevealed()).to.equal(amount);
    await expect(launcher.connect(alice).reveal(amount, SECRET(1)))
      .to.be.revertedWith("already revealed");
  });

  it("full flow: launch via Portal, pro-rata claim, double claim reverts", async function () {
    const { launcher, cfg } = await deployLauncher();
    const aAmt = ethers.parseEther("0.5");
    const bAmt = ethers.parseEther("1");
    const cAmt = ethers.parseEther("0.5"); // carol never reveals
    await launcher.connect(alice).commit(commitmentFor(alice.address, aAmt, SECRET(1)), { value: TICKET });
    await launcher.connect(bob).commit(commitmentFor(bob.address, bAmt, SECRET(2)), { value: TICKET });
    await launcher.connect(carol).commit(commitmentFor(carol.address, cAmt, SECRET(3)), { value: TICKET });

    await time.increaseTo(cfg[7]);
    await launcher.connect(alice).reveal(aAmt, SECRET(1));
    await launcher.connect(bob).reveal(bAmt, SECRET(2));
    // totalRevealed = 1.5 = targetRaise exactly.
    await time.increaseTo(cfg[8]);

    const salt = ethers.keccak256(ethers.toUtf8Bytes("salt"));
    await expect(launcher.connect(dave).finalizeLaunch(salt)) // permissionless
      .to.emit(launcher, "Launched");
    expect(await launcher.phase()).to.equal("launched");

    // Portal recorded: poolQuote = 1.5 BNB, poolToken = 50% supply, fees 70/30.
    const rec = await portal.launches(0);
    expect(rec.poolQuote).to.equal(ethers.parseEther("1.5"));
    expect(rec.poolToken).to.equal(SUPPLY / 2n);
    expect(rec.feeBpsTotal).to.equal(10000n);
    expect(rec.buyTaxRate).to.equal(300n);

    const token = await ethers.getContractAt("MockTaxToken", await launcher.token());
    // Reserve (50% supply) sits in the launcher via EXPLICIT distribution.
    expect(await token.balanceOf(await launcher.getAddress())).to.equal(SUPPLY / 2n);

    // Pro-rata: alice 0.5/1.5 = 1/3 of reserve, bob 2/3.
    await launcher.connect(alice).claim();
    await launcher.connect(bob).claim();
    expect(await token.balanceOf(alice.address)).to.equal(SUPPLY / 6n);
    expect(await token.balanceOf(bob.address)).to.equal(SUPPLY / 3n);
    await expect(launcher.connect(alice).claim()).to.be.revertedWith("already claimed");
    await expect(launcher.connect(carol).claim()).to.be.revertedWith("not revealed");

    // Carol (unrevealed) refunds ticketCap minus 5% penalty; creator sweeps it.
    await expect(launcher.connect(carol).claimRefund())
      .to.changeEtherBalance(carol, ethers.parseEther("0.95"));
    await expect(launcher.connect(creator).withdrawPenalties())
      .to.changeEtherBalance(creator, ethers.parseEther("0.05"));
  });

  it("anti-sniper: commit/reveal order does not change allocation", async function () {
    // Two identical launches; in #1 alice is first, in #2 bob is first.
    // Equal amounts must yield equal allocations in both.
    async function run(first, second) {
      const { launcher, cfg } = await deployLauncher({ 5: ethers.parseEther("1") });
      const amt = ethers.parseEther("0.5");
      await launcher.connect(first).commit(commitmentFor(first.address, amt, SECRET(1)), { value: TICKET });
      await launcher.connect(second).commit(commitmentFor(second.address, amt, SECRET(2)), { value: TICKET });
      await time.increaseTo(cfg[7]);
      await launcher.connect(first).reveal(amt, SECRET(1));
      await launcher.connect(second).reveal(amt, SECRET(2));
      await time.increaseTo(cfg[8]);
      await launcher.finalizeLaunch(ethers.ZeroHash);
      return {
        firstAlloc: await launcher.allocationOf(first.address),
        secondAlloc: await launcher.allocationOf(second.address),
      };
    }
    const r1 = await run(alice, bob);
    const r2 = await run(bob, alice);
    expect(r1.firstAlloc).to.equal(r1.secondAlloc);
    expect(r2.firstAlloc).to.equal(r2.secondAlloc);
    expect(r1.firstAlloc).to.equal(r2.firstAlloc); // same price/share either order
    expect(r1.firstAlloc).to.equal(SUPPLY / 4n); // half of the 50% reserve
  });

  it("missed target: launch reverts, everyone refunds (unrevealed minus penalty)", async function () {
    const { launcher, cfg } = await deployLauncher({ 5: ethers.parseEther("5") });
    const aAmt = ethers.parseEther("0.8");
    await launcher.connect(alice).commit(commitmentFor(alice.address, aAmt, SECRET(1)), { value: TICKET });
    await launcher.connect(bob).commit(commitmentFor(bob.address, TICKET, SECRET(2)), { value: TICKET });
    await time.increaseTo(cfg[7]);
    await launcher.connect(alice).reveal(aAmt, SECRET(1)); // bob ghosts
    await time.increaseTo(cfg[8]);

    await expect(launcher.finalizeLaunch(ethers.ZeroHash))
      .to.be.revertedWith("target not met: use enableRefunds");
    await launcher.connect(dave).enableRefunds(); // permissionless
    expect(await launcher.phase()).to.equal("refund");

    await expect(launcher.connect(alice).claimRefund())
      .to.changeEtherBalance(alice, aAmt); // revealed: full amount back
    await expect(launcher.connect(bob).claimRefund())
      .to.changeEtherBalance(bob, ethers.parseEther("0.95")); // 5% penalty
    await expect(launcher.connect(alice).claimRefund()).to.be.revertedWith("already refunded");
  });

  it("phase guards: no early reveal/finalize, no late commit", async function () {
    const { launcher, cfg } = await deployLauncher();
    const amt = ethers.parseEther("1");
    await launcher.connect(alice).commit(commitmentFor(alice.address, amt, SECRET(1)), { value: TICKET });
    await expect(launcher.connect(alice).reveal(amt, SECRET(1)))
      .to.be.revertedWith("reveal not open");
    await expect(launcher.finalizeLaunch(ethers.ZeroHash))
      .to.be.revertedWith("reveal still open");
    await time.increaseTo(cfg[7]);
    await expect(launcher.connect(bob).commit(commitmentFor(bob.address, amt, SECRET(2)), { value: TICKET }))
      .to.be.revertedWith("commit closed");
  });

  it("poolQuoteBps < 10000: unseeded BNB returns pro-rata on claim", async function () {
    const { launcher, cfg } = await deployLauncher({
      5: ethers.parseEther("1"), // target
      13: 8000, // seed 80% of revealed, refund 20% pro-rata
    });
    const aAmt = ethers.parseEther("1");
    const bAmt = ethers.parseEther("1");
    await launcher.connect(alice).commit(commitmentFor(alice.address, aAmt, SECRET(1)), { value: TICKET });
    await launcher.connect(bob).commit(commitmentFor(bob.address, bAmt, SECRET(2)), { value: TICKET });
    await time.increaseTo(cfg[7]);
    await launcher.connect(alice).reveal(aAmt, SECRET(1));
    await launcher.connect(bob).reveal(bAmt, SECRET(2));
    await time.increaseTo(cfg[8]);
    await launcher.finalizeLaunch(ethers.ZeroHash);
    const rec = await portal.launches(0);
    expect(rec.poolQuote).to.equal(ethers.parseEther("1.6")); // 80% of 2
    // Each claims 0.2 BNB back (half of the 0.4 leftover).
    await expect(launcher.connect(alice).claim()).to.changeEtherBalance(alice, ethers.parseEther("0.2"));
  });
});
