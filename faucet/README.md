# Kaja faucet (preprod)

A small HTTP service that sends test ADA on **preprod** to the web app's
"try without a wallet" mode. A phone has no Cardano wallet that connects to a
website, so in that mode the page makes a throwaway owner wallet in the
browser and asks this faucet to fund it. The web uses it only when it is
built with `VITE_FAUCET_URL`; without it, the trial asks for a browser wallet
as before.

```
POST /grifo         {"address": "addr_test1..."}  ->  {"txHash": "...", "amountAda": 500}
GET  /grifo/health                                ->  {"ok": true, "balanceAda": 1234, "amountAda": 500}
```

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
| `FAUCET_AMOUNT_ADA` | `500` | Per request: enough for the whole trial (it sets aside about 400) |
| `FAUCET_MIN_BALANCE_ADA` | `200` | It stops paying when a payment would leave less than this |
| `FAUCET_EVERY_MINUTES`, `FAUCET_PER_IP_PER_DAY`, `FAUCET_PER_DAY` | `10`, `5`, `60` | Limits |
| `FAUCET_ALLOW_ORIGIN` | (none) | Only for a web dev server on another origin |

Behind Caddy, same origin as the web app (the visitor's IP comes from
`X-Forwarded-For`, which Caddy sets):

```
handle /grifo* {
    reverse_proxy 127.0.0.1:3071
}
```

and build the web with `VITE_FAUCET_URL=/grifo`.

Most of what the trial sets aside comes back at its last step, but it stays in
the throwaway wallet in the visitor's browser: count on the full amount per
visitor when funding the faucet.
