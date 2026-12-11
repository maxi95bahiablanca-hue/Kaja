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

## Status

Only what is built and tested is listed as done.

| Part | State |
|---|---|
| Specification: actors, rules, invariants, threat model | Done: [`spec/kaja.md`](spec/kaja.md) |
| Rule R3 `brake`, the panic brake | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/) |
| Rule R1 `daily_cap_token`, the daily cap per token | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/) |
| Rule R2 `suppliers_only`, the supplier allow-list | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/); installed in every pocket |
| The subscription: 10 USD a month per safe, the first month free, +5 USD for every 6,000 USD the safe loads into pockets in the month, collected by the top-up that crosses it; 7 days of grace; prices in a Settings instance with 30 days' notice, under ceilings fixed in each safe (`subscription` on the safe, `subscription_gate` and `deposit_from_safe` on every pocket) | Done and tested, with mutants: [`on-chain/validators/kaja/`](on-chain/validators/kaja/), [spec §7.7](spec/kaja.md#77-the-subscription-implemented) |
| Scheduled payments (`scheduled_payment`): rent, wages, regular suppliers paid on their date; anyone may execute an installment once it is due and it can only reach the beneficiary; the owner cancels | Done and tested, with mutants; executed on preprod by the faucet's executor: [`on-chain/validators/kaja/scheduled_payment.ak`](on-chain/validators/kaja/scheduled_payment.ak), [spec §7.8](spec/kaja.md#78-scheduled_payment-implemented) |
| `pocket_rules`: a pocket's rules (R1, R2, R3, the subscription gate, the fee bound) as one script. A manager's payment drops from 0.75–0.78 ADA to 0.50–0.51 ADA in fees (measured on the devnet with preprod's fee parameters). New pockets use it; older pockets keep their five scripts | Done and tested, with mutants; run end to end on the devnet: [`on-chain/validators/kaja/pocket_rules.ak`](on-chain/validators/kaja/pocket_rules.ak), [spec §7.9](spec/kaja.md#79-pocket_rules-a-pockets-rules-as-one-script-implemented) |
| Paying by link: the owner sends money from the safe to anyone, with no wallet and no registration needed; the link opens the app, which makes a wallet in the browser, and the recipient receives it with one tap (the fee comes out of the link). The owner can take it back while nobody has used it. A bank alias, CBU or CVU typed where an ADA Handle goes is recognized and leads here | Done and run end to end on the devnet: a native script, no validator of ours ([spec §7.10](spec/kaja.md#710-paying-by-link-implemented-no-validator-of-ours)) |
| Test tokens `tUSD` (dollar) and `tARS` (peso) for devnet and preprod (faucets, no value); a safe's currency is a parameter | Minting policies done and tested: [`on-chain/validators/kaja/tusd.ak`](on-chain/validators/kaja/tusd.ak), [`tars.ak`](on-chain/validators/kaja/tars.ak) |
| Transactions: create the safe (with its subscription) and a pocket with all its rules, deposit, top up a pocket from the safe (paying the subscription when due), pay months ahead, pay a supplier, pause and release, edit the suppliers, close a pocket and take back its scripts' ADA | Built and run end to end on a local devnet: [`off-chain/src/kaja/`](off-chain/src/kaja/) |
| Other transactions (scheduled payments, changing a manager or a rule) | Planned |
| Web app: a guided tour with one browser wallet (test tUSD, create a shop, fill the pocket, pay as the manager, the chain refusing an overspend and a payment under the brake, close the pocket) | Built: [`web/`](web/), `just frontend`; the whole tour run on preprod in a headless browser (see [Web app](#web-app)) |
| Preprod deployment | Deployed: see [Preprod deployment](#preprod-deployment) |

## Team

- **Maxi Fraggetta**: product owner, shop-software operator.
- Built with Claude Code (Anthropic) as AI pair programmer.

## Build and test

Requirements: [`just`](https://just.systems), [Aiken](https://aiken-lang.org)
v1.1.24, Node.js 22 or later and, for the devnet end-to-end test,
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`).
`cardano-init doctor` reports what is missing.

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

Each component has its own `Justfile` (`on-chain/`, `off-chain/`, `web/`, `devnet/`);
`just -f <dir>/Justfile --list` shows its targets. [`AGENTS.md`](AGENTS.md)
describes how the components fit together.

## Web app

Hosted frontend: https://kaja.metaboss.com.ar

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
  the app; captures of the real app in phone frames, a slot for a short
  video, nothing technical (the footer links here, "For developers").
- **The app** (`/app.html`), mobile first. Enter without an account (a key
  made and kept in that browser, test network only) or with a browser wallet
  (Lace, Eternl). A new business names its safe; the app opens it on chain
  (its brake and the safe, with the subscription's first month free) and, on
  the test network, funds it: test ADA from the site's faucet
  ([`faucet/`](faucet/)) and 1,000 test dollars into the safe. Then one panel:
  the safe's balance; **Load**, **Pay** (to anyone, from the safe or from a
  manager's pocket, with an optional description that goes into the
  transaction's metadata, CIP-20), **Team** (give a manager a pocket with a
  daily budget and approved suppliers, move money into it, edit its
  suppliers, close it); the managers with what each has left today; every
  operation as one row that changes state; the brake as one switch; and under
  **More** the subscription (paid until, loaded this month, next step), the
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
# output: web/dist/  (index.html, assets/, hero/; no server code, no secrets)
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
		root * /path/to/web/dist
		file_server
	}
}
```

Build the web with `VITE_CHAIN_URL=/grifo/chain VITE_FAUCET_URL=/grifo`, and
run the service with the provider key in its environment
(`DEMETER_PROJECT_ID`) and its wallet file (see its README). Without
`VITE_CHAIN_URL` the app reads the chain through Koios (`VITE_KOIOS_URL`, a
same-origin proxy to Koios preprod), whose public tier is one shared quota
for every visitor behind the proxy.

Screens at 390 pixels wide, from runs on preprod in headless Chrome with no
wallet extension, and the site at 1280:

<p>
<img src="docs/screenshots/app-entry.webp" width="180" alt="La entrada de la app" />
<img src="docs/screenshots/app-owner.webp" width="180" alt="El panel del dueño, con un pedido de aprobación" />
<img src="docs/screenshots/app-pay.webp" width="180" alt="Pagar desde la caja, con una descripción" />
<img src="docs/screenshots/app-invite.webp" width="180" alt="El encargado abre la invitación" />
<img src="docs/screenshots/app-manager.webp" width="180" alt="El panel del encargado: disponible hoy y su pedido aprobado" />
</p>
<p><img src="docs/screenshots/site-1280.webp" width="640" alt="The site at 1280 px" /></p>

## Preprod deployment

Kaja is deployed on the **preprod** test network. What a deployment consists
of is [`deployments/preprod.json`](deployments/preprod.json): the protocol's
dollar prices (a ContractsLibrary Settings instance: 10 tUSD a month, 5 tUSD
per 6,000 tUSD loaded, 30 days' notice before a change), the tUSD and tARS test
tokens and the reference-script store. Each shop's safe and pockets are
created by the shop itself, from these. Prices in pesos are not deployed: they
wait for a peso stablecoin on Cardano and for the owner's numbers.

To deploy your own instance, or check this one (Node 22, `just`, a preprod
provider key and a test wallet with tADA from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)):

```bash
just build
cp off-chain/.env.example off-chain/.env.local   # fill in the key and the test wallets
cd off-chain
just verify-preprod          # deployments/preprod.json against the validators and the chain
just deploy-preprod --again  # your own price Settings (rewrites deployments/preprod.json)
just demo-preprod            # a whole shop once, about half an hour (writes deployments/preprod-demo.json)
```

The demo shop below ran once on preprod with `just demo-preprod`: a safe, a
manager's pocket with all five rules, a top-up in the free first month, a
month paid ahead, payments within the rules, the chain's refusals (including
a deposit into the pocket from outside the safe), the brake, a top-up that
crosses 6,000 tUSD and pays the 5 tUSD step in the same transaction, the owner
editing the suppliers, closing the pocket and taking back its scripts' ADA. A refusal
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
| Demo shop: safe (library `smart_wallet`) | [`addr_test1wztw0x3ql8…84t90x`](https://preprod.cardanoscan.io/address/addr_test1wztw0x3ql8kayv86srefzcrczcvlv57r4lfx6gss23aeqmq84t90x) |
| Demo shop: pocket (library `smart_wallet`, closed at the end of the demo) | [`addr_test1wq9z66249s…2cnyn8`](https://preprod.cardanoscan.io/address/addr_test1wq9z66249sgcqqr5t4s7t3afr3zgsatqw7kgf5h9jm94cwc2cnyn8) |
| Demo shop: pause flag (library `settings_typed`), NFT policy | `613f6a423287a41099f2deb3e5e92f95d854343762fb092cfbe781e5` |
| Demo safe rule `subscription` (stake script hash) | `8d909907b836472806cf419f383658342dc8a5302fa572cd6059a02d` |
| Demo pocket rule `feeCap` (stake script hash) | `46d9c6ff94fcb81b42801afe390af64df70c855e43b826251621c365` |
| Demo pocket rule `dailyCap` (stake script hash) | `2a903acb4d63d28a7a978ed2b46130e72c95c2a63eca220fcdd9df6f` |
| Demo pocket rule `suppliers` (stake script hash) | `5d6461a62dcb3b6ee49a8f12156a3c6d38121998d46be0f78429e705` |
| Demo pocket rule `brake` (stake script hash) | `53f201e73b8ae21c79559c37cfc07c153d3a0e135460929c7a5a8cec` |
| Demo pocket rule `gate` (stake script hash) | `d0dfd33c94e44195666ed336b1e62c6208e130e7c09a14e8417240b6` |

| Step | Transaction |
|---|---|
| Owner mints 1,000 tUSD from the test faucet (1 of 7) | [`82a17c9f83…`](https://preprod.cardanoscan.io/transaction/82a17c9f83e43ce13fd1bf9d4ea0a5460c70cde92f363c69111880e2ef626822) |
| Owner mints 1,000 tUSD from the test faucet (2 of 7) | [`4c32b367c1…`](https://preprod.cardanoscan.io/transaction/4c32b367c1ec271e3fd778b45226ec1c7cfb53634ceb9dd1727eec49a6dadf46) |
| Owner mints 1,000 tUSD from the test faucet (3 of 7) | [`12c9f8837a…`](https://preprod.cardanoscan.io/transaction/12c9f8837aca803c477bda247ac49b9a74447ba50e1dcf6e8a6f8fe5b37b6663) |
| Owner mints 1,000 tUSD from the test faucet (4 of 7) | [`970f6b628f…`](https://preprod.cardanoscan.io/transaction/970f6b628fc1bf0943a8ce93ef860965e8f4aaf1c3a46c1ef0d9755aaa1c1338) |
| Owner mints 1,000 tUSD from the test faucet (5 of 7) | [`a24bfe6a82…`](https://preprod.cardanoscan.io/transaction/a24bfe6a82d33d50ac318ba22b41ad93626483a3932ccd77db25d38637641213) |
| Owner mints 1,000 tUSD from the test faucet (6 of 7) | [`0c6a1f8a0d…`](https://preprod.cardanoscan.io/transaction/0c6a1f8a0d38b231832d12a8edfd1a9dc7dd70e66aabc21dc653a358fe17136b) |
| Owner mints 1,000 tUSD from the test faucet (7 of 7) | [`a48dce22a2…`](https://preprod.cardanoscan.io/transaction/a48dce22a2dab47770167de6a1ab6cdfe3be7f91dffde1cea3a4278df502f852) |
| Owner launches the shop's pause flag (library Settings) | [`3ac70801b3…`](https://preprod.cardanoscan.io/transaction/3ac70801b38ac6a105bf8a792d7beb24b0bc229acf06c31ec220b51aef6ee887) |
| Owner splits off ADA-only UTxOs (a wallet seed and collateral) | [`662ccc6d4b…`](https://preprod.cardanoscan.io/transaction/662ccc6d4b6f886733afd34eb64affb3738cbd2062c34425cb570a1910abcbbc) |
| Owner publishes the safe's scripts as reference scripts | [`110c483a9a…`](https://preprod.cardanoscan.io/transaction/110c483a9a3ca9601ddf749552e6c0f9455c9487130ec8fb449e31232a33e538) |
| Owner publishes the safe's scripts as reference scripts | [`b53c97c5f0…`](https://preprod.cardanoscan.io/transaction/b53c97c5f0aca18877ca2bc88a95ff1873b67c14d435a1919f277d2f21fc46f3) |
| Owner creates the safe (smart wallet, signer Settings, subscription: first month free) | [`50c5887a37…`](https://preprod.cardanoscan.io/transaction/50c5887a372004029854f8918e9a48266a095e8d40a2a076f4357d7d263571fc) |
| Owner deposits 6,900 tUSD into the safe | [`204ff47e54…`](https://preprod.cardanoscan.io/transaction/204ff47e5471aadf2ed9d535d504e56a7ac815ba8dbe4c8ca4d11aa2148c4fdc) |
| Owner publishes the pocket's scripts as reference scripts | [`16a86b41ff…`](https://preprod.cardanoscan.io/transaction/16a86b41ffdcc7e5a31e491ae35814b87ec5140a12c48b2adb71d5282863e10e) |
| Owner publishes the pocket's scripts as reference scripts | [`6edfa1b985…`](https://preprod.cardanoscan.io/transaction/6edfa1b985906a716b43261b99704ee837a73b0869a551487da6068d464b07b2) |
| Owner publishes the pocket's scripts as reference scripts | [`1216c1133e…`](https://preprod.cardanoscan.io/transaction/1216c1133e3ce4011edd88f7d4fa1657b49adc9fc80e98c773d8024305b8173f) |
| Owner creates the manager's pocket (smart wallet, signer Settings, rules registered) | [`332ae27ccb…`](https://preprod.cardanoscan.io/transaction/332ae27ccb769211ddb21ece22e9e9f3647210927c647f46899b602377776d99) |
| Owner tops up the pocket with 100 tUSD from the safe (first month: nothing to pay) | [`af31ba65c8…`](https://preprod.cardanoscan.io/transaction/af31ba65c862c8f46b9f9b76d908b0660cefb6cf6d11328d99f364de5073b2ef) |
| Owner pays one month ahead: 10 tUSD to the protocol | [`9ef3dcf309…`](https://preprod.cardanoscan.io/transaction/9ef3dcf309b68d9ccf70259977f8ac5d352f6a7723e8eafa90b9caac29592b70) |
| Manager pays the supplier 30 tUSD (within the 50 tUSD daily cap) | [`1cd4b47907…`](https://preprod.cardanoscan.io/transaction/1cd4b47907c6994291bca03aef2a494c52bb95fd14d0d9d5567be6c8f07ca268) |
| Manager tries 30 tUSD more the same day | refused: the `daily_cap_token` script fails, so no valid transaction exists |
| Manager tries to pay 5 tUSD to an unlisted address | refused: the `suppliers_only` script fails, so no valid transaction exists |
| Owner tries to put 10 tUSD into the pocket from outside the safe (it would not be counted) | refused: the `deposit_from_safe` script fails, so no valid transaction exists |
| Owner pulls the brake (pause proposed: binds at once) | [`4f3d54457e…`](https://preprod.cardanoscan.io/transaction/4f3d54457e9e2f3f54e625061cc9c17af0c096430777288c19f2da58f82e5b96) |
| Manager tries to pay 19 tUSD while the pause is proposed | refused: the `brake` script fails, so no valid transaction exists |
| Owner applies the pause | [`0d7f0e114f…`](https://preprod.cardanoscan.io/transaction/0d7f0e114f1b1f0602d7150a59b8021c6988549141d178a8482e40d9ef9087dc) |
| Owner proposes the release | [`b64ae4ca98…`](https://preprod.cardanoscan.io/transaction/b64ae4ca9821ae0edd2ead9c728231f62eb23633106f1c5b9ddc91711fbb6de4) |
| Manager tries to pay 19 tUSD while only the release is proposed | refused: the `brake` script fails, so no valid transaction exists |
| Owner applies the release | [`9a4e4224f8…`](https://preprod.cardanoscan.io/transaction/9a4e4224f8b0c6fcb5d1feba6980ee9fdaa2462085ce5335928f4ebfbb8b1fd7) |
| Manager pays the supplier 19 tUSD | [`364fe088a4…`](https://preprod.cardanoscan.io/transaction/364fe088a4acfe1b903262322ad814ac1f0dc88723931056e2c6a2d001357897) |
| Owner tops up the pocket with 5,950 tUSD: the month's loading crosses 6,000 tUSD and the same transaction pays 5 tUSD | [`c1ec0541fa…`](https://preprod.cardanoscan.io/transaction/c1ec0541fac0949031a9cc77e7bc0412248550fa8fe98714a24a34865b747d5b) |
| Owner adds a supplier to the pocket's list | [`37468f5e87…`](https://preprod.cardanoscan.io/transaction/37468f5e873ba295d7db9d36dc25f135843be54008d3128ac6b2aecd8c15abf7) |
| Owner pays the new supplier 10 tUSD past the day's cap | [`7637234090…`](https://preprod.cardanoscan.io/transaction/7637234090f517e83e8b6a63138f1d09613e2644c2546a107679df3b0f29c59b) |
| Owner closes the pocket and takes what is left | [`dc8ea29f9c…`](https://preprod.cardanoscan.io/transaction/dc8ea29f9cf9e44faab38c5869b763c43e76179b2925d435e145465dee341ffe) |
| Owner takes back the ADA of the pocket's reference scripts | [`35475428b5…`](https://preprod.cardanoscan.io/transaction/35475428b5c05d5fdcb3413929b377266d6a179e046987e02519b92d18a80139) |

The protocol's address received 15 tUSD from this shop: the month paid ahead (10) and the step crossed at 6,000 tUSD (5). (The record's `protocolReceivedTusd` also counts 0.49 tUSD left there by the previous deployment's fee.)

## What is ours, and what comes from the template and ContractsLibrary

Kaja's own protocol is the spending rules. ContractsLibrary provides what they
plug into, and the cardano-init template provides the project around them.

| What | Where | Origin |
|---|---|---|
| The spending rules, the reference-script store, the test token, their tests and fixtures, and the mutation check | `on-chain/validators/kaja/`, `on-chain/lib/kaja/`, `on-chain/scripts/` | Written for this project |
| Kaja's transaction builders and their tests | `off-chain/src/kaja/` | Written for this project |
| The preprod deployment tool and the deployment records | `off-chain/src/kaja-cli.ts`, `deployments/` | Written for this project |
| The web app | `web/` | Written for this project (Vite, React and MeshJS as dependencies) |
| The Kaja specification | `spec/kaja.md` | Written for this project |
| The delegated-script framework, authorization and Settings helpers the rules are built on | Aiken dependency `input-output-hk/contracts-library-aiken` v0.2.0 | [ContractsLibrary](https://github.com/input-output-hk/contracts-library), unmodified. In use and tested. |
| Settings, holding the pause flag the `brake` rule reads | npm dependency `@contracts-library/meshjs` 0.2.0 (precompiled validators) | ContractsLibrary, unmodified. In use: the devnet end-to-end test launches it and flips the flag. |
| Smart wallet (the safe and each pocket), Settings for each wallet's signers and for the protocol's prices, `asset_deposit_allow_list`, `fee_cap` | The same npm dependency | ContractsLibrary, unmodified. In use: Kaja's builders create, fund, spend and close wallets with the library's transaction parts. |
| `UpdatePermissions` as the way to replace a rule, vesting for scheduled payments | The same npm dependency | ContractsLibrary. Planned: not wired yet. |
| Project layout, build and test wiring, devnet driver | `Justfile`, `*/Justfile`, `devnet/`, `AGENTS.md`, `off-chain/scripts/` | Generated by [cardano-init](https://github.com/input-output-hk/cardano-init) 0.6.1 |
| Gift-card example and its pause flag | `on-chain/validators/giftcard.ak`, `on-chain/lib/helpers.ak`, `on-chain/lib/protocol_settings.ak`, `off-chain/src/`, `spec/giftcard.md` | Generated by cardano-init; `protocol_settings.ak` is also read by the `brake` rule |

The gift-card example stays for now; the devnet end-to-end tests run both it
and Kaja's shop. The library is pre-release and not
audited; its validators ship precompiled in the npm package, so they are not in
`blueprint/plutus.json`.

## Network and secrets

`CARDANO_NETWORK` in the committed root [`.env`](.env) selects the network
(`preview`, `preprod` or `mainnet`); the other keys there are connection
details a local devnet fills in. **Secrets never go in that file.** The
provider key (`DEMETER_API_KEY` or `BLOCKFROST_PROJECT_ID`) and the test
wallets' recovery phrases (`MNEMONIC`, `OWNER_MNEMONIC`) belong in
`off-chain/.env.local`, which is git-ignored; the tools never print them. Start from
[`off-chain/.env.example`](off-chain/.env.example).
