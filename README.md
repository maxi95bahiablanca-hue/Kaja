# Kaja

**The shop's digital safe.** Kaja is a non-custodial treasury for a small
business on Cardano. The owner holds the safe, and each manager gets a *pocket*
that can spend only inside rules the chain enforces: a daily cap per token
(counted on the stablecoin itself, not only on ADA), payments to listed
suppliers only, and a panic brake the owner pulls with one transaction.

It is for the owner of a business that runs on dollars (an importer, a
distributor paying suppliers in dollars, a remote team) whose employees pay
suppliers. Today that owner either makes every payment personally or hands
someone the bank login; Kaja lets a manager pay without the owner, and without
being able to do anything else with the money.

> Work in progress, started on 10 December 2026 for the Cardano DevX Hackathon.
> Testnet only, not audited.

**Try it** (preprod, test money, no wallet or account needed):

- The site: https://kaja.metaboss.com.ar
- The app, straight in: https://kaja.metaboss.com.ar/app.html. A new browser
  gets a business already prepared, with some history (payments, a payment
  link received, a scheduled payment, a test manager whose request waits for
  your approval) and sees its panel at once; each browser its own, and a
  reload comes back to it. When none is ready, one is prepared in a couple of
  minutes. To enter with your own wallet instead: More, then Enter with a
  wallet.
- Demo video (2 min): https://kaja.metaboss.com.ar/kaja-demo.mp4
  (Music: "Pop 04" by Grigoriy Nuzhny (Mixkit Stock Music Free License))
- Pitch: https://kaja.metaboss.com.ar/pitch/ (the slides on the web), and as a
  PDF: [`docs/Kaja-pitch.pdf`](docs/Kaja-pitch.pdf).

**Pitch** (who pays, how Kaja earns, measured costs, path to mainnet), in
Spanish and English: [`docs/PITCH.md`](docs/PITCH.md).

## Status

Only what is built and tested is listed as done.

| Part | State |
|---|---|
| Specification: actors, rules, invariants, threat model | Done: [`spec/kaja.md`](spec/kaja.md) |
| Rule R3 `brake`, the panic brake | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/) |
| Rule R1 `daily_cap_token`, the daily cap per token | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/) |
| Rule R2 `suppliers_only`, the supplier allow-list | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/). R1, R2 and R3 run as separate scripts in pockets made before `pocket_rules`; new pockets run them all in `pocket_rules` (below) |
| The subscription: 10 USD per 30-day period per safe (fixed periods, not calendar months), the first period free, +5 USD for every 6,000 USD of the stablecoin that leaves the safe into other scripts in the period (pockets, scheduled payments and payment links; each script counted on its own, only where it gains), collected by the transaction that crosses it; 7 days of grace; prices in a Settings instance with 30 days' notice, under ceilings fixed in each safe (`subscription` on the safe, the gate in every pocket, inside `pocket_rules` for new ones, and `deposit_from_safe` on every pocket) | Done and tested, with mutants: [`on-chain/validators/kaja/`](on-chain/validators/kaja/), [spec §7.7](spec/kaja.md#77-the-subscription-implemented) |
| Scheduled payments (`scheduled_payment`): rent, wages, regular suppliers paid on their date; anyone may execute an installment once it is due and it can only reach the beneficiary; the owner cancels | Done and tested, with mutants; executed on preprod by the faucet's executor (`keep()` in [`faucet/server.mjs`](faucet/server.mjs)). Earlier script versions (v0, v1) are retired ([`legacy/`](on-chain/validators/kaja/legacy/)); the app lists them so their owners cancel them: [`on-chain/validators/kaja/scheduled_payment.ak`](on-chain/validators/kaja/scheduled_payment.ak), [spec §7.8](spec/kaja.md#78-scheduled_payment-implemented) |
| `pocket_rules`: a pocket's rules (R1, R2, R3, the subscription gate, the fee bound) as one script. A manager's payment drops from 0.75–0.78 ADA to 0.50–0.51 ADA in fees (measured on the devnet with preprod's fee parameters). New pockets use it; older pockets keep their five scripts | Done and tested, with mutants; run end to end on the devnet: [`on-chain/validators/kaja/pocket_rules.ak`](on-chain/validators/kaja/pocket_rules.ak), [spec §7.9](spec/kaja.md#79-pocket_rules-a-pockets-rules-as-one-script-implemented) |
| Paying by link: the owner sends money from the safe to anyone, with no wallet and no registration needed; the link opens the app, which makes a wallet in the browser, and the recipient receives it with one tap (the fee comes out of the link). The owner can take it back while nobody has used it. A bank alias, CBU or CVU typed where an ADA Handle goes is recognized and leads here | Done and run end to end on the devnet: a native script, no validator of ours ([spec §7.10](spec/kaja.md#710-paying-by-link-implemented-no-validator-of-ours)) |
| Test tokens `tUSD` (dollar) and `tARS` (peso) for devnet and preprod (faucets, no value); a safe's currency is a parameter | Minting policies done and tested: [`on-chain/validators/kaja/tusd.ak`](on-chain/validators/kaja/tusd.ak), [`tars.ak`](on-chain/validators/kaja/tars.ak); both minted on preprod (tARS: 1,000 in [`bf05544f92…`](https://preprod.cardanoscan.io/transaction/bf05544f92266ef2d3f12058033a63cd01a643659209e5e4e91fe09fce7f6142)) |
| Transactions: create the safe (with its subscription) and a pocket with all its rules, deposit, top up a pocket from the safe (paying the subscription when due), pay periods ahead, pay a supplier, pause and release, edit the suppliers, close a pocket and take back its scripts' ADA; schedule payments and cancel them; send a payment by link | Built and run end to end on a local devnet: [`off-chain/src/kaja/`](off-chain/src/kaja/) |
| Other transactions (changing a pocket's manager or rules after it is made) | Planned |
| Web app: the site and the app (enter without an account or with a wallet; the safe, pay, the schedule, managers by invitation with a daily budget and approved suppliers, approvals, the brake, payment links; on the test network, test contacts and a test manager so one person can try everything) | Built: [`web/`](web/), `just frontend`; the whole tour run on preprod in a headless browser (see [Web app](#web-app)) |
| Preprod deployment | Deployed: see [Preprod deployment](#preprod-deployment) |

## Team

- **Maxi Fraggetta**: product owner, shop-software operator.
- Built with Claude Code (Anthropic) as AI pair programmer.

## Build and test

Requirements: [`just`](https://just.systems) 1.37 or later (the Justfiles
use `{{BOLD + CYAN}}`), [Aiken](https://aiken-lang.org) v1.1.24, Node.js 22
or later and, for the devnet end-to-end test,
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`).
Aiken installs with `aikup`:

```bash
curl --proto '=https' --tlsv1.2 -LsSf https://install.aiken-lang.org | sh
aikup install v1.1.24
```

If you have [cardano-init](https://github.com/input-output-hk/cardano-init)
installed, `cardano-init doctor` reports what is missing.

```bash
just build    # Aiken validators, the off-chain library, the web app
just test     # Aiken tests, off-chain and web unit tests, devnet end-to-end test
```

Without Yaci DevKit the devnet part of `just test` is skipped. To make a skip
fail instead:

```bash
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The rules' tests are themselves checked by mutation: each condition of a rule
is broken in turn, and the tests named for it must fail.

```bash
just -f on-chain/Justfile mutants
```

It takes about an hour. `MUTATION_JOBS=n` runs n mutants at once; the
temporary copies (`/tmp/kaja-mutants-*`) are removed on exit, also on Ctrl-C.

Each component has its own `Justfile` (`on-chain/`, `off-chain/`, `web/`,
`faucet/`, `devnet/`);
`just -f <dir>/Justfile --list` shows its targets. [`AGENTS.md`](AGENTS.md)
describes how the components fit together.

## Web app

Hosted frontend: https://kaja.metaboss.com.ar (the app: https://kaja.metaboss.com.ar/app.html; `/demo` leads there too).

**Businesses prepared ahead.** The service keeps a few businesses ready
(`FAUCET_POOL_SIZE`, 3), each prepared by a headless browser on the app's own
page (`FAUCET_POOL_APP_URL`, [`faucet/pool-fill.mjs`](faucet/pool-fill.mjs)),
one at a time, and only while the faucet keeps its reserve for visitors. A
visitor's browser takes one with `POST /grifo/pool/claim`: test keys only,
handed out once, to one browser, then forgotten by the service; a few per
connection a day. `app.html#fresh` prepares a new one instead. When a preparation
fails after its wallet was funded, what that wallet still holds goes back to
the faucet (what it already set aside in its safe, scripts or pockets does
not); after three failures in a row the pool stops until the service restarts.

```bash
just frontend       # builds the validators and the off-chain library, then serves http://localhost:5173
```

It runs against preprod as it is, through the public site's service (test
funds, invitations, a chain pass-through). With your own preprod provider
key, the dev server adds it to every chain request and the browser never
sees it:

```bash
cp web/.env.example web/.env.local
# BLOCKFROST_PROJECT_ID=<your preprod project id>          (Blockfrost)
# or the same plus BLOCKFROST_URL=https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0   (Demeter)
just frontend
```

Two pages, in Spanish (Argentina) and English, marked so browsers do not
machine-translate them:

- **The site** (`/`): for whom Kaja is ("Does your business run on
  dollars?"), how it is used in three steps, what it costs, and a button into
  the app; captures of the real app in phone frames, nothing technical (the footer links here, "For developers").
- **The app** (`/app.html`), mobile first. Enter without an account (a key
  made and kept in that browser, test network only) or with a browser wallet
  (Lace, Eternl). A new business names its safe; the app opens it on chain
  (its brake and the safe, with the subscription's first period free) and, on
  the test network, funds it: test ADA from the site's faucet
  ([`faucet/`](faucet/)) and 1,000 test dollars into the safe. Then one panel:
  the safe's balance; **Load**, **Pay** (to anyone, from the safe or from a
  manager's pocket, with an optional description that goes into the
  transaction's metadata, CIP-20), **Team** (give a manager a pocket with a
  daily budget and approved suppliers, move money into it, edit its
  suppliers, close it); the managers with what each has left today; every
  operation as one row that changes state; the brake as one switch; and under
  **More** the subscription (paid until; the stablecoin that has left the
  safe into other scripts this 30-day period, which is what it counts; the
  next step), the
  wallet, the safe's file and "How it works inside". Every transaction is
  built by the off-chain library, which loads only once the visitor enters.
- **The manager's side.** The owner invites a manager with a link; the
  manager opens it on their phone and enters, which hands the owner their
  address; the owner gives them a pocket. The manager then sees what is
  available today, pays an approved supplier within it, and for anything
  else (over the day's budget, or someone not on the list) sends a request:
  the owner sees it on the panel and approves it, which pays it from the
  manager's pocket with the owner's signature, or rejects it.
- **Schedule.** Rent, wages, regular suppliers: the owner schedules a
  payment (once, weekly or monthly, how many times) and the money is set
  aside at `scheduled_payment`; the faucet's executor pays each installment
  when it is due, and it can only reach the beneficiary.
- **Entering is instant.** The panel shows at once; the safe is prepared in
  the background with a progress card: test funds (ADA and test dollars in
  one transaction from the faucet), then the brake and the safe's rules in
  two transactions at the same time, then the safe, created with its first
  dollars in it. Four transactions and about half a minute to two minutes,
  instead of eight one after another. Invitations and
  requests go through a small board next to the faucet that keeps only public
  data ([`faucet/board.mjs`](faucet/board.mjs)).

The app has been run end to end on preprod at 390 px in headless Chrome, with
no wallet extension: an owner and a manager in two browsers, from opening the
safe and inviting the manager to a payment within the budget and a request
the owner approved.

**No provider key is ever built into the site.** The hosted app reads and
writes the chain through its own server (`/grifo/chain`, a Blockfrost-compatible
pass-through in [`faucet/`](faucet/) that adds the provider key on the server,
with an allow list, a short cache and a per-visitor budget); without it, it
falls back to Koios served from its own origin. `just frontend` does the same
through Vite's proxy: to your provider with your key (`/chain`), or to the
public site's service (`/grifo`). [`web/.env.example`](web/.env.example)
lists both and the build settings: `VITE_CHAIN_URL`, `VITE_KOIOS_URL`,
`VITE_FAUCET_URL` and, when it is set up, `VITE_UTXOS_PROJECT_ID` (sign-in
with Google through UTXOS; until then the button does not show).

**Static build** (any static host):

```bash
just build          # or the app alone: just -f web/Justfile build
# output: web/dist/  (index.html, app.html, assets/, shots/, demo/ (leads to app.html), pitch/ (the slides), kaja-demo.mp4; no server code, no secrets)
```

A host that has only Node 22 (no Aiken, no `just`) builds it from the
committed blueprint:

```bash
cd off-chain && npm ci && npm run build && cd ../web && npm ci && VITE_KOIOS_URL=/koios/api/v1 npm run build   # output: web/dist
```

### Hosting

The site is static files, plus the small service in [`faucet/`](faucet/)
behind the same origin: the chain pass-through (with the provider key on the
server), the faucet, the shared board and the executor of scheduled
payments. With Caddy:

```caddyfile
your.site {
	handle /grifo* {
		reverse_proxy 127.0.0.1:3071
	}
	handle {
		header Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
		root * /path/to/web/dist
		file_server
	}
}
```

The Content-Security-Policy is the one `vite preview` sends too
([`web/src/csp.ts`](web/src/csp.ts)): scripts and connections only
from the site itself (and the WebAssembly the wallet code compiles), fonts
from Google Fonts, no framing. A build that reads from elsewhere needs those
origins added, as `cspFor` does for `vite preview`: with neither
`VITE_CHAIN_URL` nor `VITE_KOIOS_URL` the app reads Koios directly
(`connect-src` adds `https://preprod.koios.rest`); a `VITE_CHAIN_URL`,
`VITE_KOIOS_URL` or `VITE_FAUCET_URL` on another origin adds that origin; and
with `VITE_UTXOS_PROJECT_ID` the UTXOS sign-in adds `https://utxos.dev
https://*.utxos.dev` to `script-src` and `connect-src`, and a `frame-src` with
them.

Build the web with `VITE_CHAIN_URL=/grifo/chain VITE_FAUCET_URL=/grifo`, and
run the service with the provider key in its environment
(`DEMETER_PROJECT_ID`, or `DEMETER_API_KEY`) and its wallet file (see its README). Without
`VITE_CHAIN_URL` the app reads the chain through Koios (`VITE_KOIOS_URL`, a
same-origin proxy to Koios preprod), whose public tier is one shared quota
for every visitor behind the proxy.

Screens at 390 pixels wide, from runs on preprod in headless Chrome with no
wallet extension, and the site at 1280:

<p>
<img src="docs/screenshots/app-entry.webp" width="180" alt="La entrada de la app" />
<img src="docs/screenshots/app-owner.webp" width="180" alt="El panel del dueño, con un pedido de aprobación" />
<img src="docs/screenshots/app-pay.webp" width="180" alt="Pagar desde la caja, con una descripción" />
<img src="docs/screenshots/app-manager.webp" width="180" alt="El panel del encargado: disponible hoy, sus proveedores y sus pedidos" />
</p>
<p><img src="docs/screenshots/site-1280.webp" width="640" alt="The site at 1280 px" /></p>

## Preprod deployment

Kaja is deployed on the **preprod** test network. What a deployment consists
of is [`deployments/preprod.json`](deployments/preprod.json): the protocol's
dollar prices (a ContractsLibrary Settings instance: 10 tUSD per 30-day
period, 5 tUSD per 6,000 tUSD that leave the safe into other scripts in the
period, 30 days' notice before a change), the tUSD and tARS test tokens (1,000
tARS minted on preprod in
[`bf05544f92…`](https://preprod.cardanoscan.io/transaction/bf05544f92266ef2d3f12058033a63cd01a643659209e5e4e91fe09fce7f6142))
and the reference-script store. Each shop's safe and pockets are
created by the shop itself, from these. Prices in pesos are not deployed: they
wait for a peso stablecoin on Cardano and for the owner's numbers.

**Check this deployment** (Node 22, `just`; no key, no tADA):

```bash
just build
cd off-chain
just verify-preprod          # deployments/preprod.json against the bundled validators and the chain
```

Without a provider key it reads preprod through the public site's
pass-through (`https://kaja.metaboss.com.ar/grifo/chain`); `KAJA_CHAIN_URL`
can name another. A changed blueprint is only a note: what forms the
deployment (the test tokens, the script store, the price Settings) must
match. Run on 12 December, it reported "deployments/preprod.json matches the
bundled validators and the chain."

**Deploy your own** (also a preprod provider key and a test wallet with tADA
from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet);
these two commands spend tADA):

```bash
just build
cp off-chain/.env.example off-chain/.env.local   # fill in the key and the test wallets
cd off-chain
just deploy-preprod --again  # your own price Settings (rewrites deployments/preprod.json)
just demo-preprod            # a whole shop once, about half an hour (writes deployments/preprod-demo.json)
```

The demo shop below ran on preprod with `just demo-preprod` on 11 December,
with the validators of that day: before commit `547f001` (per-script load
counting; protocol payments name their safe) and before the 12 December fixes
(the subscription registers only at the safe's creation; scheduled payments
name their schedule; [spec §10](spec/kaja.md#10-threat-model), findings
7–13). It shows a safe, a manager's pocket with its rules in one
script (`pocket_rules`), a top-up in the free first month, a month paid ahead,
payments within the rules, the chain's refusals (including a deposit into the
pocket from outside the safe), the brake, a payment by link received by
someone else, a scheduled payment executed on its date, a top-up that crosses
6,000 tUSD and pays the 5 tUSD step in the same transaction, the owner editing
the suppliers, closing the pocket and taking back its scripts' ADA. A refusal
has no transaction: the rule's script fails when the transaction is
evaluated, so no valid transaction can be signed. The full record is
[`deployments/preprod-demo.json`](deployments/preprod-demo.json).

| What | Address or policy id |
|---|---|
| tUSD test dollar (minting policy) | `0db30015a6ae2e0e98e7e972d820ae1332ac83a431f4299307489599` |
| tARS test peso (minting policy) | `8441921dac01773f753edbb14d2cae48eb0bf763f7aec04ce557a729` |
| Reference-script store (`script_store`) | [`addr_test1wznuzpm03x…q76hf3`](https://preprod.cardanoscan.io/address/addr_test1wznuzpm03xfnkcgplqxznh29ma55dsa4awd0zajspmgye7cq76hf3) |
| USD price Settings (library `settings`), NFT policy | `db35d7e40279767b878106bca0f55b4adb090900105fb077148a501d` |
| USD price Settings UTxO | [`addr_test1wrdnt4lyqf…9whaet`](https://preprod.cardanoscan.io/address/addr_test1wrdnt4lyqfuhv7u8syrteg84td9dkzgfqqg9lvrhzj99q8g9whaet) (launched in [`ae0181cb9c…`](https://preprod.cardanoscan.io/transaction/ae0181cb9c532b4d8721fb2880f33de81ba93660a701c105aa95f74c92693e3e)) |
| Subscription address (operator) | [`addr_test1qq3z8c65mr…agqjhs`](https://preprod.cardanoscan.io/address/addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs) |
| Scheduled payments (`scheduled_payment`, no parameters: one address for every shop) | [`addr_test1wz0cggay93…24n5m0`](https://preprod.cardanoscan.io/address/addr_test1wz0cggay93aff6c80fj6qm8letv89erldkthydcy37ttl2g24n5m0); earlier versions, no longer executed (their owners cancel them from the app; spec §10, finding 11): [`addr_test1wrrz29lpte…k665rw`](https://preprod.cardanoscan.io/address/addr_test1wrrz29lpte5ku8xmdndw6ntwr0gk4n7ax4pmfp65vchz9psk665rw) and v0 |
| Demo shop: safe (library `smart_wallet`) | [`addr_test1wzumv7pklt…mctvql`](https://preprod.cardanoscan.io/address/addr_test1wzumv7pklt9ydxy65rfdv4vhq50a9puemqpylkh7ewg2raqmctvql) |
| Demo shop: pocket (library `smart_wallet`, closed at the end of the demo) | [`addr_test1wz9gau8gyk…gpslul`](https://preprod.cardanoscan.io/address/addr_test1wz9gau8gykhry0zuyl2ca0vy2r34ya6ukg3njfe98x2ct9qgpslul) |
| Demo shop: pause flag (library `settings_typed`), NFT policy | `259da7b6cd8e0ffc22298e17996223100ad58520ec7ff04fd53933cd` |
| Demo safe rule `subscription` (stake script hash) | `ca468a0091a3b5548994206e15251e849560825d63d890a61262c520` |
| Demo pocket rules, all in one (`pocket_rules`) (stake script hash) | `92a5d4e56b5f1b94b16f172a6284c993762fc6aff9d42e131e0a4a73` |
| Demo payment by link (native script, either key) | [`addr_test1wz5f49wvau…dd4l0r`](https://preprod.cardanoscan.io/address/addr_test1wz5f49wvau7nmngutpqmp3lx5shzvy4qykgnqk8p6vacrnsdd4l0r) |

| Step | Transaction |
|---|---|
| Owner mints 1,000 tUSD from the test faucet (1 of 7) | [`73a7b5b5c4…`](https://preprod.cardanoscan.io/transaction/73a7b5b5c4b3562638e8c05abb7239e012eb56b8d2476cb817042eb9f8d67501) |
| Owner mints 1,000 tUSD from the test faucet (2 of 7) | [`b976b11b81…`](https://preprod.cardanoscan.io/transaction/b976b11b81cd6ce3f7fa320bf4c796af36a5a2beac310a1c8fc5d8e3a60dfdfe) |
| Owner mints 1,000 tUSD from the test faucet (3 of 7) | [`325f2b148a…`](https://preprod.cardanoscan.io/transaction/325f2b148a94753d6ad905169080cfef8e4b280b0b5418dfe6ab8debdfa23d8d) |
| Owner mints 1,000 tUSD from the test faucet (4 of 7) | [`e35516f5fe…`](https://preprod.cardanoscan.io/transaction/e35516f5fe36147cfd382f20176735d773f385b2ad8c45dbaab3ac3f0f23a7b0) |
| Owner mints 1,000 tUSD from the test faucet (5 of 7) | [`37409be6b9…`](https://preprod.cardanoscan.io/transaction/37409be6b972ae6b4cc664f76a2bf0738b65e4344a462a55ac74de2429bceb6f) |
| Owner mints 1,000 tUSD from the test faucet (6 of 7) | [`f4771cca07…`](https://preprod.cardanoscan.io/transaction/f4771cca07afd64d1ec315b426b15331a7282feca4297567c958e7c85043645f) |
| Owner mints 1,000 tUSD from the test faucet (7 of 7) | [`9cba5285a3…`](https://preprod.cardanoscan.io/transaction/9cba5285a32209ebf9f84f13ddd441a019f69b93c2990ff0d56a0d42694f22f6) |
| Owner launches the shop's pause flag (library Settings) | [`b0fcad0a9b…`](https://preprod.cardanoscan.io/transaction/b0fcad0a9bb4b18a66b81fca3fa76fab3de975341a6f6af9599ca7a5536e1548) |
| Owner publishes the safe's scripts as reference scripts | [`d4b047b1af…`](https://preprod.cardanoscan.io/transaction/d4b047b1afae97694b4c5259226da1b962a79ad3cd618933b8520cd95b4b4fe0) |
| Owner publishes the safe's scripts as reference scripts | [`d560d899ab…`](https://preprod.cardanoscan.io/transaction/d560d899ab6c4d7de1913a090a59d8d7d92db95af5bb1caed24305d3fc343a7c) |
| Owner creates the safe (smart wallet, signer Settings, subscription: first month free) | [`f51797bda8…`](https://preprod.cardanoscan.io/transaction/f51797bda847ec69fb0a116bf9b8c19c0c87e7d851ed6603bd89b9ad0867bd35) |
| Owner deposits 6,900 tUSD into the safe | [`28286dacce…`](https://preprod.cardanoscan.io/transaction/28286dacce5103be3399b127afc25a9d3a465c8ec7b192bf898a2076235181f4) |
| Owner publishes the pocket's scripts as reference scripts | [`6d39216d75…`](https://preprod.cardanoscan.io/transaction/6d39216d7579443dda9e60b3996a8a084381148cdc117cee85e06ae3b632113e) |
| Owner publishes the pocket's scripts as reference scripts | [`60e438a13b…`](https://preprod.cardanoscan.io/transaction/60e438a13b06ef722566447bc6a9159b638d4baeced8b6c7698cc6df3ba4a49b) |
| Owner creates the manager's pocket (smart wallet, signer Settings, rules registered) | [`eead092234…`](https://preprod.cardanoscan.io/transaction/eead092234a374b9a8fef51313bcd42608cb76ff5f9ae8306ecdf167f658f968) |
| Owner tops up the pocket with 100 tUSD from the safe (first month: nothing to pay) | [`a6fced6145…`](https://preprod.cardanoscan.io/transaction/a6fced61458e43db1a5e25ef07bdd7c7992f7e7aa5d64e8ffc0012c0f6847da4) |
| Owner pays one month ahead: 10 tUSD to the protocol | [`2a0c5cf97f…`](https://preprod.cardanoscan.io/transaction/2a0c5cf97f02f8641a8a5e53a481540b2798d61dc22889d9f39bc9e7d5f22570) |
| Manager pays the supplier 30 tUSD (within the 50 tUSD daily cap) | [`ea0a055e7b…`](https://preprod.cardanoscan.io/transaction/ea0a055e7b736f641ee9a3e578773fd3b1e5bea7cce9891df4aea42cd911a072) |
| Manager tries 30 tUSD more the same day | refused: the `pocket_rules (daily_cap_token)` script fails, so no valid transaction exists |
| Manager tries to pay 5 tUSD to an unlisted address | refused: the `pocket_rules (suppliers_only)` script fails, so no valid transaction exists |
| Owner tries to put 10 tUSD into the pocket from outside the safe (it would not be counted) | refused: the `deposit_from_safe` script fails, so no valid transaction exists |
| Owner pulls the brake (pause proposed: binds at once) | [`f76aa3c892…`](https://preprod.cardanoscan.io/transaction/f76aa3c892f128159f239d4eac8e7268c76c7304407ce97da4ddc5ac7fb957e6) |
| Manager tries to pay 19 tUSD while the pause is proposed | refused: the `pocket_rules (brake)` script fails, so no valid transaction exists |
| Owner applies the pause | [`1a64e9a0e9…`](https://preprod.cardanoscan.io/transaction/1a64e9a0e90f4b9361d413788b96fcb8413134d50d26bf5de7a1f51234e44080) |
| Owner proposes the release | [`6a5325115a…`](https://preprod.cardanoscan.io/transaction/6a5325115afae760f2462834189b42ac52867d7680a562d3b5bb25cc2bf9a728) |
| Manager tries to pay 19 tUSD while only the release is proposed | refused: the `pocket_rules (brake)` script fails, so no valid transaction exists |
| Owner applies the release | [`e5c93a9471…`](https://preprod.cardanoscan.io/transaction/e5c93a9471464882be19e916d8d023a5414895604c9b9e21fd5600edb1a027b2) |
| Manager pays the supplier 19 tUSD | [`ed4db4e323…`](https://preprod.cardanoscan.io/transaction/ed4db4e323e4e2866b2c34d211f05947758139fb755f92f3e7f261670c9d7121) |
| Owner sends 5 tUSD by link (a native-script address that the link's key or the owner's unlocks) | [`cc25337580…`](https://preprod.cardanoscan.io/transaction/cc253375800edf599ad22e0b0f1eaf3bb20993e1db4629bca9161b827788181d) |
| Whoever has the link receives it into their own address (signed by the link's key; the fee comes out of the link) | [`52da78537a…`](https://preprod.cardanoscan.io/transaction/52da78537a1488d8653b93689cc421bad5ad4b6299633dc8defb20fc323bd63f) |
| Owner schedules 5 tUSD to the supplier, due now (set aside at `scheduled_payment`, its earlier version) | [`1145619953…`](https://preprod.cardanoscan.io/transaction/11456199534ea732884a691e9bdf32a80cf3d1e343515c4c90ee293c886d5607) |
| Anyone executes the installment that is due: it reaches the supplier, and nowhere else | [`b465d16c60…`](https://preprod.cardanoscan.io/transaction/b465d16c60ed68913f19bfd97cec645d58ff9f1cdd2a6a3c7cc858951ba26107) |
| Owner tops up the pocket with 5,950 tUSD: the month's loading crosses 6,000 tUSD and the same transaction pays 5 tUSD | [`4e1eaa9a7b…`](https://preprod.cardanoscan.io/transaction/4e1eaa9a7b4e0af75ea2afb7f84ce351a75d5a1bbc9cb520a40746fad2436561) |
| Owner adds a supplier to the pocket's list | [`e61d9be153…`](https://preprod.cardanoscan.io/transaction/e61d9be15325a2c2a45542cc2b366dced9c6e7117dbe7e35cf2883d816e4a08f) |
| Owner pays the new supplier 10 tUSD past the day's cap | [`61d0085626…`](https://preprod.cardanoscan.io/transaction/61d0085626c71ff61fabfefd80b446390ac3e923afa0a0412615b71ab204cee6) |
| Owner closes the pocket and takes what is left | [`22c08369b8…`](https://preprod.cardanoscan.io/transaction/22c08369b8dc1664192240ef1481f499508de51895698e3815fd08d076efbdee) |
| Owner takes back the ADA of the pocket's reference scripts | [`786fc6188a…`](https://preprod.cardanoscan.io/transaction/786fc6188ac9efb8e231b78be5acb4c5b6f2421e206f6693206012cf6f2c9067) |

This shop paid the protocol 15 tUSD: the month paid ahead (10) and the step
crossed at 6,000 tUSD (5). The record's `protocolReceivedTusd` is everything
the operator's address holds, from every shop that has used the deployment.

## What is ours, and what comes from the template and ContractsLibrary

Kaja's own protocol is the spending rules. ContractsLibrary provides what they
plug into, and the cardano-init template provides the project around them.

| What | Where | Origin |
|---|---|---|
| The spending rules, the subscription, scheduled payments, the reference-script store, the test tokens (tUSD and tARS), their tests and fixtures, and the mutation check | `on-chain/validators/kaja/`, `on-chain/lib/kaja/`, `on-chain/scripts/` | Written for this project |
| Kaja's transaction builders and their tests | `off-chain/src/kaja/` | Written for this project |
| The preprod deployment tool and the deployment records | `off-chain/src/kaja-cli.ts`, `deployments/` | Written for this project |
| The web app | `web/` | Written for this project (Vite, React and MeshJS as dependencies) |
| The site's service: chain pass-through, faucet, board, scheduled-payment executor, test managers | `faucet/` | Written for this project |
| The Kaja specification | `spec/kaja.md` | Written for this project |
| The delegated-script framework, authorization and Settings helpers the rules are built on | Aiken dependency `input-output-hk/contracts-library-aiken` v0.2.0 | [ContractsLibrary](https://github.com/input-output-hk/contracts-library), unmodified. In use and tested. |
| Settings, holding the pause flag the `brake` rule reads | npm dependency `@contracts-library/meshjs` 0.2.0 (precompiled validators) | ContractsLibrary, unmodified. In use: the devnet end-to-end test launches it and flips the flag. |
| Smart wallet (the safe and each pocket), Settings for each wallet's signers and for the protocol's prices, `asset_deposit_allow_list`, `fee_cap` | The same npm dependency | ContractsLibrary, unmodified. In use: Kaja's builders create, fund, spend and close wallets with the library's transaction parts. |
| `UpdatePermissions` as the way to replace a rule | The same npm dependency | ContractsLibrary. Planned: not wired yet. (Scheduled payments do not use the library's `linear_vesting`: they run on Kaja's own `scheduled_payment`.) |
| Project layout, build and test wiring, devnet driver | `Justfile`, `*/Justfile`, `devnet/`, `AGENTS.md`, `off-chain/scripts/` | Generated by [cardano-init](https://github.com/input-output-hk/cardano-init) 0.6.1 |
| Gift-card example and its pause flag | `on-chain/validators/giftcard.ak`, `on-chain/lib/helpers.ak`, `on-chain/lib/protocol_settings.ak`, `off-chain/src/`, `spec/giftcard.md` | Generated by cardano-init; `protocol_settings.ak` is also read by the `brake` rule |

The gift-card example stays for now; the devnet end-to-end tests run both it
and Kaja's shop. The library is pre-release and not
audited; its validators ship precompiled in the npm package, so they are not in
`blueprint/plutus.json`.

## Network and secrets

The committed root [`.env`](.env) holds only `CARDANO_NETWORK`, which selects
the network (`preview`, `preprod` or `mainnet`). `just -f devnet/Justfile dev`
writes a local devnet's connection details to a git-ignored root `.env.local`,
not to `.env`. **Secrets never go in the committed file.** The test wallets'
recovery phrases (`MNEMONIC`, `OWNER_MNEMONIC`) and the provider key belong in
`off-chain/.env.local`, which is git-ignored; the tools never print them. Start
from [`off-chain/.env.example`](off-chain/.env.example).

Provider key names: the off-chain tools read `DEMETER_API_KEY` or
`BLOCKFROST_PROJECT_ID`; the site's service in `faucet/` reads
`DEMETER_PROJECT_ID`, and also accepts `DEMETER_API_KEY`.

## License

Apache-2.0: see [`LICENSE`](LICENSE).
