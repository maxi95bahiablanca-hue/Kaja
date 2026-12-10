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

A one-page site, in Spanish (Argentina) and English, following the browser's
language with an ES/EN switch (and marked so browsers do not machine-translate
it). It says first what Kaja is, for whom and what it costs, then shows the
safe opening as it moves up the screen (the page always scrolls freely), and
ends with a **guided trial**: a visitor with one browser wallet (Lace or
Eternl on preprod, test ADA from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)) runs a shop
end to end. Get test tUSD, open the safe, fill the manager's pocket, pay as
the manager, see the chain refuse an overspend and a payment under the brake,
and close the pocket. The manager is a key the app makes in the browser, so
one wallet is enough; a real manager can open the shop file the owner
downloads. Every transaction is built by the off-chain library, which loads
only when the wallet connects.

**No provider key is needed, and none is ever built into the site.** The app
reads the chain through Koios served from its own origin (see
[Hosting](#hosting)); `just frontend` does the same through Vite's proxy. A
visitor may still give a Blockfrost or Demeter preprod key under "Chain
access"; it stays in that browser. [`web/.env.example`](web/.env.example)
lists the only build setting, `VITE_KOIOS_URL`.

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

The site is static files plus a same-origin reverse proxy to Koios preprod.
Koios' public preprod endpoint does not send CORS headers to browsers, and
needs no key; served from the site's own origin it needs neither. Any web
server does; with Caddy:

```caddyfile
your.site {
	handle_path /koios/* {
		reverse_proxy https://preprod.koios.rest {
			header_up Host preprod.koios.rest
		}
	}
	handle {
		root * /path/to/web/dist
		file_server
	}
}
```

Build with `VITE_KOIOS_URL=/koios/api/v1` (or the proxy's full URL) and the
app uses it. Without `VITE_KOIOS_URL` the app falls back to Koios' public
endpoint, and visitors then need their own provider key.

**Measured** with Lighthouse 12 (mobile preset, headless Chrome, `vite preview`
of the static build), in both languages: Performance 100, Accessibility 100,
Best practices 100, SEO 100; first contentful paint 1.2 s, largest contentful
paint 1.3 s, total blocking time 0 ms, 106 KiB transferred. The initial
JavaScript is 59 KB gzipped; Mesh and the off-chain library (about 1.8 MB
gzipped) load when a wallet connects, and the safe's 73 frames (712 KB) when
it comes near the screen. Scrolling was checked with a mouse wheel and with
simulated touch: the page moves at every step and the safe closes again on
the way up.

Hero animation generated with Grok (xAI) by the team.

Screens at 360, 390 and 1280 pixels wide, Spanish and English (static build,
headless Chrome; no horizontal scrolling at any of them). The trial screens are
from a run on preprod with no provider key.

<p>
<img src="docs/screenshots/es-w360-hero.webp" width="180" alt="La portada a 360 px: qué es Kaja y para quién" />
<img src="docs/screenshots/es-w390-how-open.webp" width="180" alt="A 390 px: la caja abierta, con sus leyendas" />
<img src="docs/screenshots/es-w390-price.webp" width="180" alt="A 390 px: el precio, 10 USD por mes" />
<img src="docs/screenshots/es-w390-trial-refused.webp" width="180" alt="La prueba a 390 px: la cadena rechaza el gasto de más" />
</p>
<p>
<img src="docs/screenshots/en-w1280-hero.webp" width="420" alt="At 1280 px: what Kaja is, with the opened safe" />
<img src="docs/screenshots/en-w1280-trial.webp" width="420" alt="At 1280 px: the guided trial before connecting a wallet" />
</p>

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
| tUSD test stablecoin (minting policy) | `0db30015a6ae2e0e98e7e972d820ae1332ac83a431f4299307489599` |
| Reference-script store (`script_store`) | [`addr_test1wznuzpm03x…q76hf3`](https://preprod.cardanoscan.io/address/addr_test1wznuzpm03xfnkcgplqxznh29ma55dsa4awd0zajspmgye7cq76hf3) |
| Fee rate Settings (library `settings`), NFT policy | `128657ee199011b469283c9f82c82e2cddf1b0d62d04a9891bdb37f5` |
| Fee rate Settings UTxO | [`addr_test1wqfgv4lwrx…gzluwh`](https://preprod.cardanoscan.io/address/addr_test1wqfgv4lwrxgprdrf9q7flqkg9ckdmuds6cksf2vfr0dn0aggzluwh) (launched in [`92b9da96e5…`](https://preprod.cardanoscan.io/transaction/92b9da96e5f94bb057a7872d06ccd1043fbc3a4ca5000903a4f201c777f7b1a3)) |
| Protocol fee address (operator) | [`addr_test1qq3z8c65mr…agqjhs`](https://preprod.cardanoscan.io/address/addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs) |
| Demo shop: safe (library `smart_wallet`) | [`addr_test1wpeg39lxj3…k05tx3`](https://preprod.cardanoscan.io/address/addr_test1wpeg39lxj3rh4yn7zkjaz3np09pcqva0z2ezme4vqqtp0tck05tx3) |
| Demo shop: pocket (library `smart_wallet`, closed at the end of the demo) | [`addr_test1wruhdnsfde…yeya70`](https://preprod.cardanoscan.io/address/addr_test1wruhdnsfdez7c4h7t98sllk77qls7s835k5f7gn5xp8z7hcyeya70) |
| Demo shop: pause flag (library `settings_typed`), NFT policy | `ef3f4f722a210c6d838fda73a328de557d266b6831f37e001bf777e4` |
| Demo pocket rule `feeCap` (stake script hash) | `83ddaf01ae4ed9cc5f4281a47d7126b7815f5b0dfffc7bdd896b0e0c` |
| Demo pocket rule `dailyCap` (stake script hash) | `e6971d3f1f67086d730ac5777c7a0be7466caf185c515a1030ea97ff` |
| Demo pocket rule `suppliers` (stake script hash) | `cb075a44ddbc801d67777604320c69617e25559f53db6a3752fbfdd8` |
| Demo pocket rule `brake` (stake script hash) | `e051e43d5083ba832e62c8661a8678a9a39b528c361560f8f0605d57` |
| Demo pocket rule `paymentFee` (stake script hash) | `41da3a08835755dc2f59dc80e2c8604926cc36ae4ecc38830d6c6cf3` |

| Step | Transaction |
|---|---|
| Owner mints 1,000 tUSD from the test faucet | [`6e0058ba41…`](https://preprod.cardanoscan.io/transaction/6e0058ba41d36adc4e9ef9fb307824caf662ff55b4fe4b5f51f351e1c32586da) |
| Owner launches the shop's pause flag (library Settings) | [`e792f1e27a…`](https://preprod.cardanoscan.io/transaction/e792f1e27ad9e137e680347a392e9a310246759ef51a6653a33a941cb2f0c856) |
| Owner splits off ADA-only UTxOs (a wallet seed and collateral) | [`c1ca79a1cc…`](https://preprod.cardanoscan.io/transaction/c1ca79a1cc8107774e527224083ed7ef68cbb194992e4a4c439cd790bb644b6d) |
| Owner publishes the safe's scripts as reference scripts | [`82e83647c4…`](https://preprod.cardanoscan.io/transaction/82e83647c418354d8f84736a4dc9128e33fa818d624588b0d9f42e084402021d) |
| Owner publishes the safe's scripts as reference scripts | [`523782f379…`](https://preprod.cardanoscan.io/transaction/523782f379979a6af6e3bdf04f369f4821a3ddbe95eb94effeffe180e4609104) |
| Owner creates the safe (smart wallet, signer Settings, rules registered) | [`1d55346cbb…`](https://preprod.cardanoscan.io/transaction/1d55346cbbdc6551fd5278011c7e03fd77e3844bf2f071ebf58cbf76d2770c14) |
| Owner deposits 500 tUSD into the safe | [`841828bf4c…`](https://preprod.cardanoscan.io/transaction/841828bf4c888af7a63017f95b605e1791de2a74d530b594fb497de5a72f2a82) |
| Owner splits off ADA-only UTxOs (a wallet seed and collateral) | [`485e29aedc…`](https://preprod.cardanoscan.io/transaction/485e29aedc26cbd63070cab09cef236c142577011a7f243cc2622be4a2e2ba09) |
| Owner publishes the pocket's scripts as reference scripts | [`725177f893…`](https://preprod.cardanoscan.io/transaction/725177f89316a317764b21984187b3ee4956df732dad0b41916a89f0335b3843) |
| Owner publishes the pocket's scripts as reference scripts | [`c4c0bb67ec…`](https://preprod.cardanoscan.io/transaction/c4c0bb67ec8347a433fe1d6a27139eb5a22374d2be64be0f38ad43192ea31f0a) |
| Owner publishes the pocket's scripts as reference scripts | [`ebf105e18b…`](https://preprod.cardanoscan.io/transaction/ebf105e18b63dafb31d3364b4135f6d97fec9d72bd5cc1ab1816f4eb80f6d338) |
| Owner creates the pocket (smart wallet, signer Settings, rules registered) | [`4319abfc82…`](https://preprod.cardanoscan.io/transaction/4319abfc8244d27038933755d4672e529385ad134cb5eb5d58adb9ec86a18277) |
| Owner tops up the pocket with 100 tUSD from the safe, in one transaction | [`3aec9335dc…`](https://preprod.cardanoscan.io/transaction/3aec9335dcb2d2e613c146381beb5950664133325d3d577e96114069b3ebeaed) |
| Manager pays the supplier 30 tUSD (within the 50 tUSD daily cap; 1 % fee accrues) | [`d70371ce1f…`](https://preprod.cardanoscan.io/transaction/d70371ce1febeaac8b7ce16da6f8a09e32941997ea423a91f3a92a5db82283a9) |
| Manager tries 30 tUSD more the same day | refused: the `daily_cap_token` script fails, so no valid transaction exists |
| Manager tries to pay 5 tUSD to an unlisted address | refused: the `suppliers_only` script fails, so no valid transaction exists |
| Owner pulls the brake (pause proposed: binds at once) | [`e84f5f31c5…`](https://preprod.cardanoscan.io/transaction/e84f5f31c5e113171e16e8776c1ad1c2a35dde4deedbe2ad3ae8ace46a38fe89) |
| Manager tries to pay 19 tUSD while the pause is proposed | refused: the `brake` script fails, so no valid transaction exists |
| Owner applies the pause | [`8c3e8b3177…`](https://preprod.cardanoscan.io/transaction/8c3e8b3177f610c21b07c52fd8b8d264ba9699e980df6f2a0b4990522669444c) |
| Owner proposes the release | [`42f51cf268…`](https://preprod.cardanoscan.io/transaction/42f51cf26869fa5c690b6c91e995394bca30c5f6e42cfa0aa447502bd348ed56) |
| Manager tries to pay 19 tUSD while only the release is proposed | refused: the `brake` script fails, so no valid transaction exists |
| Owner applies the release | [`19961147c1…`](https://preprod.cardanoscan.io/transaction/19961147c1d3308904792fca82aaa0331131bc9033105f8df7b5a77e383cb3c6) |
| Manager pays the supplier 19 tUSD; the fee owed reaches the threshold and is settled to the protocol | [`a9fa10bfd7…`](https://preprod.cardanoscan.io/transaction/a9fa10bfd75b144d0d34bd0b50e68d226e21e10df108b530e4d16812ae391763) |
| Owner adds a supplier to the pocket's list | [`b7c63e8d4f…`](https://preprod.cardanoscan.io/transaction/b7c63e8d4fb80c9543ab952a86892843ff2fa1a20f17db9f09b27cb9e90ddf86) |
| Owner pays the new supplier 10 tUSD past the day's cap (the fee still accrues) | [`2c2567e4ed…`](https://preprod.cardanoscan.io/transaction/2c2567e4edb1ff3085f389ca33a12d4fc2a0a837ae78081728bebb28cafaa4cd) |
| Owner closes the pocket and takes what is left | [`f09b2eaccb…`](https://preprod.cardanoscan.io/transaction/f09b2eaccbca415d58562e4d2ca3616e9097a107660d00f14e5496ad8a32399b) |
| Owner takes back the ADA of the pocket's reference scripts | [`5d72bb8d41…`](https://preprod.cardanoscan.io/transaction/5d72bb8d41de7c95cb5f6b6714f66a459437d3b2bc66bf5e3a7897ef54f0cd33) |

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
| Smart wallet (the safe and each pocket), Settings for each wallet's signers and for the protocol's fee rate, `asset_deposit_allow_list`, `fee_cap` | The same npm dependency | ContractsLibrary, unmodified. In use: Kaja's builders create, fund, spend and close wallets with the library's transaction parts. |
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
