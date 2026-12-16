import './style.css';
import { initVisuals } from './visual';
import {
  encodeAbiParameters,
  formatEther,
  isAddress,
  keccak256,
  parseEther,
  toBytes,
  type Hex,
} from 'viem';

// SignalX Private Launch — frontend.
// REAL: BSC Testnet JSON-RPC reads (block, Portal eth_getCode, balances),
// commitment hashing in-browser, injected-wallet address/chain read.
// SIMULATION (labelled in UI): launch lifecycle round + anti-sniper model.
// This page never signs and never sends a transaction.

const PORTAL = '0x000042108465206185A077Edc3F3fd2b49060000';
// Deployed on BSC Testnet (chain 97) 2026-12-16 — see scripts/deployments-testnet.json
const FACTORY_TESTNET = '0xe7b6981EC51B9246df89048464895A1cC7C26308';
const DEMO_LAUNCHER_TESTNET = '0x3a6d754b67895756C28F21750ba8bfbf1628C863';
const RPCS = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
];
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (n: number, d = 2) =>
  n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');
const truncHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// ------------------------------------------------------------------ log/counts
const counts = { poll: 0, hash: 0, sim: 0, reveal: 0 };
function bump(key: keyof typeof counts, by = 1) {
  counts[key] += by;
  const el = { poll: 'countPoll', hash: 'countHash', sim: 'countSim', reveal: 'countReveal' }[key];
  $(el).textContent = pad(counts[key]);
}
function log(tag: string, msg: string) {
  const row = document.createElement('div');
  row.className = 'log-row';
  row.innerHTML = `<time>${new Date().toLocaleTimeString('en-GB', { hour12: false })}</time><span class="tag">${esc(tag)}</span><span>${esc(msg)}</span>`;
  const box = $('log');
  box.prepend(row);
  while (box.children.length > 60) box.lastChild?.remove();
}
$('clearLog').addEventListener('click', () => ($('log').innerHTML = ''));

// ------------------------------------------------------------------ JSON-RPC
let rpcIdx = 0;
async function rpc<T = string>(method: string, params: unknown[]): Promise<T> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < RPCS.length; attempt++) {
    const url = RPCS[(rpcIdx + attempt) % RPCS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      const json = (await res.json()) as { result?: T; error?: { message?: string } };
      if (json.error) throw new Error(json.error.message ?? 'RPC error');
      if (json.result === undefined) throw new Error('empty RPC result');
      if (attempt > 0) {
        rpcIdx = (rpcIdx + attempt) % RPCS.length;
        log('RPC', `Primary endpoint failed; fell back to ${new URL(url).host}.`);
      }
      $('rpcEndpoint').textContent = new URL(url).host;
      return json.result;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

let pollCount = 0;
async function pollChain() {
  const t0 = performance.now();
  try {
    const [blockHex, chainHex] = await Promise.all([
      rpc<string>('eth_blockNumber', []),
      rpc<string>('eth_chainId', []),
    ]);
    const block = parseInt(blockHex, 16);
    const chain = parseInt(chainHex, 16);
    const ms = Math.round(performance.now() - t0);
    $('blockHeight').textContent = `#${fmtInt(block)}`;
    $('blockHeight').classList.remove('pending');
    $('blockMeta').textContent = `BSC Testnet · ${ms} ms round-trip · polls every 6s`;
    $('chainValue').textContent = chain === 97 ? '97 · BSC Testnet' : String(chain);
    $('chainValue').classList.remove('pending');
    $('chainMeta').textContent = chain === 97 ? 'expected chain for this lab' : 'unexpected chain id';
    $('topStatus').textContent = `Testnet #${fmtInt(block)}`;
    $('sideStatus').textContent = `BSC Testnet live · #${fmtInt(block)}`;
    $('sideDot').classList.add('good');
    $('topDot').classList.add('good');
    bump('poll');
    if (pollCount > 0 && pollCount % 10 === 0) await checkPortal();
    pollCount++;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    $('blockHeight').textContent = 'RPC unreachable';
    $('blockMeta').textContent = msg;
    $('topStatus').textContent = 'Testnet RPC error';
    $('sideStatus').textContent = 'Testnet RPC error';
    $('sideDot').classList.remove('good');
    $('topDot').classList.remove('good');
    $('liveNote').textContent = `RPC error (shown as-is, not simulated): ${msg}. Retrying every 6s with fallback endpoint.`;
    log('RPC', `Poll failed: ${msg}`);
  }
}

async function checkPortal() {
  try {
    const code = await rpc<string>('eth_getCode', [PORTAL, 'latest']);
    const bytes = code && code !== '0x' ? (code.length - 2) / 2 : 0;
    if (bytes > 0) {
      $('portalCode').textContent = `Contract live · ${fmtInt(bytes)} bytes`;
      $('portalMeta').textContent = `${PORTAL.slice(0, 10)}…${PORTAL.slice(-5)} · bytecode present on testnet`;
      $('routeDot').classList.add('good');
      log('LIVE', `Flap Portal eth_getCode: ${fmtInt(bytes)} bytes of bytecode at ${truncHash(PORTAL)} on BSC Testnet.`);
    } else {
      $('portalCode').textContent = 'No code at Portal address';
      $('portalMeta').textContent = 'eth_getCode returned 0x — reported as-is';
      log('LIVE', 'Flap Portal eth_getCode returned empty code on BSC Testnet.');
    }
    $('portalCode').classList.remove('pending');
  } catch (err) {
    $('portalCode').textContent = 'Check failed';
    $('portalMeta').textContent = err instanceof Error ? err.message : String(err);
  }
}

$('balBtn').addEventListener('click', async () => {
  const addr = ($('balAddress') as HTMLInputElement).value.trim();
  if (!isAddress(addr)) {
    $('balValue').textContent = 'Invalid address';
    $('balMeta').textContent = 'expected 0x + 40 hex characters';
    return;
  }
  $('balValue').textContent = 'Reading…';
  try {
    const wei = await rpc<string>('eth_getBalance', [addr, 'latest']);
    const bnb = Number(formatEther(BigInt(wei)));
    $('balValue').textContent = `${fmt(bnb, 6)} tBNB`;
    $('balValue').classList.remove('pending');
    $('balMeta').textContent = `${addr.slice(0, 8)}…${addr.slice(-6)} · live testnet balance`;
    log('LIVE', `eth_getBalance ${truncHash(addr)} = ${fmt(bnb, 6)} tBNB.`);
  } catch (err) {
    $('balValue').textContent = 'Read failed';
    $('balMeta').textContent = err instanceof Error ? err.message : String(err);
    log('RPC', `Balance read failed: ${$('balMeta').textContent}`);
  }
});

// ------------------------------------------------------------------ commitment
function secretToBytes32(secret: string): Hex {
  const s = secret.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase() as Hex;
  return keccak256(toBytes(s));
}
function commitment(buyer: string, amountBnb: string, secret: string): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }],
      [buyer as Hex, parseEther(amountBnb), secretToBytes32(secret)],
    ),
  );
}

let currentHash: Hex | null = null;
function computeCommit() {
  const buyer = ($('buyer') as HTMLInputElement).value.trim();
  const amount = ($('amount') as HTMLInputElement).value.trim();
  const ticket = ($('ticket') as HTMLInputElement).value.trim();
  const secret = ($('secret') as HTMLInputElement).value;
  const note = $('commitNote');
  currentHash = null;
  if (!isAddress(buyer)) {
    $('hashOut').textContent = 'enter a valid buyer address (0x + 40 hex)…';
    return;
  }
  if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) {
    $('hashOut').textContent = 'enter a positive amount in BNB…';
    return;
  }
  if (!secret) {
    $('hashOut').textContent = 'enter or generate a secret…';
    note.textContent = 'The secret is what makes the hash unguessable — a weak secret lets anyone brute-force your amount.';
    return;
  }
  try {
    currentHash = commitment(buyer, amount, secret);
    $('hashOut').textContent = currentHash;
    $('chainSees').textContent = `hash + ${ticket || '?'} BNB ticket`;
    $('chainSeesMeta').textContent = 'identical shape for every buyer';
    $('hiddenSees').textContent = `${amount} BNB · intent`;
    note.textContent =
      'keccak256(abi.encode(buyer, amountWei, secretBytes32)) computed locally. ' +
      (/^0x[0-9a-fA-F]{64}$/.test(secret.trim())
        ? 'Secret used as raw bytes32.'
        : 'Secret phrase hashed to bytes32 via keccak256(UTF-8).') +
      ' Lose the secret and this commit can never be revealed.';
    bump('hash');
  } catch (err) {
    $('hashOut').textContent = `hash failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
['buyer', 'amount', 'ticket', 'secret'].forEach((id) =>
  $(id).addEventListener('input', computeCommit),
);
$('genSecret').addEventListener('click', () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  ($('secret') as HTMLInputElement).value =
    '0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  computeCommit();
  log('HASH', 'Generated a random 32-byte secret locally (never leaves this tab).');
});
$('copyHash').addEventListener('click', async () => {
  if (!currentHash) return;
  try {
    await navigator.clipboard.writeText(currentHash);
    $('commitNote').textContent = 'Commitment hash copied.';
  } catch {
    $('commitNote').textContent = 'Clipboard blocked by the browser — copy the hash manually.';
  }
});

// ------------------------------------------------------------------ simulation
interface SimCommit {
  hash: Hex;
  amount: number; // simulated BNB, hidden until reveal
  mine: boolean;
  revealed: boolean;
  share?: number;
  tokens?: number;
  refund?: number;
}
let sim: SimCommit[] = [];
let phase: 'commit' | 'revealed' | 'allocated' = 'commit';

const simNum = (id: string, fallback: number) => {
  const v = Number(($('' + id) as HTMLInputElement).value);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const randHex = (n: number) =>
  '0x' + [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

function addSimCommit(amount?: number, mine = false, knownHash?: Hex) {
  if (phase !== 'commit') {
    log('SIM', 'Commit window is closed in this round — reset to start a new one.');
    return;
  }
  const amt = amount ?? Math.round((0.2 + Math.pow(Math.random(), 1.6) * 3.8) * 100) / 100;
  const hash =
    knownHash ?? commitment(randHex(20), String(amt), randHex(32));
  sim.push({ hash, amount: amt, mine, revealed: false });
  bump('sim');
  renderSim();
}

function renderSim() {
  const cap = simNum('simCap', 20);
  const tokens = simNum('simTokens', 100_000_000);
  const ticket = simNum('simTicket', 0.1);
  $('simPhase').textContent =
    phase === 'commit' ? 'COMMIT OPEN' : phase === 'revealed' ? 'REVEALED' : 'ALLOCATED · CLAIM';
  $('simPhaseMeta').textContent =
    phase === 'commit'
      ? 'amounts hidden · hashes only'
      : phase === 'revealed'
        ? 'amounts public · awaiting allocation'
        : 'pro-rata tokens + refunds ready to claim';
  ($('simReveal') as HTMLButtonElement).disabled = !(phase === 'commit' && sim.length > 0);
  ($('simAllocate') as HTMLButtonElement).disabled = phase !== 'revealed';
  ($('simAdd') as HTMLButtonElement).disabled = phase !== 'commit';
  ($('simAdd10') as HTMLButtonElement).disabled = phase !== 'commit';

  const total = sim.reduce((s, c) => s + c.amount, 0);
  $('simSummary').innerHTML =
    `<span>Commits <b>${sim.length}</b></span>` +
    `<span>Tickets locked <b>${fmt(sim.length * ticket)} BNB</b> (uniform, public)</span>` +
    (phase === 'commit'
      ? `<span>Total demand <b>hidden</b></span><span>Hard cap <b>${fmt(cap)} BNB</b></span>`
      : `<span>Total revealed <b>${fmt(total)} BNB</b></span><span>Hard cap <b>${fmt(cap)} BNB</b></span>` +
        `<span>${total > cap ? `Oversubscribed <b>${fmt(total / cap)}×</b> — excess refunded pro-rata` : 'Undersubscribed — full amounts fill'}</span>`);

  $('simBody').innerHTML = sim.length
    ? sim
        .map((c, i) => {
          const sharePct = c.share !== undefined ? c.share * 100 : 0;
          return `<tr><td>${i + 1}${c.mine ? ' <b title="your commit from the lab">★</b>' : ''}</td>` +
            `<td class="mono">${truncHash(c.hash)}</td><td>${fmt(ticket)} BNB</td>` +
            `<td>${c.revealed ? `${fmt(c.amount)} BNB` : '<span class="pending">hidden</span>'}</td>` +
            `<td>${c.share !== undefined ? `${fmt(sharePct)}%<div class="sharebar"><i style="width:${Math.min(100, sharePct)}%"></i></div>` : '—'}</td>` +
            `<td>${c.tokens !== undefined ? fmtInt(c.tokens) : '—'}</td>` +
            `<td>${c.refund !== undefined ? `${fmt(c.refund, 4)} BNB` : '—'}</td></tr>`;
        })
        .join('')
    : '<tr><td colspan="7" class="pending">No commits yet — add anonymous commits or send one from the commit lab.</td></tr>';
  void tokens;
}

$('simAdd').addEventListener('click', () => addSimCommit());
$('simAdd10').addEventListener('click', () => {
  for (let i = 0; i < 10; i++) addSimCommit();
  log('SIM', 'Added 10 anonymous simulated commits (hashes only in the list).');
});
$('simReveal').addEventListener('click', () => {
  sim.forEach((c) => (c.revealed = true));
  phase = 'revealed';
  bump('reveal', sim.length);
  renderSim();
  log('SIM', `Reveal phase: ${sim.length} amounts became public, total ${fmt(sim.reduce((s, c) => s + c.amount, 0))} BNB (simulated).`);
});
$('simAllocate').addEventListener('click', () => {
  const cap = simNum('simCap', 20);
  const tokens = simNum('simTokens', 100_000_000);
  const total = sim.reduce((s, c) => s + c.amount, 0);
  const scale = total > cap ? cap / total : 1;
  sim.forEach((c) => {
    c.share = total > 0 ? c.amount / total : 0;
    c.tokens = tokens * c.share;
    c.refund = c.amount * (1 - scale);
  });
  phase = 'allocated';
  renderSim();
  log('SIM', `Pro-rata allocation computed: scale ${fmt(scale, 4)}, order of arrival ignored. Next step in production: launch pool via Flap Portal, then claim.`);
});
$('simReset').addEventListener('click', () => {
  sim = [];
  phase = 'commit';
  renderSim();
  log('SIM', 'Round reset. Commit window open again.');
});
$('addToSim').addEventListener('click', () => {
  const amount = Number(($('amount') as HTMLInputElement).value);
  if (!currentHash || !Number.isFinite(amount) || amount <= 0) {
    $('commitNote').textContent = 'Compute a valid hash first, then add it to the simulation.';
    return;
  }
  addSimCommit(amount, true, currentHash);
  log('SIM', `Your lab commitment ${truncHash(currentHash)} joined the simulated round — amount hidden in the list until reveal.`);
  document.getElementById('simulation')?.scrollIntoView({ behavior: 'smooth' });
});
['simCap', 'simTokens', 'simTicket'].forEach((id) =>
  $(id).addEventListener('input', () => {
    renderSim();
    renderAntiSniper();
  }),
);

// ------------------------------------------------------------------ anti-sniper
function renderAntiSniper() {
  const pool = simNum('asPool', 20);
  const sniper = simNum('asSniper', 6);
  const demand = Math.max(simNum('asDemand', 26), sniper + 0.01);
  const tokens = simNum('simTokens', 100_000_000);
  $('asTokensLabel').textContent = fmtInt(tokens);
  const humans = demand - sniper;

  // Public constant-product pool: sniper first, humans after.
  const sniperTokensPub = (tokens * sniper) / (pool + sniper);
  const priceAfter = (pool + sniper) / (tokens - sniperTokensPub);
  const launchPrice = pool / tokens;
  const humanTokensPub = ((tokens - sniperTokensPub) * humans) / (pool + sniper + humans);
  const humanPricePub = humans / humanTokensPub;

  // Private pro-rata with hard cap = pool.
  const scale = demand > pool ? pool / demand : 1;
  const sniperTokensPriv = (tokens * sniper) / demand;
  const humanTokensPriv = (tokens * humans) / demand;
  const samePrice = Math.min(demand, pool) / tokens;

  const row = (label: string, pub: string, priv: string) =>
    `<tr><td><b>${label}</b></td><td>${pub}</td><td>${priv}</td></tr>`;
  $('asBody').innerHTML =
    row('Sniper tokens (block 0 capital)', `${fmtInt(sniperTokensPub)} (${fmt((sniperTokensPub / tokens) * 100)}% of sale)`, `${fmtInt(sniperTokensPriv)} (${fmt((sniperTokensPriv / tokens) * 100)}% of sale)`) +
    row('Price the sniper effectively pays', `${fmt(sniper / sniperTokensPub / launchPrice)}× launch price`, `${fmt(samePrice / launchPrice)}× launch price — same as everyone`) +
    row('Human tokens', `${fmtInt(humanTokensPub)} (${fmt((humanTokensPub / tokens) * 100)}%)`, `${fmtInt(humanTokensPriv)} (${fmt((humanTokensPriv / tokens) * 100)}%)`) +
    row('Price humans effectively pay', `${fmt(humanPricePub / launchPrice)}× launch price (pool moved +${fmt((priceAfter / launchPrice - 1) * 100, 0)}% before they could buy)`, `${fmt(samePrice / launchPrice)}× launch price — identical to the sniper`) +
    row('Ordering advantage', 'First block takes the cheapest tokens', 'None — window-wide pro-rata, arrival order ignored') +
    row('Oversubscription handling', 'Price just runs away', scale < 1 ? `Everyone scaled ×${fmt(scale, 3)}, excess refunded (sniper refund ${fmt(sniper * (1 - scale))} BNB)` : 'Demand under cap — full fill, no refund');
}
['asPool', 'asSniper', 'asDemand'].forEach((id) => $(id).addEventListener('input', renderAntiSniper));

// ------------------------------------------------------------------ wallet/factory
interface Eip1193 {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
}
const provider = () => (window as unknown as { ethereum?: Eip1193 }).ethereum;

async function connectWallet() {
  const eth = provider();
  if (!eth) {
    $('walletNote').textContent = 'No injected wallet found in this browser (window.ethereum missing). Everything else on this page works without one.';
    log('WALLET', 'Connect attempted: no injected provider found.');
    return;
  }
  try {
    const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
    const chainHex = (await eth.request({ method: 'eth_chainId' })) as string;
    const addr = accounts[0];
    const chain = parseInt(chainHex, 16);
    if (!addr) throw new Error('wallet returned no account');
    $('walletAddr').textContent = addr;
    $('walletAddr').classList.remove('pending');
    $('walletChain').textContent = `chain ${chain}${chain === 97 ? ' · BSC Testnet ✓' : chain === 56 ? ' · BNB Chain mainnet' : ''} · read-only, nothing signed`;
    $('sideWallet').textContent = `Connected ${addr.slice(0, 8)}…${addr.slice(-6)} on chain ${chain} (read-only).`;
    ($('buyer') as HTMLInputElement).value = addr;
    ($('balAddress') as HTMLInputElement).value = addr;
    computeCommit();
    log('WALLET', `Connected ${truncHash(addr)} on chain ${chain} (address + chain only, no signing).`);
    eth.on?.('accountsChanged', () => void connectWallet());
    eth.on?.('chainChanged', () => void connectWallet());
  } catch (err) {
    $('walletNote').textContent = `Wallet connect failed: ${err instanceof Error ? err.message : String(err)}`;
    log('WALLET', `Connect failed: ${$('walletNote').textContent}`);
  }
}
$('connectBtn').addEventListener('click', () => void connectWallet());
$('connectBtnSide').addEventListener('click', () => void connectWallet());

$('factoryAddr').addEventListener('input', () => {
  const v = ($('factoryAddr') as HTMLInputElement).value.trim();
  const btn = $('createLauncher') as HTMLButtonElement;
  if (!v) {
    btn.disabled = true;
    $('factoryStatus').textContent = 'Awaiting deploy';
    $('walletNote').textContent = 'The create button stays disabled while the factory address is empty — that is deliberate, not a bug.';
  } else if (isAddress(v)) {
    btn.disabled = false;
    $('factoryStatus').textContent = 'Configured (unverified)';
    $('factoryStatus').classList.remove('pending');
    $('walletNote').textContent = 'Factory address configured (BSC Testnet deploy). This page is read-only and still sends no transaction.';
  } else {
    btn.disabled = true;
    $('factoryStatus').textContent = 'Invalid address';
    $('walletNote').textContent = 'Factory address must be 0x + 40 hex characters.';
  }
});
$('createLauncher').addEventListener('click', () => {
  log('FACTORY', `Create-launcher clicked. Factory ${FACTORY_TESTNET} is deployed on BSC Testnet, but this page is read-only and sends no transaction.`);
  $('walletNote').textContent = `No transaction was sent — this page is read-only by design. The factory is live on BSC Testnet (${FACTORY_TESTNET}) with a demo launcher at ${DEMO_LAUNCHER_TESTNET}; creating your own launcher goes through the factory contract (createLauncherDirect on testnet) until the signing flow is wired in.`;
});

// ------------------------------------------------------------------ boot
initVisuals();
($('factoryAddr') as HTMLInputElement).value = FACTORY_TESTNET;
($('createLauncher') as HTMLButtonElement).disabled = false;
$('factoryStatus').textContent = 'Deployed · BSC Testnet';
$('factoryStatus').classList.remove('pending');
$('walletNote').textContent = `Factory live on BSC Testnet: ${FACTORY_TESTNET} · demo launcher ${DEMO_LAUNCHER_TESTNET}. This page is read-only — it never signs or sends a transaction.`;
// Pre-generate a local secret so the real commitment hash is visible on load.
($('secret') as HTMLInputElement).value = randHex(32);
computeCommit();
for (let i = 0; i < 8; i++) addSimCommit();
renderSim();
renderAntiSniper();
log('BOOT', 'Private Launch workspace loaded. Live testnet polling started; simulation seeded with 8 anonymous commits (labelled SIMULATION).');
void pollChain();
void checkPortal();
setInterval(() => void pollChain(), 6000);
