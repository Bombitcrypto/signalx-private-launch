# SignalX Private Launch — Contracts

Commit-reveal fair launch for Flap Pool Launch (BNB Privacy Hackathon, Flap track).
The problem: a public launch book lets snipers see early demand and front-run the
pool open. Here, early demand is hidden until the book is closed.

## How it works

1. **Commit** — each participant deposits exactly `ticketCap` BNB plus
   `keccak256(abi.encode(buyer, amount, secret))` with `amount <= ticketCap`.
   Every deposit is identical and only a hash is on-chain, so neither the
   intended amount nor the allocation weight is visible. One commit per address
   (splitting across addresses gains nothing under pro-rata).
2. **Reveal** — after `commitDeadline`, participants reveal `amount + secret`;
   the excess `ticketCap - amount` is refunded immediately. Allocation weight =
   revealed amount. A public queue seed (hash chain over reveals) orders claims
   cosmetically only.
3. **Launch** — after `revealDeadline`, if `totalRevealed >= targetRaise`,
   anyone calls `finalizeLaunch(salt)`. The launcher calls
   `Portal.launchTaxTokenV2` once with `poolQuote = poolQuoteBps` share of the
   revealed BNB, `poolToken` per `poolTokenRatioBps`, fee configs
   LP_BPS 70% + DEFLATION 30%, and an EXPLICIT distribution of the remaining
   supply (reserve) back to itself as its own `IStrategy`.
4. **Claim** — contributors claim reserve tokens strictly pro-rata
   (`amount / totalRevealed`), plus any unseeded BNB pro-rata. Commit/reveal
   order has zero effect on price or share: everyone gets the opening price.
5. **Refund** — if the target is missed, revealed participants refund in full;
   never-revealed commits refund `ticketCap` minus `unrevealedPenaltyBps`
   (default 5%), which also applies after a successful launch to discourage
   ghost commits. Penalties are withdrawable by the creator.

## Files

- `PrivateLauncher.sol` — the launcher (commit/reveal/launch/claim/refund,
  `description()` JSON v1, `IStrategy.initializeDistribution`).
- `PrivateLauncherFactory.sol` — `ILauncherFactory` (`lf-v1`); `newLauncher`
  is Portal-only. `createLauncherDirect` is a **testnet/demo-only** path for
  use before Flap enables the factory and hard-reverts on chain 56.
- `interfaces/IFlap.sol` — minimal Portal/factory/strategy interfaces,
  hand-written from the public docs.flap.sh spec. No code was copied from
  Flap's example repo.
- `mocks/MockPortal.sol` — local Portal stand-in for tests (token creation,
  pool seeding, EXPLICIT distribution approve+notify).
- `../test/PrivateLauncher.test.cjs` — 9 Hardhat tests.
- `../scripts/deploy-testnet.cjs` — BSC Testnet deploy (factory + demo
  launcher); reads `PRIVATE_KEY` from env.

## Run

```bash
npm install
npm run test:contracts          # hardhat test
PRIVATE_KEY=... npm run deploy:testnet
```

## Honest limitations / mainnet audit checklist

- **Interfaces are re-declared from the documented spec, not Flap's official
  ABI.** Field order follows the docs; integer widths for `dexId`,
  `antiSniperMode`, `extensionID`, and the return value of `launchTaxTokenV2`
  (assumed: token address) must be confirmed against the official interface.
  For mainnet, replace `interfaces/IFlap.sol` with Flap's official interfaces
  and make the factory inherit Flap's `LauncherFactoryBase`, then go through
  Flap's audit/enable (beta) process. Until enabled, launchers created via
  `createLauncherDirect` may be rejected by the real Portal at launch time.
- **Salt mining**: `finalizeLaunch(salt)` requires a salt that makes the
  Portal's CREATE2 token address end in `7777`; the caller must mine it
  off-chain against the Portal's deployment scheme (not implemented here —
  the mock does not enforce the suffix).
- **Privacy scope**: commit hides amounts, not participation. Committer
  addresses and the count of commits are public, and amounts become public at
  reveal (by design — allocation must be verifiable). This is anti-sniper
  fairness, not anonymity of identity.
- **Liveness**: if a participant loses their secret, they cannot reveal and
  take the unrevealed-refund path minus penalty. If nobody calls
  `finalizeLaunch`/`enableRefunds`, funds wait — both are permissionless.
- Rounding dust from pro-rata division stays in the launcher.
- `upgradeVaultImplementation` only records the address; this launcher holds
  its reserve itself and uses no separate vault.
