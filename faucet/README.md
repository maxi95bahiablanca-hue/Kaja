# Kaja faucet (preprod)

A small HTTP service that sends test ADA on **preprod** to the web app's
"try without a wallet" mode. A phone has no Cardano wallet that connects to a
website, so in that mode the page makes a throwaway owner wallet in the
browser and asks this faucet to fund it. The web uses it only when it is
built with `VITE_FAUCET_URL`; without it, the trial asks for a browser wallet
as before.

```
POST /grifo         {"address": "addr_test1..."}  ->  {"txHash": "...", "amountAda": 500, "usd": "1000000000"}
GET  /grifo/health                                ->  {"ok": true, "balanceAda": 1234, "amountAda": 500}
```

It also keeps the app's **shared board** ([`board.mjs`](board.mjs)): what an
owner and a manager hand each other and no chain carries. Only public data,
never a key or a signature:

```
POST /grifo/invites                      {"shop", "name"}             -> {"id", "ownerToken", "managerToken"}
GET  /grifo/invites/:id?token=…                                       -> the invitation (either side)
POST /grifo/invites/:id/accept           {"token", "address", "name"} (the manager: where they sign from)
POST /grifo/invites/:id/pocket           {"token", "plan"}            (the owner: the pocket's public plan)
POST /grifo/invites/:id/requests         {"token", "to", "toName", "amount", "note"}  (the manager asks)
GET  /grifo/invites/:id/requests?token=…                              -> the requests (either side)
POST /grifo/requests/:id                 {"token", "status", "tx"}    (the owner answers)
```

Each invitation has two random tokens, one per side, and only a side's token
writes that side. Writes are limited to 60 a minute per visitor. The board is
one JSON file in `FAUCET_DATA_DIR` (default `faucet/data/`, not in git).

And it is the app's **way to the chain** (`/grifo/chain/*`, [`chain.mjs`](chain.mjs)):
a pass-through to a Blockfrost-compatible API (Demeter preprod by default)
that adds the provider key here, from `DEMETER_PROJECT_ID`, so the key never
reaches a browser or a file. Only the endpoints the app uses pass (an allow
list: the chain tip, protocol parameters, address and transaction UTxOs,
scripts, submit and evaluate), only paging parameters go through, repeated
reads are cached for 5 seconds (an hour for scripts), and each visitor gets
1,200 requests a minute that reach the provider (cached answers do not count). Without the key the pass-through is off (404) and the
faucet itself reads the chain through Koios. The web uses it when built with
`VITE_CHAIN_URL=/grifo/chain`.

Each payment is one transaction: 260 tADA (one large coin, two of 20 and
one of 10, so the app's first transactions can go out at the same time) and
1,000 test dollars minted from the open tUSD policy (`FAUCET_USD`). The
visitor gets the answer as soon as it is sent.

It is also the **executor of scheduled payments** (`KEEPER=on`, the default
when the chain key is set): every minute it executes each installment that is
due at `scheduled_payment`, paying only the network fee; the script lets the
money reach the beneficiary and nowhere else. It uses the off-chain library
(`kaja-off-chain`, linked from `../off-chain`, so run `just build` first).

## What it refuses

- Anything but a preprod address (`addr_test1…`).
- More than one payment every 10 minutes to the same IP or the same address;
  more than 5 a day to one IP; more than 60 a day in all (UTC days).
- Any payment while its own balance would fall under the minimum (400 tADA
  by default): it answers 503.

Requests are served one at a time; each waits until the chain shows the last
payment. Limits live in memory and reset when the process restarts.

## Secrets

The faucet pays from a wallet **dedicated to it**, never the deployment's.
Its recovery phrase lives outside this repository, in a JSON file
`{"mnemonic": "..."}` readable by its owner only (`chmod 600`); the service
refuses to start otherwise and never prints it. Chain access is Koios, which
needs no key.

## Run

Node 22.

```bash
cd faucet && npm install
FAUCET_WALLET_FILE=/path/outside/the/repo/faucet-wallet.json node server.mjs
```

| Variable | Default | |
|---|---|---|
| `FAUCET_WALLET_FILE` | (required) | The wallet's JSON file, mode 600 |
| `FAUCET_PORT` / `FAUCET_HOST` | `3071` / `127.0.0.1` | Where it listens; put a reverse proxy in front |
| `FAUCET_AMOUNT_ADA` | `260` | Per request: the whole trial (the safe, the sample schedule, a test manager's pocket, a payment and a link) used 234 on preprod, most of it set aside in reference scripts and deposits |
| `FAUCET_RESERVE_VISITORS` | `2` | Visitors' worth of ADA kept back: below it the faucet says the test network is busy |
| `FAUCET_TOPUP_ADA` | `60` | A top-up (`POST /grifo/topup`) for an address the faucet funded in the last day, when the app needs more test ADA for an operation |
| `FAUCET_TOPUPS_PER_ADDRESS` | `3` | Top-ups per address a day, two minutes apart |
| `CHAIN_PER_MINUTE_ALL` | `6000` | Requests a minute, all visitors together, that reach the provider |
| `FAUCET_LOW_VISITORS` | `5` | `/health` says `low` (and the app warns before entering) when it can fund fewer visitors than this |
| `ROBOTS_ACTIVE`, `ROBOTS_PER_IP_PER_DAY` | `10`, `3` | Test managers at work at once, and per connection a day |
| `RECYCLE` | `on` | Every 10 minutes, take back what the test contacts were paid and what finished test managers hold |
| `FAUCET_MIN_BALANCE_ADA` | `200` | It stops paying when a payment would leave less than this |
| `FAUCET_EVERY_MINUTES`, `FAUCET_PER_IP_PER_DAY`, `FAUCET_PER_DAY` | `10`, `5`, `25` | Limits: minutes between payments to one address (one connection waits a minute: several people may share it), payments per connection a day, payments a day in all |
| `CHAIN_PER_MINUTE_IP` | `1500` | Requests a minute per connection (each page has its own `CHAIN_PER_MINUTE`) |
| `FAUCET_ALLOW_ORIGIN` | (none) | Only for a web dev server on another origin |
| `FAUCET_DATA_DIR` | `faucet/data` | Where the shared board is kept |
| `DEMETER_PROJECT_ID` (or `DEMETER_API_KEY`, the name the off-chain tools use) | (none) | The provider key for `/grifo/chain`; from the environment only |
| `CHAIN_UPSTREAM` | Demeter preprod | A Blockfrost-compatible base URL |
| `CHAIN_PER_MINUTE` | `600` | Requests a minute per page (the app sends a random id per tab) that reach the provider; a page with a test manager at work reads a lot |
| `CHAIN_SUBMITS_PER_MINUTE` | `30` | Transactions a minute per visitor sent or evaluated |
| `KEEPER_PER_TICK` | `3` | Scheduled installments sent a minute at most, so visitors are not kept waiting behind them |
| `FAUCET_POOL_APP_URL` | (none: no pool) | The app's page the pool's headless browser prepares businesses on, e.g. `https://kaja.metaboss.com.ar/app.html` (needs Chrome: `FAUCET_POOL_CHROME`, `/usr/bin/google-chrome`) |
| `FAUCET_POOL_SIZE`, `FAUCET_POOL_PER_IP_PER_DAY` | `3`, `4` | Businesses kept ready; how many one connection can take a day |
| `FAUCET_POOL_MIN_ADA` | (none) | A balance below which the pool does not prepare another business; it can only raise the floor, which is always the reserve for visitors (`FAUCET_MIN_BALANCE_ADA` and `FAUCET_RESERVE_VISITORS` plus one visitor) plus one business |
| `FAUCET_POOL_READS_WHILE_VISITORS` | `40` | Chain reads a minute the pool's browser may make while visitors are using the chain (it also waits a minute after the provider answers 429): visitors first |
| `FAUCET_POOL_MAX_FAILURES` | `3` | Preparations failed in a row after which the pool stops until a restart; what a failed one's wallet still holds comes back to the faucet |

Behind Caddy, same origin as the web app. Every connection then comes from
127.0.0.1, so the service takes the visitor's IP from the last
`X-Forwarded-For` entry, which Caddy sets, and only for loopback
connections; a header from anywhere else is ignored:

```
handle /grifo* {
    reverse_proxy 127.0.0.1:3071
}
```

and build the web with `VITE_FAUCET_URL=/grifo`.

Most of what the trial sets aside comes back at its last step, but it stays in
the throwaway wallet in the visitor's browser: count on the full amount per
visitor when funding the faucet.

**Writes come from the site.** Every POST except the chain pass-through must
be JSON and must not come from another site (`Sec-Fetch-Site`), so a page
elsewhere cannot spend the faucet's turns with a simple form post. The
per-visitor limits are kept on disk (`data/limits.json`) and a turn is used
only when a payment went out. Invitations nobody uses are dropped after two
days; a connection creates at most 30 a day. The executor runs only
schedules the script would accept, in the test dollar, whose installments
carry their own ADA, and never one whose fee and the beneficiary's ADA exceed
it; one that fails is not tried again.

