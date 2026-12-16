# SignalX Private Launch

**Live:** https://sxlaunch.vercel.app (also https://signalx-private-launch.vercel.app)
**Code:** https://github.com/Bombitcrypto/signalx-private-launch

| Contract (BSC Testnet, chain 97) | Address |
| --- | --- |
| PrivateLauncherFactory | [`0xe7b6981EC51B9246df89048464895A1cC7C26308`](https://testnet.bscscan.com/address/0xe7b6981EC51B9246df89048464895A1cC7C26308) |
| Demo PrivateLauncher (SXP) | [`0x3a6d754b67895756C28F21750ba8bfbf1628C863`](https://testnet.bscscan.com/address/0x3a6d754b67895756C28F21750ba8bfbf1628C863) |
| Flap Portal | `0x000042108465206185A077Edc3F3fd2b49060000` |

Contracts: Hardhat test suite **9/9 passing** (`npm run test:contracts`).
Deployment record: `scripts/deployments-testnet.json`.

Commit–reveal private launchpad on **Flap Pool Launch** (BNB Chain), BNB Privacy
Hackathon — Flap track. Buyers commit `keccak256(abi.encode(buyer, amount, secret))`
plus a uniform ticket deposit, so amount and intent stay hidden until reveal;
allocation is pro-rata over the whole window (arrival order buys no advantage),
then the token launches into a DEX pool through the Flap Portal
`0x000042108465206185A077Edc3F3fd2b49060000` and buyers claim tokens + refund.

Vite + TypeScript, SignalX V4 black/gold workspace (sidebar, orb canvas, BNB
cursor, session strip, lab panels). No CDN — `viem` is bundled locally.

```bash
npm install
npm run dev      # http://localhost:5174
npm run build    # tsc --noEmit && vite build  -> dist/
```

## Real vs simulation (also labelled in the UI)

**Real**
- BSC Testnet (chain 97) JSON-RPC reads: block height poll (6s), `eth_chainId`,
  Flap Portal `eth_getCode` bytecode check, `eth_getBalance` for any address.
  Primary `bsc-testnet-rpc.publicnode.com`, fallback
  `data-seed-prebsc-2-s1.bnbchain.org:8545`. RPC errors are shown as-is.
- Commitment hashing in-browser (viem): secret phrase → `keccak256(UTF-8)` as
  bytes32, or paste raw `0x` + 64 hex. Verified against manual ABI encoding.
- Injected wallet connect is read-only (address + chain). The page never signs
  and never sends a transaction.

**Simulation (labelled `SIMULATION`, assumptions stated on-page)**
- Launch lifecycle round: anonymous commits (truncated hashes only, amounts
  hidden), reveal, pro-rata allocation with oversubscription refund.
- Anti-sniper comparison: constant-product public pool vs pro-rata private
  launch, recomputed live from editable assumptions. A model, not market data.

## Honest limits

- Privacy is pre-reveal amount/intent hiding — the committing wallet address is
  public, and amounts become public at reveal.
- Flap Pool Launch is beta: a mainnet factory needs Flap audit/enable. Testnet first.
- The testnet factory is deployed and pre-configured in the Wallet & factory
  panel, but this frontend is read-only: it never signs and never sends a
  transaction. Creating a launcher today goes through the factory contract
  (`createLauncherDirect`, testnet-only) until the signing flow is wired in.

Contracts and tests live in `contracts/` and `test/` — see `contracts/README.md`
for the mechanism, the Flap interface notes, and the mainnet audit checklist.
