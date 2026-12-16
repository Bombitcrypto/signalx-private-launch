// Deploy PrivateLauncherFactory + one demo launcher to BSC Testnet (chain 97).
// Usage: PRIVATE_KEY=<key> npx hardhat run scripts/deploy-testnet.cjs --network bscTestnet
// The key is read from the environment by hardhat.config.cjs; never hardcode it.
const { ethers } = require("hardhat");

const FLAP_PORTAL = "0x000042108465206185A077Edc3F3fd2b49060000"; // Flap Portal, BNB Chain + BSC Testnet
const CONFIG_TYPE =
  "tuple(string,string,string,uint256,uint16,uint256,uint256,uint64,uint64,uint16,uint16,uint32,uint32,uint16,uint16,address,string,string,string,string)";

async function main() {
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No signer: set PRIVATE_KEY in the environment");
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== 97n) throw new Error(`Expected BSC Testnet (97), got ${network.chainId}`);
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Deployer:", deployer.address);
  console.log("Balance:", ethers.formatEther(balance), "tBNB");
  if (balance === 0n) throw new Error("Deployer has no tBNB");

  const factory = await (
    await ethers.getContractFactory("PrivateLauncherFactory")
  ).deploy(FLAP_PORTAL);
  await factory.waitForDeployment();
  console.log("PrivateLauncherFactory:", await factory.getAddress());
  console.log("  tx:", factory.deploymentTransaction().hash);
  console.log("  factorySpecVersion:", await factory.factorySpecVersion());

  // Demo launcher via the testnet-only direct path (factory not yet enabled
  // by Flap). Commit window 1h, reveal window the following hour.
  const now = Math.floor(Date.now() / 1000);
  const cfg = [
    "SignalX Private", "SXP", "", ethers.parseEther("1000000"),
    5000, // 50% supply to pool, 50% reserve for contributors
    ethers.parseEther("0.02"), // targetRaise (tBNB)
    ethers.parseEther("0.01"), // ticketCap (tBNB)
    now + 3600, now + 7200,
    300, 300, 86400, 3600,
    10000, 500,
    deployer.address,
    "SignalX 私密发射", "SignalX Private Launch",
    "承诺-揭示公平发射，防狙击", "Commit-reveal fair launch, anti-sniper",
  ];
  const data = ethers.AbiCoder.defaultAbiCoder().encode([CONFIG_TYPE], [cfg]);
  const tx = await factory.createLauncherDirect(data);
  const receipt = await tx.wait();
  const launcherAddr = await factory.launchers((await factory.launcherCount()) - 1n);
  const launcher = await ethers.getContractAt("PrivateLauncher", launcherAddr);
  console.log("Demo PrivateLauncher:", launcherAddr);
  console.log("  tx:", receipt.hash);
  console.log("  phase:", await launcher.phase());
  console.log("  description():", await launcher.description());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
