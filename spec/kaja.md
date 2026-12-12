# Kaja: the shop's digital safe

> **Status: draft.** Built during the Cardano DevX Hackathon (10–13 December
> 2026). Testnet only, not audited. This document states *what* the protocol
> does and why it is safe; the code is right when it matches it. Section 2 says
> which parts exist at this commit.

## 1. Summary

A small business keeps its money in a **safe** that only the owner can open,
and hands each manager a **pocket**: a small, separately funded wallet the
manager can spend from alone, but only inside rules the owner chose and the
chain enforces:

- a **daily cap per token**, counted on the token itself (a stablecoin), not
  only on ADA;
- payments **to listed suppliers only**;
- a **panic brake** the owner can pull for every pocket at once.

It is the petty-cash box every shop already knows, with the difference that
the limits do not depend on trusting the person holding it. The worst a
manager, or whoever steals a manager's key, can do is bounded by the pocket and
its rules. The safe stays behind the owner's signature.

Kaja is non-custodial. Every UTxO sits at a script address parameterised by the
shop's own credentials. No operator key appears in any validator parameter:
nobody else can move the funds, and nobody else can freeze them.

### How it is built

The safe and every pocket are instances of the `smart_wallet` contract from
IOG's [contracts-library](https://github.com/input-output-hk/contracts-library),
used unmodified. Who may sign for each wallet (its M-of-N floor) lives in a
library `settings` instance, and the pause flag in a `settings_typed` instance.
The Kaja rules are **delegated withdraw-0 scripts** plugged into each pocket's
`spenders` map, written against the library's `smart_wallet/withdrawal`
framework. The library runs every delegated script on every spend, so a rule
cannot be skipped. Those scripts together are larger than a transaction may
be, so each wallet's scripts are published once as reference scripts, in
outputs that the owner can always take back (`script_store`, §7.6).

### What the library ships and what Kaja adds

The library already ships spending rules. Three of them come close to what a
shop needs and stop short of it, by their own documentation:

| Library rule | What it does | Why a shop needs more |
|---|---|---|
| `lovelace_spending_limit`, `lovelace_spending_period_limit` | Cap the wallet's ADA outflow | The smart-wallet spec (§8): "native tokens are not counted and can leave in any amount". A shop's money is a stablecoin, which is a native token. |
| `full_recipient_allow_list`, `payment_staking_allow_list` | Every output outside the wallet must go to a listed address | That includes the fee payer's change. The usage guide: "allow-lists must include the transaction's change output". Listing the manager's own address so that change works also lets the manager pay the pocket's funds to that address. |
| the same allow-lists | The list is a script parameter | Adding a supplier changes the script hash: unregister the old script and register a new one. |

Kaja adds three rules for the shop, and the subscription that pays for the
service, and reuses everything else:

| Rule | Adds |
|---|---|
| `daily_cap_token` (R1) | A per-period cap on the net outflow of one chosen asset, any policy, with state. |
| `suppliers_only` (R2) | An allow-list that counts only value leaving the pocket, per asset, so a manager's own change is fine and a disguised self-payment is not. The list is state, so the owner edits it with one transaction. |
| `brake` (R3) | A pause the owner engages with one transaction, for all pockets, read from a library Settings UTxO. |
| `subscription`, `subscription_gate`, `deposit_from_safe` (§7.7) | A subscription per 30-day period measured on the safe: the stablecoin that leaves the safe into other scripts (pockets, scheduled payments, payment links), the lots that crosses, paid in the transaction that crosses them; pockets stop after the grace period. |

## 2. Status at this commit

| Part | Origin | Status |
|---|---|---|
| `smart_wallet` (safe and pockets) | contracts-library, precompiled in `@contracts-library/meshjs` | **In use**: Kaja's builders mint the safe and a pocket, deposit into a pocket and spend from it (devnet end-to-end test) |
| `settings` (wallet floors), `settings_typed` (pause flag) | contracts-library | **In use**: each wallet's floor is launched in the transaction that mints it; the pause flag is launched by the scaffold's off-chain code and read by `brake` |
| `asset_deposit_allow_list` | contracts-library | **In use**: a depositor of every wallet, allowing ADA and the wallet's currency |
| `fee_cap` | contracts-library | **In use**: on the safe and on every pocket, with a 5 ADA bound |
| `lovelace_spending_period_limit` | contracts-library | Not wired yet |
| `linear_vesting` | contracts-library | Not used: scheduled payments run on Kaja's own `scheduled_payment` (§7.8) |
| `lib/protocol_settings.ak` (`ProtocolSettings { pause_protocol }`) | cardano-init scaffold | In use by `brake` |
| **R3 `brake`** | Kaja, `on-chain/validators/kaja/brake.ak` | **Implemented and tested** |
| **R1 `daily_cap_token`** | Kaja, `on-chain/validators/kaja/daily_cap_token.ak` | **Implemented and tested** |
| **R2 `suppliers_only`** | Kaja, `on-chain/validators/kaja/suppliers_only.ak` | **Implemented and tested**, installed in every pocket |
| **The subscription**: `subscription` (on the safe), `subscription_gate` and `deposit_from_safe` (on every pocket) | Kaja, `on-chain/validators/kaja/`, shared code in `on-chain/lib/kaja/billing.ak` | **Implemented and tested**, installed in every safe and pocket |
| **`scheduled_payment`** (payments that make themselves on their date) | Kaja, `on-chain/validators/kaja/scheduled_payment.ak` | **Implemented and tested**; executed on preprod by the faucet's executor (`keep()` in `faucet/server.mjs`). Earlier versions v0 and v1 are retired (`on-chain/validators/kaja/legacy/`); the app lists them for their owners to cancel |
| **`pocket_rules`** (R1, R2, R3, the gate and the fee bound as one script; shared code in `on-chain/lib/kaja/rules.ak`) | Kaja, `on-chain/validators/kaja/pocket_rules.ak` | **Implemented and tested**; every new pocket runs it instead of the five separate scripts (§7.9) |
| **R4 `tusd`, `tars`** (test dollar and test peso) | Kaja, `on-chain/validators/kaja/tusd.ak`, `tars.ak` | **Minting policies implemented and tested**; both minted on preprod (1,000 tARS in `bf05544f92266ef2d3f12058033a63cd01a643659209e5e4e91fe09fce7f6142`) |
| **`script_store`** (reference scripts) | Kaja, `on-chain/validators/kaja/script_store.ak` | **Implemented and tested** |
| **Off-chain: launch the prices; create the safe (with its subscription) and a pocket with all its rules; deposit into the safe; top up a pocket from the safe (paying any lot it crosses, and the base when due); pay the subscription ahead; pay from a pocket; pause and release; edit the suppliers; close a pocket; take back the reference scripts' ADA; schedule a payment, execute and cancel it; send, claim and take back a payment by link** | Kaja, `off-chain/src/kaja/` | **Built; exercised end to end on the devnet**, the subscription with a period of four minutes |
| **Preprod deployment** (`deployments/preprod.json`: the dollar price Settings, tUSD, tARS, the script store; `just deploy-preprod`, `just verify-preprod`) and a whole shop run once on preprod (`deployments/preprod-demo.json`, `just demo-preprod`) | Kaja, `off-chain/src/kaja-cli.ts` | **Deployed; the demo's transactions are listed in the README** |
| **Web app** (`web/`, `just frontend`): the site, and the app (`app.html`): enter without an account (a browser key, test network only) or with a wallet; open the safe; load, pay (with a CIP-20 note), give managers pockets by invitation, approve their requests, the brake, the subscription; the manager's own panel | Kaja | **Built; run end to end on preprod with two browsers and no wallet extension** |
| **Server side of the app** (`faucet/`): test-ADA faucet, the shared board (invitations and requests, public data only) and an allow-listed chain pass-through that keeps the provider key on the server | Kaja | **Built and tested** |
| Other off-chain actions (changing a manager or a rule, changing the prices) | Kaja | Not built |
| Gift-card example (`giftcard.ak`, [`giftcard.md`](giftcard.md)) | cardano-init scaffold | Still present; it is removed when Kaja's own transactions replace it |

## 3. Who uses this, and who pays

**The customer is the owner of a business that runs, or wants to run, on
dollars, with employees who handle money**: an importer, a distributor that
pays suppliers in dollars, a remote team, a shop in the region that prices in
dollars. Today that owner has two options
for paying suppliers when not on the premises. Make every payment personally,
so suppliers wait; or hand someone the bank login or the cash, so the only
limit is trust.

- The **owner** is the customer: the one who decides to use Kaja, sets the
  rules, and pays for it.
- **Managers** are users. They pay suppliers from a phone, inside the limits,
  without calling the owner.
- **Suppliers** need nothing but an address. They are paid in a stablecoin.

A shop that lives in pesos is not the customer today: it would convert pesos to
dollars and back on every payment. A safe's currency is a parameter, so Kaja
takes a peso stablecoin the day one exists on Cardano (the test peso `tARS`
is minted on preprod for trying it: 1,000 tARS in
`bf05544f92266ef2d3f12058033a63cd01a643659209e5e4e91fe09fce7f6142`); none
does at this writing.

Why the owner would choose it over what exists: the limits are enforced by the
ledger rather than by trust in a person; the funds never leave the business's
own control; and the owner can stop everything with one transaction.

**Why now.** AlphaGrowth's DeFi audit, as cited in the hackathon kickoff deck,
scores Cardano 51.3 / 100, with "Multisig & treasury" at 43.8 and "Wallets" at
50.0 among its weakest categories. The same deck lists "Business smart
accounts" (smart wallet, settings) and "Team treasury and payroll" (smart
wallet, vesting) among the dApps to build in those categories.

Accounts with per-person permissions and spending limits are established
practice elsewhere: spending-limit modules on multisignature wallets, and
company expense management outside crypto. On Cardano the building blocks now
exist in the contracts-library. Kaja assembles them into that kind of account
for the smallest kind of business: one owner, a few managers, no crypto team.

The dollar it needs is there: Circle's USDCx, backed 1:1 by USDC through
Circle's xReserve, went live on Cardano mainnet on 27 February 2026
([Cardano Foundation](https://cardanofoundation.org/blog/usdcx-live-cardano-mainnet),
[Circle](https://www.circle.com/blog/usdcx-on-cardano-now-available-via-circle-xreserve)).
A native peso does not exist on Cardano yet.

**How Kaja earns.** By a subscription per safe, per 30-day period (fixed
periods, not calendar months), measured on the safe itself, and by nothing
else: no share of payments. For a safe in dollars, as the owner set it:

- **10 USD per period**, whatever the shop moves; **the first period is
  free**;
- **+5 USD for every 6,000 USD** of the stablecoin that leaves the safe into
  other scripts in the period (pockets, scheduled payments and payment links;
  each script counted on its own, only where it gains: `net_into_other_scripts`
  in `on-chain/lib/kaja/billing.ak`), at 6,000, 12,000, 18,000 and so on,
  collected automatically by the transaction that crosses each step;
- the base is paid by the **first operation of the safe** after the paid
  period ends, and periods can be **paid ahead**;
- **7 days of grace**: managers keep paying from their pockets for 7 days
  after the paid period ends; then the pockets stop for managers until the
  owner's next operation on the safe pays the period. The owner is never
  stopped, and can always take everything back (K8).

The prices live in a library Settings instance (`KAJA_USD_PRICES` in
`off-chain/src/kaja/protocol.ts`), so a change is on chain for **30 days**
before it applies. Each safe fixes **ceilings** in its own rule when it is
created: base at most 10, a step at most 5, a step of at least 6,000. The
operator can lower prices but never exceed them.

For a safe in pesos, when a peso stablecoin exists (provisional; the owner
sets the numbers): the step is fixed at 10,000,000 ARS, the operator publishes
the base and the step price in pesos in a separate Settings instance with the
same 30 days' notice, and a peso safe's ceilings are 3 times the prices in
force when it is created (`ceilingsFor`). The amount in pesos is set by the
operator; the notice, the ceilings, paying ahead at the current price and
leaving at any time are what bound it (§10). No peso prices are deployed.

**What a shop puts up, besides the subscription.** Measured on the Yaci DevKit devnet
with its default protocol parameters, by the end-to-end test
(`off-chain/src/kaja/shop.integration.test.ts`, which logs these figures:
the owner's ADA before and after each step, the reference outputs' ADA, and
the fee and execution units of the built payment), unless a figure says
otherwise.

- **ADA held per pocket, recoverable:** creating a pocket with its five rules
  as separate scripts (the older layout) took 136.31 ADA from the owner.
  117.75 ADA of it sit in the pocket's eight
  reference-script outputs, which the owner takes back after closing the
  pocket (117.16 ADA came back in the test; the difference is that
  transaction's fee). Most of the rest is the stake-registration deposits of
  the rules, refunded when the pocket is closed, and the minimum ADA of the
  pocket's and its floor's UTxOs. The unrecoverable part is the creating
  transactions' network fees.
- **Network cost per payment:** with `pocket_rules` (every new pocket), a
  manager's payment pays a network fee of 0.50 to 0.51 ADA (0.499 to 0.510
  ADA, 1,046 bytes, measured on the devnet with preprod's fee parameters,
  §7.9), against 0.75 to 0.78 ADA (0.748 to 0.782) with the older five
  separate scripts. It is paid in ADA by whoever signs it, not by the pocket.
  On preprod, the demo shop's two manager payments, with `pocket_rules`, paid
  0.512 ADA each (`deployments/preprod-demo.json`).

Because the protocol is non-custodial, the owner can always remove a rule or
close a pocket. Revenue therefore depends on the service being worth paying
for, not on control over the funds.

## 4. Actors

| Actor | Credential | Powers |
|---|---|---|
| **Owner** | `owner`: a key in the base case; any `Credential` the library's `authorization.is_authorized` accepts | `admin` of the safe and of every pocket (create, change rules, close). Sole member of the safe's floor. Administrator of every Settings instance. Approving a pocket transaction lifts the rules for that transaction. |
| **Manager** | A verification key, member of one pocket's floor | Spends from that pocket, within its rules. No power over the safe, other pockets, rules, or Settings. |
| **Supplier** | An address in a pocket's supplier list | Receives payments. |
| **Depositor** | Anyone | Adds allowed assets to a wallet. |
| **Partners** (optional) | The members of the safe's floor, M-of-N | Co-sign safe spends. See §10 for what this changes. |

"The owner approves a transaction" means, throughout: the owner's key signed
it, or, for a script owner, the script was invoked as a withdrawal in it.

## 5. Assets

- **Wallet NFT**: one per safe and per pocket, minted once by the library
  `smart_wallet` under its own policy. The NFT-bearing UTxO at the wallet
  address *is* the wallet; nothing else at that address is.
- **Settings NFT**: one per Settings instance, minted once by the library.
- **The shop's money**: a stablecoin (a native token) and ADA. On testnets the
  stablecoin is `tUSD` (R4), a test token with no value.

## 6. Architecture

```mermaid
flowchart TB
  owner([Owner])
  manager([Manager])
  supplier([Supplier])

  subgraph lib["contracts-library, unmodified"]
    safe["Safe<br/>smart_wallet · floor: owner"]
    pocket["Pocket<br/>smart_wallet · floor: manager or owner"]
    floors["settings<br/>wallet floors"]
    pause["settings_typed<br/>pause flag"]
    feeCap["fee_cap"]
    depositList["asset_deposit_allow_list"]
  end

  subgraph kaja["Kaja rules (this repository)"]
    rules["pocket_rules<br/>R1 daily_cap_token · R2 suppliers_only · R3 brake · subscription_gate · fee bound"]
    sub["subscription"]
    dfs["deposit_from_safe"]
    sched["scheduled_payment"]
  end
  protocol([Kaja protocol])
  executor([Executor<br/>faucet service, or anyone])

  owner -- "tops up" --> safe
  safe -- "top-up (owner signs)" --> pocket
  safe -- "sets a schedule aside" --> sched
  manager -- "pays, within the rules" --> pocket
  pocket -- "payment" --> supplier
  executor -- "executes a due installment" --> sched
  sched -- "installment, only to the beneficiary" --> supplier
  pocket -. "every spend runs" .-> rules
  pocket -. "every deposit runs" .-> dfs
  rules -. "reads paid-until" .-> safe
  sub -. "reads the prices" .-> prices["settings<br/>prices"]
  safe -- "subscription, in the transaction that crosses a step" --> protocol
  protocol -- "proposes price changes, 30 days' notice" --> prices
  safe -. "every spend runs" .-> sub & feeCap
  safe & pocket -. "every deposit runs" .-> depositList
  safe -. "reads" .-> floors
  pocket -. "reads" .-> floors
  rules -. "reads" .-> pause
  owner -- "pause / release" --> pause
```

### 6.1 Instances

For one shop with one manager:

| Instance | Contract | Configuration |
|---|---|---|
| Safe floor | library `settings` | `WalletConfig { members: [owner], threshold: 1 }` |
| Pocket floor | library `settings` | `WalletConfig { members: [manager, owner], threshold: 1 }`, with an apply delay so a change of manager is visible before it takes effect |
| Pause flag | library `settings_typed` | `ProtocolSettings { pause_protocol: False }`, no apply delay |
| Prices | library `settings`, administered by the protocol operator | `Prices { base, lot_size, lot_price }` in one currency, with a 30-day apply delay that is the notice period. One instance per currency, for every shop |
| Safe | library `smart_wallet`, `admin = owner` | `spenders`: `fee_cap`, `subscription`. `depositors`: `asset_deposit_allow_list` (ADA and the safe's currency) |
| Pocket | library `smart_wallet`, `admin = owner` | `spenders`: `pocket_rules` (§7.9). Pockets made before it: `fee_cap`, `daily_cap_token`, `suppliers_only`, `brake`, `subscription_gate`. `depositors`: `asset_deposit_allow_list` (ADA and the currency), `deposit_from_safe` |

Each further manager gets one more pocket and one more pocket floor. The pause
flag is shared by all of a shop's pockets.

Every delegated script is parameterised by the wallet it guards (its payment
credential and NFT name), so its hash is unique per pocket. A delegated script
is a staking script: registering it takes the stake-registration deposit set
by the protocol parameters, refunded when the pocket is closed.

## 7. The Kaja rules

### 7.1 Common shape

Each rule is a withdraw-0 script with two handlers, built on
`contracts_library/smart_wallet/withdrawal`:

- **`publish`** runs when the rule's stake credential is registered or
  unregistered. On registration it validates the rule's parameters and its
  initial data in the pocket's `spenders` map. It accepts unregistration only
  when the rule is leaving the pocket (the owner removes it, or closes the
  pocket). It refuses every other certificate.
- **`withdraw`** runs on every `Spend` of the pocket, because the library
  requires a withdrawal from every script in `spenders`. It reads the pocket's
  state only from the NFT-bearing pocket input and output.

Two conventions hold for every rule:

1. **The owner's approval lifts the restriction, never the bookkeeping.** A
   transaction the owner approves is exempt from the rule's limit, but the
   rule's own data must still be exactly what the rule allows.
2. **Fail closed.** If something the rule needs is missing or malformed, the
   transaction is rejected.

### 7.2 R3 `brake` (implemented)

`on-chain/validators/kaja/brake.ak`

| | |
|---|---|
| **Parameters** | `wallet`, `wallet_token_name`: the pocket. `pause_settings_policy`, `pause_settings_token_name`: the NFT of the pause Settings instance. `pending_pause_ttl`: milliseconds, positive. `owner`. |
| **Own data** | The canonical marker `0`; must be `0` at registration and stay `0`. |
| **Reference input** | The pause Settings UTxO. Not needed when the owner approves. |

**Rule.** A spend passes when the owner approves the transaction, or the shop
is not paused. The shop is **paused** when either holds:

- the Settings value in force is `pause_protocol = True`; or
- a pause is proposed and not applied (`next` is `pause_protocol = True`), and
  the transaction does not prove that the hold is over. The hold ends
  `pending_pause_ttl` after the proposal became applicable (the Settings
  datum's `next_apply`). A transaction proves it with a finite lower validity
  bound strictly after `next_apply + pending_pause_ttl`.

Every state, from a manager's point of view:

| Settings value in force | Pending proposal | Manager can spend? |
|---|---|---|
| not paused | none | Yes |
| not paused | pause, hold running | **No** |
| not paused | pause, hold lapsed (never applied) | Yes |
| paused | none | **No**, until a release is applied |
| paused | release, not applied | **No**, whatever the time |

**Why the proposal counts.** The library's Settings changes a value in two
steps, propose then apply, so that changes are visible before they bind. For a
brake that is the wrong way round: the owner needs it to bind now. Counting the
proposal makes the brake engage with the owner's first transaction. Releasing
keeps the two steps.

**Why the hold lapses.** A proposal is one signature and one transaction. If
that alone could hold every pocket indefinitely, a proposal the owner never
followed up on would leave the pockets stuck. So an unapplied pause is a
temporary hold, and making it last takes the apply step. The app must therefore
drive propose and apply as one user operation (§8).

**Who can pause.** Only whoever the pause Settings instance names as
`propose_auth`: the library's Settings validator rejects a proposal anyone else
signs, and the rule reads the proposal only from the UTxO carrying the Settings
NFT fixed in its parameters. A pause held or proposed in any other Settings
instance has no effect.

### 7.3 R1 `daily_cap_token` (implemented)

`on-chain/validators/kaja/daily_cap_token.ak`

| | |
|---|---|
| **Parameters** | `wallet`, `wallet_token_name`: the pocket. `asset_policy`, `asset_name`: the capped asset, any native token or ADA. `cap`: at least zero. `period_length`, `period_offset`: milliseconds, with `0 <= period_offset < period_length`. `owner`. |
| **Own data** | `CapState { period_end, spent }`; must be `{ 0, 0 }` at registration. |

**Periods.** Time is cut into consecutive windows of `period_length`
milliseconds that start `period_offset` past the multiples of `period_length`
in POSIX time. Each window includes its first instant and excludes its last. A
day cut at midnight UTC-3 is `period_length = 86_400_000` and
`period_offset = 10_800_000`.

**Rule.** The rule's state is read from the pocket input (`current`) and from
the pocket output (`next`) before anything else; both must decode.

- If the owner approves the transaction: `next` must equal `current`. Nothing
  is counted and no validity bounds are needed.
- Otherwise, all of:
  1. Both validity bounds are finite, and the first and last instants of the
     validity range fall in the same period. Call its end `period_end`.
  2. `leaving`, the capped asset held by the pocket input minus the capped
     asset held by the pocket output, is not negative.
  3. `period_end >= current.period_end`: the stored period never moves back.
  4. `spent <= cap`, where `spent` is `current.spent + leaving` if `period_end`
     is the stored period, and `leaving` alone if it is a later one.
  5. `next` is exactly `{ period_end, spent }`.

**What counts as leaving.** Only the UTxO carrying the pocket NFT is the
pocket. Whatever amount of the asset is no longer in it has left, wherever it
went: a payment, a burn, an output at the pocket's own address without the NFT,
or another pocket of the same shop. The count does not look at outputs, so
splitting a payment over several outputs changes nothing.

**Why the range must sit inside one period.** The ledger only accepts a
transaction inside its validity range. If the whole range is inside one period,
that is the period the transaction really runs in, so a spend cannot be charged
to yesterday's unused budget or to tomorrow's. This also bounds the width of
the range by the period, without a separate limit.

**Scope.** One instance caps one asset, identified by policy and name; a token
with the same name under another policy is a different asset. Other assets
leaving the pocket are not this instance's business. A cap of zero means the
manager cannot move the asset at all without the owner. See §10 for the
pocket's ADA.

### 7.4 R2 `suppliers_only` (implemented)

`on-chain/validators/kaja/suppliers_only.ak`

| | |
|---|---|
| **Parameters** | `wallet`, `wallet_token_name`: the pocket. `owner`. |
| **Own data** | The list of supplier addresses (`List<Address>`), at most `max_suppliers` (20) long. Registration checks the length. |

**Rule.** The current list is read from the pocket input and the new list
from the pocket output, before anything else; both must decode.

- If the owner approves the transaction: the new list must be at most 20
  addresses long. Nothing else is checked; this is how the owner edits the
  list, in any spend of the pocket.
- Otherwise, all of:
  1. The list is unchanged.
  2. No value leaves outside the outputs (the library's
     `no_hidden_outflows`: no deposit-taking certificate, treasury donation
     or governance proposal).
  3. For every asset, ADA included: what goes to outputs that are neither the
     pocket (the output carrying its NFT) nor a listed supplier, plus what the
     transaction burns, is at most what its key-locked inputs bring in.

**Why count value instead of outputs.** The library's recipient allow-lists
require every output outside the wallet to be listed, including the change of
whoever pays the fee, so the manager's own address would have to be listed,
and then the manager could pay the pocket's funds to it. Counting value lets
the manager add a personal UTxO for the fee and take its change back: whatever
the pocket loses goes to the pocket output, a supplier, an unlisted output, a
burn or the fee, and unlisted outputs and burns are covered by the manager's
own funds first. So the pocket's own value reaches only a supplier or the fee.

**What is not outside funding.** Script-locked inputs (two pockets spent in
one transaction cannot each vouch for the other's outflow), minted tokens, and
reference inputs. An output at the pocket's address without its NFT is
unlisted.

**Addresses match in full.** The supplier's payment key with another stake
key, or none, is another address.

### 7.5 R4 `tusd` and `tars` (implemented)

`on-chain/validators/kaja/tusd.ak`, `on-chain/validators/kaja/tars.ak`

A minting policy for a **test** stablecoin, used on devnet and preprod so that
anyone can try Kaja with nothing but test ADA. The token has no value and is
not part of the product.

It is a faucet. The policy takes no parameters and asks for no signature: a
transaction may mint up to `max_mint` (1,000 tUSD, at 6 decimals) of the one
asset name `tUSD`, and may burn any amount. Nothing else may be minted or
burned under the policy in the same transaction.

The rules take the asset they work with as a parameter and never ask who
minted it, so on mainnet a shop configures an existing stablecoin and no
validator changes. `tars` is the same faucet for a test peso: asset name
`tARS`, up to 20,000,000 tARS per transaction, so a peso safe can be tried end
to end; on preprod, 1,000 tARS were minted in
`bf05544f92266ef2d3f12058033a63cd01a643659209e5e4e91fe09fce7f6142`. A safe's
currency is chosen when it is created.

### 7.6 `script_store` (implemented)

`on-chain/validators/kaja/script_store.ak`

A spending validator with no parameters. Each of its outputs holds one
reference script, and its inline datum is the owner's credential. An output is
spent only with that owner's approval (a key signs, a script is invoked as a
withdrawal); an output without a datum cannot be spent at all.

Why it exists: a pocket payment runs the smart wallet and every rule, and the
scripts alone exceed the 16 KiB transaction limit; creating a pocket, which
registers every rule, does too. With the scripts published here, transactions
only point at them. The minimum ADA these outputs hold stays the owner's: the
owner can take it back, for example after closing a pocket.

No validator reads the outputs' datums or values. The ledger checks that a
reference script hashes to the script it stands for, so an output that
anyone else places at the store, whatever it claims, cannot stand in for a
Kaja script.

No script can be shared between pockets: the wallet and its floor Settings
are parameterised by the pocket's own seed UTxO, and every rule by its
pocket's address.

### 7.7 The subscription (implemented)

Three rules, sharing `on-chain/lib/kaja/billing.ak`. The safe counts; every
pocket checks.

**Why the safe.** A manager cannot spend the safe: its floor lists only the
owner. So the count lives in the safe's datum, where only the owner's own
operations advance it, and the volume is the stablecoin that leaves the safe
into other scripts (pockets, scheduled payments, payment links), which also
bounds what managers can pay.

#### `subscription`, on the safe

`on-chain/validators/kaja/subscription.ak`

| | |
|---|---|
| **Parameters** | `wallet`, `wallet_token_name`: the safe. `asset_policy`, `asset_name`: its currency. `price_settings_policy`, `price_settings_token_name`: the NFT of the protocol's price Settings. `max_base`, `max_lot_price`: the highest prices accepted; `min_lot_size > 0`: the smallest step. `period_length`: a paid period and a volume period (ms; 30 days on preprod); `0 <= period_offset < period_length`. `protocol`: the address the subscription is paid to. |
| **Own data** | `SubState { paid_until, period_end, loaded, lots_paid }`. Registration happens only in the transaction that creates the safe (its token is minted there; §10, finding 9). At registration: `paid_until` at most one period after the validity range's first instant (the free period; §10, finding 10), and the rest 0. Registration needs a finite validity range. |
| **Reference input** | The price Settings UTxO, on every spend of the safe. |

**Rule.** The same for every signer; the owner's approval does not lift it.
The validity range must be finite and lie in one volume period, which ends at
`period_end`; let `now` be its first instant and `prices` the Settings value
in force. Then:

1. `0 <= base <= max_base`, `0 <= lot_price <= max_lot_price`,
   `lot_size >= min_lot_size`.
2. The volume period never moves back. In a new one, `loaded` and
   `lots_paid` start from 0.
3. `counted` is what the transaction loads: the currency that leaves the safe
   UTxO (the one with its NFT), but no more than the currency that enters
   scripts other than the safe's, counted script by script: for each script
   address the outputs pay, what its outputs hold minus what its inputs held,
   and only where that is positive. A script that loses currency (money
   parked there and taken out) does not offset a pocket that gains it. A
   payment from the safe to a key (a supplier, the owner) is not loading.
   `loaded' = loaded + counted`.
4. `new_lots = loaded' / lot_size - lots_paid` (never negative).
5. `paid_until` stays, or moves to `max(paid_until, now) + k * period_length`
   for a whole `k >= 1`: a lapsed subscription restarts from now.
6. The outputs at exactly `protocol` whose inline datum is this safe's
   script hash receive exactly `k * base + new_lots * lot_price` of the
   currency. A payment names the safe it is for, so one payment cannot settle
   two safes spent in the same transaction.
7. The new state is exactly `{ paid_until', period_end, loaded',
   lots_paid + new_lots }`.

The rule does not force anyone to pay: an owner can always move the safe's
money. The builders pay the base on the first operation after `paid_until`
(`k = 1`) and whatever lots a top-up crosses.

#### `subscription_gate`, on every pocket

`on-chain/validators/kaja/subscription_gate.ak`. Stateless (`0` marker).
Parameters: the pocket; the safe's script hash and NFT name; the safe's
`subscription` hash; `grace >= 0` (7 days); `owner`. Unless the owner
approves, the transaction's upper validity bound must be finite and its last
instant at most `paid_until + grace`, with `paid_until` read from the
reference input that carries the safe's NFT at the safe's address.

#### `deposit_from_safe`, on every pocket

`on-chain/validators/kaja/deposit_from_safe.ak`. A depositor (`0` marker). A
deposit that adds the currency to the pocket must spend the safe (by its NFT),
and the safe must give at least as much currency as the transaction moves
into all scripts other than the safe. Without it, money could reach a pocket
from outside the safe and never be counted, or a load could be split between
the safe and outside funds. A deposit of ADA alone is free.

**Why the prices live in a Settings instance.** The library's Settings
changes a value in two steps, propose then apply, with an apply delay between
them: a change is on chain, visible to every shop, for the whole delay (30
days) before it applies. The ceilings are in the rule's own parameters, which
the shop installed, so no Settings value can exceed them.

**On a devnet** the "month" and the grace period are parameters: the
end-to-end test uses a four-minute month, a one-minute grace and a 100 tUSD
step, so it shows a crossing, a lapse and the reactivation.

### 7.8 `scheduled_payment` (implemented)

`on-chain/validators/kaja/scheduled_payment.ak`. No parameters: one address
for every shop's scheduled payments, each output governed by its own datum.

| | |
|---|---|
| **Datum** | `Schedule { owner, beneficiary, asset_policy, asset_name, amount, due, every, remaining, ada_each }`: who cancels and gets the rest back (an address), who is paid (an exact address), the asset, each installment, the next due date (POSIX ms), the period between installments, how many are left, and the ADA each installment may take from the schedule (the beneficiary's minimum ADA and the executor's fee, set aside by the owner: 2.2 ADA in the app, since a payment carries a datum that names its schedule). |
| **Redeemers** | `Execute` (anyone) and `Cancel` (the owner). |

**Execute.** Anyone may, so a service can pay on time; the rule decides where
the money goes. All of:

1. This is the only input from this script in the transaction (a payment to
   the beneficiary cannot count for two schedules).
2. The beneficiary is neither this script nor the owner.
3. `amount > 0`, `ada_each >= 0`, `remaining >= 1`, and the transaction's
   lower validity bound is at or after `due`.
4. The script output held at least `amount` of the asset, and the outputs at
   exactly `beneficiary` whose inline datum names the schedule's own output
   receive at least `amount` (§10, finding 11).
5. With more than one installment left: exactly one output at this script,
   with at least the input's ADA less `ada_each` and the rest of the asset,
   and the same datum but `due + every` and `remaining - 1` (`every > 0`).
6. With the last installment: the outputs at exactly `owner` that name the
   schedule's own output receive at least the input's ADA less `ada_each` and
   whatever asset is left.
7. Any other token the schedule holds stays in the continuation, or goes back
   whole with the last installment (§10, finding 12).

Whoever executes is never out of pocket: the beneficiary's minimum ADA and
the fee come out of `ada_each`. The faucet's executor executes only schedules
whose `ada_each` is at least 1.5 ADA, so nobody can drain it with schedules
that carry no ADA for their installments.

**Cancel.** The owner's approval (a key signs, or a script is invoked).

**Where the money comes from.** The owner sets a schedule up with a spend of
the safe that moves every installment to the script at once; the
subscription counts it like any loading into a script. The executor (the
faucet's service, `faucet/server.mjs`) looks every minute for installments
that are due and executes them, paying only the network fee.

### 7.9 `pocket_rules`: a pocket's rules as one script (implemented)

`on-chain/validators/kaja/pocket_rules.ak`. One delegated spender that checks,
in one run, exactly what the pocket's five separate scripts check: the
library's `fee_cap`, R1 `daily_cap_token`, R2 `suppliers_only`, R3 `brake`
and `subscription_gate`. The checks themselves are the same code: the
separate rules and `pocket_rules` call the functions in
`on-chain/lib/kaja/rules.ak` (moving them there left the separate scripts'
compiled code, and so their hashes, unchanged).

| | |
|---|---|
| **Parameters** | The union of the five rules' parameters: the pocket; the asset, `cap`, `period_length`, `period_offset` (R1); the pause Settings NFT and `pending_pause_ttl` (R3); the safe's hash and NFT name, the `subscription` hash and `grace` (the gate); `max_fee` (5 ADA); `owner`. |
| **State** | `PocketState { cap: CapState, suppliers: List<Address> }`: R1's count and R2's list, in the pocket's `spenders` map under this one script. |
| **Publish** | Every parameter check of the five rules (`cap >= 0`, `0 <= period_offset < period_length`, `pending_pause_ttl > 0`, `grace >= 0`, `max_fee > 0`), the count `{ 0, 0 }` and a list of at most 20; and the pocket holds none of the asset when the script is registered, which the library makes happen in the transaction that creates the pocket: money enters a pocket only by a deposit, out of the safe (K12). Unregistration only when the script leaves the pocket (K7). |
| **Withdraw** | Both states are read from the NFT-bearing pocket input and output (K10). The fee is at most `max_fee`, whoever signs. With the owner's approval (§7.1): the count stays as it was, and the list may change, up to 20 addresses. Without it: R2 (the list unchanged, no hidden outflows, the pocket's value reaches only listed suppliers), R3 (not paused, a pending pause holding), the gate (the last instant within `paid_until + grace`), and R1 (charged to the one period the range falls in, within the cap, the new count exact). |

**Why.** The library makes every spend of a wallet run every script in its
`spenders` map, each with its own reference script, withdrawal and redeemer,
and each reading the pocket's datum and checking the library's frame again.
One script pays for that once. Measured on the devnet with preprod's fee
parameters, a manager's payment of 30 tUSD: five scripts, 1,510 bytes, a fee
of 0.748 to 0.782 ADA, 2.86 to 3.25 M memory units and 0.95 to 1.11 G steps
(four runs); `pocket_rules`, 1,046 bytes, a fee of 0.499 to 0.510 ADA, 1.44 to
1.57 M memory units and 0.49 to 0.53 G steps (two runs): about a third less.

**The owner's approval releases each rule on its own**, as it does with the
separate scripts. The tests show it rule by rule: a payment that breaks only
R1, only R2, only R3, or only the gate is refused for the manager and passes
with the owner's approval (`owner_release_*`), and on the devnet the owner
pays past the cap, to a supplier the manager could not pay, with the brake
on.

**Pockets made before it** keep their five scripts: their plan says which
layout they use (`combined`), and the off-chain code reads and writes either.
Moving an old pocket to `pocket_rules` is a change of its rules (§8.1).

### 7.10 Paying by link (implemented, no validator of ours)

`off-chain/src/kaja/link.ts`. To pay someone who has no wallet, or whose
only payment address is a bank's (an alias, a CBU or CVU), the owner sends
the money from the safe to a link. It waits at the address of a **native
script** that either of two keys unlocks:

```
any [ sig(link key), sig(owner) ]
```

The link key is fresh, made in the owner's browser for this one payment;
its private half travels only inside the link, after the `#`, so it never
reaches a server. Whoever opens the link signs with it and takes everything
at that address to their own wallet. Until then, the owner can take it back
into the safe with their own key, and the link stops working.

| | |
|---|---|
| **Send** | A safe `Spend` (the owner signs) with an output at the link's address: the amount and 2 ADA. The subscription counts it as money the safe moves into a script, as it counts a scheduled payment. Optional CIP-20 note. |
| **Claim** | Spends every output at the link's address, signed by the link key only, to the recipient's address. No Plutus script runs: no collateral, no execution units, and the fee comes out of the 2 ADA. The recipient needs no funds at all, only an address (the app makes one in their browser). |
| **Take back** | Spends the link's outputs signed by the owner and deposits the amount into the safe (a `Deposit`). |

**Why a native script and not a validator.** "Either of two keys" is exactly
what native scripts express, and the ledger checks it: there is no code of
ours to get wrong, and the claim is the cheapest transaction Kaja makes. The
recipient's own claim signs the whole transaction body with the link key,
so nobody who sees the claim in flight can redirect it.

**What the link protects, and what it does not.** Whoever has the link can
take the money: it is a bearer link, like cash in an envelope. The owner
shares it with one person, by WhatsApp or another channel they trust, and
can take it back while nobody has used it. Only the owner can send a link,
and only from the safe: a pocket's rules pay listed suppliers only, and a
link's address is new every time.

Measured on the devnet with preprod's fee parameters: sending, 1,053 bytes
and 0.509 ADA (a spend of the safe); claiming, 269 bytes and 0.176 ADA, out
of the link's 2 ADA; taking back into the safe, 818 bytes and 0.410 ADA.

## 8. Transactions

Builders exist (`off-chain/src/kaja/`) for every action below except
changing a manager, changing a rule and changing the prices. The table states
which contracts each action touches and who must approve it.

| Action | Contracts | Approval |
|---|---|---|
| Create the safe / a pocket | Publish the wallet's scripts to `script_store` (one or two transactions); then `settings` launch and `smart_wallet` `Mint`, registering every delegated script, in one transaction | Owner |
| Deposit into the safe | `smart_wallet` `Deposit`; `asset_deposit_allow_list` | Anyone |
| Top up a pocket | Safe `Spend` (`fee_cap`, `subscription`; reference input: the prices) and pocket `Deposit` (`asset_deposit_allow_list`, `deposit_from_safe`) in one transaction; pays the protocol any step the load crosses, and the base when due | Owner |
| Pay the subscription ahead | Safe `Spend` paying `k` periods to the protocol | Owner |
| Pay a supplier from a pocket | Pocket `Spend`; `pocket_rules` (older pockets: all five `spenders`); reference inputs: pocket floor, pause Settings, the safe | Manager |
| Pay anything from a pocket, or beyond its limits | Pocket `Spend`; `pocket_rules` (older pockets: all five `spenders`) | Owner |
| Pay from the safe | Safe `Spend`; `fee_cap`, `subscription` | Owner (or M-of-N partners) |
| Scheduled payment (suppliers, rent, wages) | Safe `Spend` that sets every installment aside at Kaja's `scheduled_payment` (§7.8), 2.2 ADA per installment included; on each due date anyone executes it (on preprod, the faucet's executor), and the payment, which reaches only the beneficiary, carries an inline datum naming the schedule's own output; the owner can cancel | Owner; then anyone; cancel: the owner |
| Pay by link (anyone, without a wallet or a registration) | Safe `Spend` to a native-script address (§7.10); then the claim, signed by the link's key; or the owner takes it back into the safe | Owner; then whoever holds the link, or the owner |
| Pause | Pause Settings `Propose` (binds at once), then `Apply` | Owner |
| Release | Pause Settings `Propose`, then `Apply` (binds when applied) | Owner |
| Add or remove a supplier | Pocket `Spend` that rewrites R2's list | Owner |
| Change a pocket's manager | Pocket floor `Propose`, wait, `Apply` | Owner |
| Change a pocket's rules | Pocket `UpdatePermissions`, registering and unregistering scripts | Owner |
| Close a pocket | Pocket `Close`: burns the NFT, unregisters every script, releases the funds | Owner |
| Take back the reference scripts' ADA | `script_store` spend of the closed pocket's reference outputs | Owner |
| Launch or change the prices | Price Settings launch; later `Propose`, wait 30 days, `Apply` | Protocol operator |

Notes that bind the off-chain code:

- **Pause is one user operation.** The app proposes the pause, waits until it
  is applicable, and applies it, without asking the owner again. If the apply
  step does not land within `pending_pause_ttl` of becoming possible, the hold
  lapses; the app must say so and offer to pause again.
- **Deposits are always a `Deposit`.** Funds sent to a wallet's address by a
  plain payment create a UTxO without the NFT, which no redeemer can spend. The
  app never shows a wallet's script address as a place to send money.
- **Costs on a real network.** Every action pays the transaction fee; a wallet
  UTxO holds the minimum ADA its size requires; each delegated script holds a
  stake-registration deposit until its pocket is closed. A manager's payment
  runs the wallet and, in a new pocket, one delegated script (`pocket_rules`;
  older pockets run five), which has to fit the per-transaction execution
  budget. A manager's payment with `pocket_rules`, measured on the devnet
  with preprod's fee parameters (§7.9): 1,046 bytes and 0.499 to 0.510 ADA,
  against 1,510 bytes and 0.748 to 0.782 ADA with the five separate scripts;
  on preprod the demo's two paid 0.512 ADA each (§3 restates these for the
  business case). For a pocket with the five separate scripts, measured on
  the Yaci DevKit devnet with its default protocol parameters: creating it
  cost the owner 136.31 ADA, of which 117.75 ADA sit in its eight
  reference-script outputs; after closing it the owner took 117.16 ADA of
  those back in one transaction (the rest is that transaction's fee).
- **A wallet's UTxO carries ADA for its largest datum.** A spend cannot add
  value to a wallet, so the first deposit adds the minimum ADA for the largest
  datum it can come to hold (a pocket: a full supplier list and the largest
  cap state; the safe: the largest subscription state).
- **A spend of the safe is dated.** Its validity range lies in one volume
  period (the builders end it at the period's end), because the subscription
  counts it there.
- **The safe and every pocket run `fee_cap`** (a pocket, inside
  `pocket_rules`) with a bound of 5 ADA, well
  above what these transactions pay (a top-up runs both wallets and pays
  about 2 ADA, most of it for the size of the reference scripts it uses).
- **Every wallet transaction uses the reference scripts.** The builders look
  them up by script hash among the store outputs whose datum names the
  owner, and refuse to create a wallet whose scripts are not all published.
  A copy of the same script that someone else published is ignored: its
  owner could spend it while a transaction still points at it.
- **The seed survives until the wallet is minted.** Planning a wallet picks
  one of the owner's ADA-only UTxOs as its seed; the publishing transactions
  never select it.

### 8.1 Upgrade path

What the owner can do the day a rule turns out to be wrong. None of it is
exercised by a test yet: it needs the transaction builders (§2).

- **Stop first.** The brake stops every pocket with one transaction while the
  owner decides.
- **Replace a rule in a pocket.** One `UpdatePermissions` removes the faulty
  script and adds the corrected one: the old stake credential is unregistered,
  the new one is registered and its `publish` validates its initial data. The
  funds do not move, and the pocket keeps its address and its NFT. Only the
  wallet's `admin`, the owner, can do it. A stateful rule starts again from its
  initial state, because the library has every newly added script validate its
  starting data.
- **Not covered: every pocket in one transaction.** It is one transaction per
  pocket. The library's upgradeability pattern (a forwarder whose logic hash
  lives in a Settings registry) repoints many forwarders at once, but it does
  not fit as it stands: delegated scripts are registered per wallet, and a
  Kaja rule carries its pocket's parameters (cap, asset, owner) in its own
  hash. Adopting the pattern means turning the rules into shared logic that
  reads those parameters from data, and running two scripts per rule in every
  payment. That redesign is not part of this version.
- **Not covered: a flaw in the library's smart wallet itself.** A pocket's own
  script cannot change. The owner closes the pocket, which returns the funds
  (K8), and opens a new one.

## 9. Invariants

Invariants I1–I10 of the library's smart-wallet specification hold for the safe
and for every pocket, since they are unmodified instances. Kaja adds:

- **K1. Blast radius.** A manager's key moves value only out of the pocket
  whose floor lists it. The safe and the other pockets are separate wallets
  whose floors do not.
- **K2. Daily cap.** Within one period, the amount of the capped asset that
  leaves a pocket in transactions the owner did not approve never exceeds the
  cap. The count is of that asset itself, by whatever route it leaves.
- **K3. Suppliers only.** In a transaction the owner did not approve, value
  that was in a pocket leaves it only to a listed supplier or as the network fee, and
  the list does not change. The list is never longer than 20 addresses.
- **K4. Brake.** While the shop is paused (§7.2), no pocket spend passes
  without the owner's approval. Only the pause Settings' administrator can
  pause. A pause that is proposed and never applied stops holding after its
  hold window; a pause in force holds until a release is applied.
- **K5. Approval never rewrites state.** The owner's approval exempts a
  transaction from a rule's limit. It never lets the transaction change a
  rule's own data other than by that rule's own transition.
- **K6. Cap state integrity.** R1's state starts at `{ 0, 0 }`, changes only by
  R1's transition, and never moves to an earlier period.
- **K7. No out-of-band removal.** A rule's stake credential can be unregistered
  only while the rule is leaving its pocket, in a transaction that spends the
  pocket. Nobody can deregister a rule to make every later spend fail.
- **K8. The owner can always recover.** The owner can close any pocket and take
  its funds in one transaction, whatever the managers, the rules, or the pause
  Settings say.
- **K9. Non-custodial.** No validator parameter and no Settings value names a
  credential other than the shop's own (owner, managers) and the shop's own
  script instances, with one exception: `subscription` names the protocol's
  address, which only receives the subscription, and reads the prices from a
  Settings instance the protocol operator administers, within the ceilings
  the shop installed. The test tokens (R4) have no issuer: anyone may mint
  them.
- **K10. Authentic state only.** A rule reads pocket state only from the UTxO
  carrying the pocket NFT, "paid until" only from the UTxO carrying the
  safe's NFT at the safe's address, and the pause flag and the prices only
  from the UTxO carrying the Settings NFT fixed in its parameters.
- **K11. Reference scripts stay the owner's.** An output of `script_store`
  is spent only with the approval of the owner its datum names.
- **K14. A link pays only its holder or goes back.** The money sent by link
  leaves its address only with a signature of the link's key or of the
  owner's. The ledger checks it (§7.10).
- **K13. A scheduled payment goes only where it was set.** Before its date no
  installment can be paid; when it is paid, the beneficiary's exact address
  gets the amount and everything else stays at the script for the next one,
  or goes back to the owner after the last; only the owner cancels, and then
  takes everything.
- **K12. The subscription is exact and bounded.** Every spend of the safe
  counts exactly the stablecoin it moves into other scripts in its volume
  period, pays the protocol exactly the base for the periods it extends "paid until" by and
  the steps its loading crosses, at prices never above the safe's ceilings;
  the count never moves to an earlier period; the currency enters a pocket
  only out of the safe; and a manager cannot pay from a pocket after "paid
  until" plus the grace period. The owner's approval lifts only the last.

### Traceability

Every test of a rule is listed against the invariant it checks. Tests live next
to each validator, in `on-chain/validators/kaja/<rule>.test.ak`, and run with
`aiken check`. Invariants whose rule or transaction builders do not exist yet
have no tests yet.

| Invariant | Rule | Tests |
|---|---|---|
| K2, counting spends | `daily_cap_token` | `withdraw_accepts_a_first_spend_within_the_cap`, `withdraw_accepts_spends_that_add_up_to_exactly_the_cap`, `withdraw_rejects_a_spend_one_unit_above_the_cap`, `withdraw_rejects_spends_that_together_exceed_the_cap_by_one_unit`, `withdraw_rejects_two_payments_in_one_transaction_that_together_exceed_the_cap`, `withdraw_starts_a_new_count_the_next_day`, `withdraw_starts_a_new_count_at_the_first_instant_of_the_next_day`, `withdraw_accepts_a_spend_of_nothing`, `prop_spends_approved_in_one_day_never_exceed_the_cap`, `prop_each_day_has_its_own_budget` |
| K2, what counts as leaving | `daily_cap_token` | `cap_counts_the_token_not_only_ada`, `cap_is_not_offset_by_tokens_minted_in_the_same_transaction`, `cap_is_not_offset_by_a_look_alike_token_coming_in`, `cap_does_not_count_a_look_alike_token_going_out`, `cap_does_not_count_ada_or_other_tokens`, `withdraw_counts_a_burn_within_the_cap`, `withdraw_rejects_a_burn_that_is_not_counted`, `withdraw_rejects_a_burn_above_the_cap`, `withdraw_counts_tokens_parked_without_the_nft_as_leaving`, `withdraw_counts_a_transfer_to_another_pocket_as_leaving`, `withdraw_does_not_count_another_pockets_spend` |
| K2, the clock | `daily_cap_token` | `period_is_cut_at_the_shops_midnight`, `withdraw_accepts_a_range_that_ends_with_the_day`, `withdraw_rejects_a_range_that_crosses_midnight`, `withdraw_rejects_an_inclusive_upper_bound_at_midnight`, `withdraw_rejects_a_backdated_lower_bound`, `withdraw_rejects_a_missing_upper_bound`, `withdraw_rejects_a_missing_lower_bound`, `withdraw_reads_an_exclusive_lower_bound_as_the_next_instant`, `prop_period_end_bounds_the_period_containing_the_instant` |
| K2, the owner's approval | `daily_cap_token` | `withdraw_accepts_an_owner_spend_above_the_cap`, `withdraw_needs_no_validity_bounds_when_the_owner_approves`, `withdraw_accepts_a_script_owner_that_was_invoked`, `withdraw_rejects_a_script_owner_that_was_not_invoked` |
| K2, parameters | `daily_cap_token` | `publish_accepts_a_cap_of_zero`, `publish_rejects_a_negative_cap`, `publish_rejects_a_period_without_length`, `publish_rejects_a_negative_period_offset`, `publish_rejects_a_period_offset_as_long_as_the_period` |
| K4, pause in force | `brake` | `withdraw_accepts_a_manager_spend_while_not_paused`, `withdraw_rejects_a_manager_spend_while_paused`, `withdraw_rejects_a_manager_spend_while_paused_however_late`, `withdraw_rejects_a_stranger_signature_while_paused` |
| K4, pause proposed | `brake` | `withdraw_rejects_a_manager_spend_once_a_pause_is_proposed`, `withdraw_rejects_a_manager_spend_at_the_hold_deadline`, `withdraw_rejects_a_lapse_claimed_with_the_upper_bound_only`, `withdraw_accepts_a_manager_spend_after_an_unapplied_pause_lapsed` |
| K4, release proposed | `brake` | `withdraw_rejects_a_manager_spend_while_a_release_is_only_proposed` |
| K4, who can pause | `brake` | `control_the_owner_can_propose_a_pause`, `nobody_else_can_propose_a_pause`, `withdraw_ignores_a_pause_in_another_settings_instance` |
| K4, the owner's approval | `brake` | `withdraw_accepts_an_owner_spend_while_paused`, `withdraw_accepts_an_owner_spend_without_the_pause_settings`, `withdraw_accepts_a_script_owner_that_was_invoked`, `withdraw_rejects_a_script_owner_that_was_not_invoked` |
| K4, every state at once | `brake` | `prop_withdraw_approves_iff_owner_signed_or_not_paused` |
| K4, parameters | `brake` | `publish_rejects_registration_without_a_hold_window` |
| K5 | `brake` | `publish_accepts_registration_with_the_canonical_marker`, `publish_rejects_registration_with_another_marker`, `withdraw_rejects_a_rewritten_marker`, `withdraw_rejects_a_rewritten_marker_even_when_the_owner_signs` |
| K5 | `daily_cap_token` | `withdraw_rejects_an_approved_spend_that_resets_the_count`, `withdraw_rejects_an_approved_spend_that_advances_the_count`, `withdraw_rejects_an_approved_spend_with_a_malformed_state`, `prop_an_approved_spend_never_changes_the_state` |
| K6, initial state | `daily_cap_token` | `publish_accepts_registration_with_nothing_counted`, `publish_rejects_registration_with_a_count`, `publish_rejects_registration_with_a_negative_count`, `publish_rejects_registration_with_a_period`, `publish_rejects_registration_with_malformed_state` |
| K6, transition | `daily_cap_token` | `withdraw_rejects_a_count_that_forgets_earlier_spends`, `withdraw_rejects_an_understated_count`, `withdraw_rejects_keeping_the_old_state`, `withdraw_rejects_a_count_filed_under_another_period`, `withdraw_rejects_a_spend_charged_to_an_earlier_period`, `withdraw_rejects_a_transaction_that_adds_the_asset`, `withdraw_rejects_a_malformed_output_state`, `prop_only_the_exact_new_count_is_accepted` |
| K7 | `brake` | `publish_accepts_unregistration_when_the_owner_removes_the_rule`, `publish_accepts_unregistration_when_the_pocket_is_closed`, `publish_rejects_unregistration_while_still_listed`, `publish_rejects_out_of_band_unregistration`, `publish_rejects_unregistration_justified_by_a_decoy`, `publish_rejects_any_other_certificate` |
| K7 | `daily_cap_token` | `publish_accepts_unregistration_when_the_owner_removes_the_rule`, `publish_rejects_unregistration_while_still_listed`, `publish_rejects_out_of_band_unregistration` |
| K10 | `brake` | `withdraw_rejects_a_manager_spend_without_the_pause_settings`, `withdraw_rejects_pause_settings_under_a_forged_policy`, `withdraw_rejects_pause_settings_under_another_token_name`, `withdraw_ignores_a_look_alike_claiming_not_paused`, `withdraw_rejects_a_malformed_pause_value`, `withdraw_ignores_a_decoy_pocket_output`, `withdraw_rejects_a_transaction_that_does_not_spend_the_pocket` |
| K10 | `daily_cap_token` | `withdraw_ignores_a_decoy_pocket_output`, `withdraw_rejects_a_transaction_that_does_not_spend_the_pocket` |
| K3, where value goes | `suppliers_only` | `withdraw_accepts_a_payment_to_a_listed_supplier`, `withdraw_accepts_the_whole_pocket_to_a_listed_supplier`, `withdraw_rejects_a_payment_to_an_unlisted_address`, `withdraw_rejects_the_suppliers_key_with_another_stake_key`, `withdraw_rejects_an_output_at_the_pockets_address_without_the_nft`, `prop_the_pockets_tokens_reach_only_listed_suppliers` |
| K3, the manager's own funds | `suppliers_only` | `withdraw_accepts_change_the_manager_brought_in`, `withdraw_accepts_change_of_everything_the_manager_brought_in`, `withdraw_rejects_change_with_one_unit_of_the_pockets_token`, `withdraw_rejects_change_with_one_lovelace_of_the_pocket`, `withdraw_does_not_count_a_script_input_as_outside_funds`, `withdraw_does_not_count_minted_tokens_as_outside_funds`, `withdraw_rejects_burning_the_pockets_tokens`, `withdraw_accepts_burning_the_managers_own_tokens` |
| K3, hidden outflows | `suppliers_only` | `withdraw_rejects_a_deposit_taking_certificate`, `withdraw_rejects_a_treasury_donation`, `withdraw_rejects_a_governance_proposal` |
| K3, the list | `suppliers_only` | `publish_accepts_a_list_of_suppliers`, `publish_accepts_an_empty_list`, `publish_accepts_the_longest_list`, `publish_rejects_a_list_one_supplier_too_long`, `publish_rejects_malformed_data`, `withdraw_rejects_a_manager_adding_a_supplier`, `withdraw_accepts_the_owner_adding_a_supplier`, `withdraw_accepts_the_owner_removing_every_supplier`, `withdraw_accepts_the_owner_writing_the_longest_list`, `withdraw_rejects_the_owner_writing_a_list_one_too_long`, `withdraw_rejects_the_owner_writing_malformed_data` |
| K3, the owner's approval | `suppliers_only` | `withdraw_accepts_an_owner_payment_to_anyone`, `withdraw_accepts_a_script_owner_that_was_invoked`, `withdraw_rejects_a_script_owner_that_was_not_invoked` |
| K7 | `suppliers_only` | `publish_accepts_unregistration_when_the_owner_removes_the_rule`, `publish_rejects_unregistration_while_still_listed` |
| K10 | `suppliers_only` | `withdraw_rejects_a_transaction_that_does_not_spend_the_pocket` |
| K12, counting | `subscription` | `withdraw_counts_a_load_below_a_lot`, `withdraw_adds_to_the_period_count`, `withdraw_starts_the_first_period`, `withdraw_starts_a_new_period_from_zero`, `withdraw_rejects_an_understated_count`, `withdraw_rejects_keeping_the_old_count`, `withdraw_does_not_count_a_payment_to_a_key`, `withdraw_does_not_count_a_deposit_into_the_safe`, `withdraw_counts_only_what_the_safe_gave`, `withdraw_counts_only_the_load_when_the_safe_also_pays_a_key`, `withdraw_counts_two_pockets_together` |
| K12, the period | `subscription` | `withdraw_rejects_a_load_in_an_earlier_period`, `withdraw_rejects_a_range_across_two_periods` |
| K12, steps | `subscription` | `withdraw_charges_a_crossed_lot`, `withdraw_charges_two_lots_crossed_at_once`, `withdraw_rejects_crossing_a_lot_without_paying`, `withdraw_rejects_a_lot_paid_one_unit_short`, `withdraw_rejects_a_lot_not_recorded`, `withdraw_rejects_splitting_a_lot_between_pockets_without_paying`, `withdraw_rejects_a_lot_paid_to_another_address`, `withdraw_rejects_an_overpayment`, `prop_lots_are_paid_exactly` |
| K12, the base | `subscription` | `withdraw_extends_by_one_period_for_the_base`, `withdraw_extends_by_three_periods_paid_ahead`, `withdraw_restarts_a_lapsed_subscription_from_now`, `withdraw_rejects_extending_a_lapsed_subscription_from_the_past`, `withdraw_rejects_extending_without_paying`, `withdraw_rejects_extending_by_part_of_a_period`, `withdraw_rejects_a_free_partial_extension`, `withdraw_rejects_moving_paid_until_back`, `withdraw_rejects_moving_paid_until_back_by_a_period`, `withdraw_charges_the_base_and_a_lot_together` |
| K12, prices and ceilings | `subscription` | `withdraw_rejects_a_base_above_the_ceiling`, `withdraw_rejects_a_lot_price_above_the_ceiling`, `withdraw_rejects_a_lot_smaller_than_the_minimum`, `withdraw_rejects_a_negative_base`, `withdraw_rejects_a_negative_lot_price`, `withdraw_accepts_lower_prices` |
| K12, the owner | `subscription` | `withdraw_charges_the_owner` |
| K12, parameters and initial state | `subscription` | `publish_accepts_the_first_period_free`, `publish_rejects_a_first_period_one_ms_longer`, `publish_rejects_an_initial_load`, `publish_rejects_initial_lots`, `publish_rejects_an_initial_period`, `publish_rejects_a_minimum_lot_of_zero`, `publish_rejects_an_offset_as_long_as_the_period`, `publish_rejects_an_open_validity_range` |
| K10 | `subscription` | `withdraw_rejects_prices_under_a_forged_policy`, `withdraw_rejects_a_spend_without_the_prices` |
| K12, the gate | `subscription_gate` | `gate_lets_a_manager_pay_while_paid`, `gate_lets_a_manager_pay_on_the_last_instant_of_grace`, `gate_stops_a_manager_one_ms_after_grace`, `gate_rejects_an_open_validity_range`, `gate_lets_the_owner_pay_when_lapsed`, `gate_lets_a_script_owner_that_was_invoked_pay_when_lapsed`, `gate_publish_accepts_the_marker`, `gate_publish_rejects_a_negative_grace`, `gate_publish_rejects_another_marker` |
| K5, K10 | `subscription_gate` | `gate_rejects_a_rewritten_marker`, `gate_rejects_a_payment_without_the_safe`, `gate_ignores_a_decoy_safe_without_the_nft`, `gate_ignores_the_nft_at_another_address` |
| K12, loading only from the safe | `deposit_from_safe` | `deposit_accepts_a_top_up_from_the_safe`, `deposit_rejects_tusd_from_outside_the_safe`, `deposit_rejects_a_transfer_from_another_pocket`, `deposit_rejects_a_transfer_from_another_pocket_beside_a_decoy_safe`, `deposit_rejects_a_safe_giving_one_unit_less`, `deposit_rejects_a_safe_covering_only_one_of_two_pockets`, `deposit_accepts_ada_alone_without_the_safe`, `deposit_rejects_a_decoy_safe`, `deposit_rejects_a_rewritten_marker` |
| K13, executing | `scheduled_payment` | `execute_pays_a_due_installment_and_keeps_the_rest`, `execute_accepts_a_late_installment`, `execute_rejects_an_installment_before_it_is_due`, `execute_rejects_an_open_lower_bound`, `execute_rejects_paying_one_unit_less`, `execute_rejects_paying_another_address`, `execute_rejects_keeping_part_of_the_rest`, `execute_rejects_taking_ada_from_the_rest`, `execute_rejects_a_wrong_next_date`, `execute_rejects_keeping_the_count`, `execute_rejects_a_new_beneficiary`, `execute_rejects_splitting_the_rest`, `execute_rejects_two_schedules_at_once` |
| K13, the last installment | `scheduled_payment` | `execute_gives_the_rest_back_after_the_last_installment`, `execute_rejects_keeping_the_deposit_after_the_last`, `execute_rejects_keeping_leftover_tokens_after_the_last` |
| K13, the schedule | `scheduled_payment` | `execute_rejects_an_amount_of_zero`, `execute_rejects_paying_more_than_is_held`, `execute_rejects_a_period_of_zero`, `execute_rejects_no_installment_left`, `execute_rejects_the_owner_as_beneficiary`, `execute_rejects_this_script_as_beneficiary`, `spend_rejects_an_output_without_a_datum` |
| K13, the ADA each installment takes | `scheduled_payment` | `execute_releases_ada_each_for_the_beneficiary_and_the_fee`, `execute_rejects_releasing_more_than_ada_each`, `execute_gives_back_all_but_ada_each_after_the_last`, `execute_rejects_keeping_more_than_ada_each_after_the_last`, `execute_rejects_a_negative_ada_each` |
| K13, cancelling | `scheduled_payment` | `cancel_by_the_owner_takes_everything`, `cancel_rejects_anyone_else`, `cancel_by_a_script_owner_that_was_invoked` |
| R4, the test tokens | `tusd` (and the same tests for `tars`) | `mint_accepts_an_amount_within_the_maximum`, `mint_accepts_exactly_the_maximum`, `mint_rejects_one_unit_above_the_maximum`, `mint_accepts_a_burn_of_any_size`, `mint_rejects_another_asset_name`, `mint_rejects_a_second_asset_name_next_to_the_right_one`, `mint_ignores_what_other_policies_mint`, `prop_mint_is_approved_iff_within_the_maximum` |
| K11 | `script_store` | `spend_accepts_the_owner_signature`, `spend_rejects_another_signature`, `spend_rejects_an_output_without_a_datum`, `spend_accepts_a_script_owner_that_was_invoked`, `spend_rejects_a_script_owner_that_was_not_invoked` |
| K2, K3, K4, K8, K11, K12 on a real ledger | all, through the smart wallet | `off-chain/src/kaja/shop.integration.test.ts` (devnet). A shop, its pocket on `pocket_rules`: a top-up from the safe in one transaction, free in the first month; a payment within the cap is accepted and counted; one beyond the cap, one to an unlisted address, one while a pause is proposed, and one while it is in force with only a release proposed are refused by `pocket_rules`; the owner edits the list and pays past the cap; with the brake pulled the manager is refused and the owner pays; the owner closes the pocket, takes what is left, and takes back the reference scripts' ADA. The subscription, its pocket on the five separate scripts (the older layout), with a four-minute month: a top-up that crosses a step pays it in the same transaction; a deposit into the pocket from outside the safe is refused by `deposit_from_safe`; after the grace period the manager is refused by the gate; the owner's next top-up pays the base and the manager pays again; two months paid ahead |
| K2, K3, K4, K12, the fee bound, in one script | `pocket_rules` | `withdraw_accepts_a_payment_to_a_listed_supplier_within_the_cap`, `withdraw_accepts_exactly_the_cap`, `withdraw_rejects_one_unit_above_the_cap`, `withdraw_adds_to_what_was_spent_today`, `withdraw_rejects_going_over_the_cap_with_earlier_spends`, `withdraw_starts_a_new_count_the_next_day`, `withdraw_rejects_a_range_that_crosses_midnight`, `withdraw_rejects_a_payment_to_an_unlisted_address`, `withdraw_rejects_a_deposit_taking_certificate`, `withdraw_rejects_an_output_at_the_pockets_address_without_the_nft`, `withdraw_rejects_a_payment_while_the_brake_is_on`, `withdraw_rejects_a_payment_while_a_pause_is_pending`, `withdraw_accepts_a_payment_once_a_pending_pause_has_lapsed`, `withdraw_accepts_a_payment_while_only_a_release_is_pending`, `withdraw_rejects_a_payment_after_the_grace`, `withdraw_accepts_a_payment_ending_on_the_last_instant_of_the_grace`, `withdraw_rejects_a_payment_one_instant_past_the_grace`, `withdraw_accepts_the_largest_fee`, `withdraw_rejects_a_fee_over_the_bound`, `owner_rejects_a_fee_over_the_bound` |
| K5, K6, the state | `pocket_rules` | `withdraw_rejects_an_understated_count`, `withdraw_rejects_keeping_the_old_count`, `withdraw_rejects_a_count_from_a_later_period`, `withdraw_rejects_a_transaction_that_adds_the_asset`, `withdraw_rejects_a_manager_adding_a_supplier`, `withdraw_rejects_a_manager_removing_a_supplier`, `owner_rejects_a_count_changed_with_the_approval`, `owner_adds_a_supplier`, `owner_writes_the_longest_list`, `owner_rejects_a_list_one_too_long` |
| The owner's approval, rule by rule | `pocket_rules` | `owner_release_r1_the_manager_is_stopped`, `owner_release_r1_the_owner_passes`, `owner_release_r2_the_manager_is_stopped`, `owner_release_r2_the_owner_passes`, `owner_release_r3_the_manager_is_stopped`, `owner_release_r3_the_owner_passes`, `owner_release_gate_the_manager_is_stopped`, `owner_release_gate_the_owner_passes`, `owner_release_all_at_once`, `owner_needs_neither_settings_nor_safe_nor_bounds`, `owner_script_that_was_invoked_releases`, `owner_script_that_was_not_invoked_does_not_release`, `owner_stranger_signature_does_not_release` |
| K12, a pocket is created empty | `pocket_rules` | `publish_rejects_a_pocket_created_with_the_asset`, `publish_rejects_the_asset_under_another_output_of_the_pocket`, `publish_accepts_a_pocket_created_with_ada_and_other_tokens`, `publish_accepts_the_asset_elsewhere_in_the_transaction` |
| K7, K10, parameters | `pocket_rules` | `publish_accepts_the_initial_state`, `publish_accepts_the_longest_list`, `publish_rejects_a_list_one_supplier_too_long`, `publish_rejects_registration_with_a_count`, `publish_rejects_registration_with_a_period`, `publish_rejects_malformed_state`, `publish_accepts_a_cap_of_zero`, `publish_rejects_a_negative_cap`, `publish_rejects_a_period_offset_as_long_as_the_period`, `publish_rejects_a_negative_period_offset`, `publish_rejects_a_pending_pause_ttl_of_zero`, `publish_accepts_a_grace_of_zero`, `publish_rejects_a_negative_grace`, `publish_rejects_a_fee_bound_of_zero`, `publish_accepts_unregistration_when_the_owner_removes_the_rule`, `publish_rejects_unregistration_while_still_listed`, `withdraw_rejects_a_payment_without_the_pause_settings`, `withdraw_rejects_a_payment_without_the_safe`, `withdraw_rejects_a_transaction_that_does_not_spend_the_pocket` |
| K14 on a real ledger | native script, through the safe | `shop.integration.test.ts`, "pays by link": sent from the safe; a third party's spend without the link key is refused by the ledger; a recipient with no funds at all receives it, its fee paid from the link; the same link a second time finds nothing; another link is taken back into the safe by the owner, and a stranger cannot |
| K1, K9 | | None yet |

### How the tests are checked

A test that cannot fail proves nothing. Each rule's tests are checked by
mutation: `just -f on-chain/Justfile mutants` breaks one condition of the
validator at a time and runs the tests against the broken copy. Every mutant
has to turn red the tests named for it in
`on-chain/scripts/mutation-check.mjs`. A mutant that no test notices, or that
the tests named for it do not notice, fails the check.

| Rule | Mutants | Killed by the tests named for them |
|---|---|---|
| `brake` | 14 | 14 |
| `daily_cap_token` | 24 | 24 |
| `tusd` | 5 | 5 |
| `suppliers_only` | 17 | 17 |
| `tars` | 5 | 5 |
| `subscription` | 28 | 28 |
| `billing` (shared code) | 8 | 8 |
| `subscription_gate` | 8 | 8 |
| `deposit_from_safe` | 5 | 5 |
| `scheduled_payment` | 27 | 27 |
| `pocket_rules` | 35 | 35 |
| `script_store` | 3 | 3 |

The mutants cover each condition of each handler: the parameter and initial
state checks, the owner's exemption in both directions, each bound off by one
(the cap by one unit, the hold deadline by one millisecond, the period edge by
one instant), and the accounting itself (counting lovelace instead of the
token, matching the asset by name only, forgetting earlier spends, netting
what the transaction mints; for R2, matching suppliers by payment key only,
counting script inputs or minted tokens as the manager's own funds, ignoring
burns, and the funding bound off by one unit).

## 10. Threat model

The adversary is a manager, or anyone holding a manager's key, who builds
transactions by hand. The app is a convenience, not a security boundary.

### Defended at this commit

Identifiers are those of the Cardano Developer Portal's smart-contract
vulnerability catalogue.

- **Spending more than the cap** (K2). The count is kept in the pocket's own
  datum and advanced on every spend, so the cap holds over any number of
  transactions in a period, and over any number of outputs in a transaction.
- **Draining the stablecoin under an ADA-only limit** (K2). The cap counts the
  asset named in its parameters. A limit that counts lovelace would approve a
  transaction that moves every token and no ADA.
- **Moving the asset out by another route** (`token-security`,
  `double-satisfaction`; K2). The count is what left the NFT-bearing pocket
  UTxO: burns, outputs at the pocket's address without the NFT, and transfers to
  another pocket all count. Each instance counts its own pocket only, so two
  pockets spent together are each charged their own outflow.
- **Look-alike tokens** (`other-token-name`; K2). The asset is matched on policy
  and name. A token with the same name under another policy neither uses up the
  budget nor offsets the real asset leaving.
- **Choosing which day is charged** (`time-handling`; K2). A spend is charged to
  the period its whole validity range lies in. A range that crosses a period
  boundary, or lacks a bound, is rejected, so a backdated or open-ended range
  gives no access to another day's budget.
- **Writing a convenient count** (K6). Of all the states a transaction could
  write to the pocket's datum, the rule accepts exactly one. The initial state
  is validated at registration and the stored period never moves back. The
  state is two integers, so the datum cannot be bloated through it.
- **Spending while paused** (K4). The brake rejects any spend the owner did not
  approve while a pause is in force or held by a proposal.
- **Forged or substituted pause flag** (`missing-utxo-authentication`,
  `other-token-name`; K10). The flag is read only from the reference input
  carrying the Settings NFT named in the rule's parameters; look-alikes under
  another policy or name are ignored, and a missing or malformed Settings value
  rejects the transaction.
- **Someone else pulling the brake** (denial of service; K4). Proposals can be
  written only by the Settings' `propose_auth`, and only the authentic Settings
  UTxO is read.
- **Deregistering a rule to freeze a pocket** (`certificate-deregistration`;
  K7). `publish` accepts unregistration only while the rule leaves the pocket,
  identified by its NFT, and refuses every other certificate.
- **Decoy outputs** (`missing-utxo-authentication`; K10). An output at the
  pocket's address without the pocket NFT is never read as the pocket.
- **Using the owner's exemption to rewrite rule data** (`evaluation-order`;
  K5). In both rules the data is read and checked before, and independently
  of, the approval: an approved spend leaves the brake's marker and the cap's
  count exactly as they were.
- **Paying the pocket to someone unlisted** (K3). R2 counts value, per
  asset: whatever goes to an unlisted output or is burned must be covered by
  key-locked inputs. A self-payment disguised as change, a payment to the
  supplier's key under another stake key, tokens parked at the pocket's
  address without its NFT, a burn, or another pocket's input offered as
  funding are all refused; so are deposit-taking certificates, treasury
  donations and governance proposals, which would move value outside the
  outputs.
- **Dodging the subscription** (K12). Crossing a step without paying, paying
  one unit short or to another address (the same key under another stake key
  is another address), writing a lower count, filing a load under an earlier
  period, or extending "paid until" by part of a month or from a past date
  are all refused. Splitting a load between two pockets in one transaction
  counts both; loading a pocket from outside the safe, or partly from
  outside, is refused by `deposit_from_safe`, so the count cannot be
  bypassed. The owner's approval does not lift the count.
- **Inflating the subscription** (K12). The prices are read only from the
  Settings NFT fixed in the safe's rule and never above its ceilings;
  overpaying is refused; a payment from the safe to a key, or money coming
  back into the safe, is not counted.
- **A lapsed shop's managers** (K12). After "paid until" plus the grace
  period, a manager's payment is refused; the gate reads "paid until" only
  from the safe's NFT-bearing UTxO at its address, so a look-alike claiming a
  paid subscription is ignored.
- **Redirecting a scheduled payment** (`double-satisfaction`, `time-handling`;
  K13). An executor cannot pay early, pay less, pay another address (the same
  key under another stake key included), keep part of the rest or of its ADA,
  change the schedule, split the rest, or make one payment serve two
  schedules; only the owner cancels.
- **Faking the passage of time** (`time-handling`; K4). The end of a hold is
  proved only by the transaction's lower validity bound, which the ledger does
  not accept from the future. An upper bound proves nothing.

The rules are tested one at a time with `aiken check`. Whole pocket
transactions, through the library's wallet and the rules a pocket has, run on
the devnet (`off-chain/src/kaja/shop.integration.test.ts`).

### Review of the new scripts (11 December)

`pocket_rules`, `scheduled_payment` and the payment link, read as an
attacker would. Each real finding was fixed with a test and its mutants.

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | A pocket could be created with the stablecoin already in it: the library's mint does not run the depositors, so that money never went through the safe and the subscription never counted it (K12). | Medium (revenue) | Fixed: `pocket_rules` refuses to register unless the pocket holds none of the asset (`publish_rejects_a_pocket_created_with_the_asset` and three more tests, three mutants). Pockets made with the five separate scripts keep the gap: changing those scripts would change their hashes. |
| 2 | Executing a scheduled installment made the executor pay the beneficiary's minimum ADA (about 1.2 ADA) and the fee: anyone could drain the executor's wallet with many tiny schedules due at once. | Medium (operations) | Fixed: `ada_each` in the datum; each installment takes it from the schedule (five tests, five mutants), and the executor skips schedules that carry less than 1.5 ADA per installment. The script's address changed with it; schedules made before stay at the previous address, which only their owner can cancel. |
| 3 | Anyone can create a schedule that names any owner: it shows in that owner's agenda. | Low | Accepted: the money in it is the creator's, and the named owner can cancel it and keep it. |
| 4 | A payment link is a bearer secret: whoever reads it first (a forwarded chat, a backup) receives the money. | Low, by design | Accepted and said in the app; the owner can take it back while nobody has used it. The secret travels after `#`, so no server sees it. |
| 5 | The links an owner sent are kept in that browser's storage, secret included, so the owner can share or take them back. | Low | Accepted: a script injected into the page could read them; the app loads scripts only from its own origin. |
| 6 | `pocket_rules` cannot be added to a pocket that already holds money (finding 1's fix). | Info | Accepted: move the money back to the safe first. |

A second, independent review (12 December) found two more in the
subscription, both fixed with attack tests and mutants. Both change the
`subscription` and `deposit_from_safe` scripts, so they protect safes and
pockets made from then on; earlier ones keep the gaps (the price Settings,
the test tokens and the script store did not change).

| # | Finding | Severity | Status |
|---|---|---|---|
| 7 | The load was measured as the net currency entering all other scripts together: currency parked in another script and taken out in the same transaction that loads a pocket cancelled the load, so a top-up crossing a step paid nothing; the same netting let currency reach a pocket from outside the safe through `deposit_from_safe`. | High (revenue) | Fixed: each script is counted on its own, and only where it gains (`withdraw_rejects_hiding_a_load_behind_another_script`, `deposit_rejects_tusd_moved_in_from_another_script`, `withdraw_counts_a_script_once_whatever_its_outputs`; three mutants). With it, `deposit_from_safe`'s own check that the safe is spent became implied (only the safe can give what enters the pocket); its two mutants no longer change any result and were dropped. |
| 8 | The payment to the protocol was checked as the total paid to its address: two safes spent in one transaction, each owing the same amount, were both settled by one payment. | Medium (revenue) | Fixed: a payment counts for a safe only when its inline datum is that safe's script hash (`withdraw_rejects_a_payment_naming_another_safe`, `withdraw_rejects_a_payment_naming_no_safe`, `withdraw_accepts_the_payment_naming_this_safe`; three mutants). |

A third review (12 December, 19 attack tests, kept in
`on-chain/validators/kaja/caza.test.ak`, each now a rejected transaction)
found these, all fixed with tests and mutants:

| # | Finding | Severity | Status |
|---|---|---|---|
| 9 | The subscription's registration took an initial state in any transaction: the owner could remove the rule and add it back, starting another free period with nothing counted. | Medium-high (revenue) | Fixed: the rule registers only in the transaction that creates the safe (its token is minted there) (`publish_rejects_registering_outside_the_safes_creation`). Safes made before keep the gap. |
| 10 | The free first period was measured from the end of the transaction's validity range, which the builder chooses (up to ~36 h ahead). | Low | Fixed: from its start (`publish_rejects_a_free_period_stretched_by_the_range_end`). |
| 11 | Double satisfaction between versions of `scheduled_payment`: "one schedule per transaction" counts only its own address, so a schedule of an earlier version and one of this version to the same beneficiary could share one payment (and one giving back), the executor keeping the other. | Medium | Fixed: a payment (and what goes back to the owner) counts only when its inline datum names the schedule's own output (`execute_rejects_a_payment_naming_no_schedule`, `..._naming_another_schedule`, `execute_rejects_giving_back_without_naming_the_schedule`). The earlier versions (v0, v1) are retired: the executor runs only this one, and the app lists an owner's older schedules to cancel them (their scripts are kept in `validators/kaja/legacy/`, hashes checked in `off-chain/src/kaja/schedule.test.ts`). The named payment needs more ADA: 2.2 ADA per installment is set aside now (was 1.6). |
| 12 | A schedule's continuation (and what goes back) protected only the asset and the ADA: any other token it held went to the first executor. | Low | Fixed: every other token stays, or goes back whole (`execute_rejects_taking_another_token`, `execute_rejects_keeping_another_token_after_the_last`). |
| 13 | The example gift card (`giftcard.ak`, the template, not Kaja): one burn released every output of the script spent in the same transaction. | Low | Fixed: one gift card per transaction (`fail_redeem_two_gifts_with_one_burn`). |

These change the `subscription`, `scheduled_payment` and gift-card scripts.
None is in the deployment (the price Settings, the test tokens and the
script store did not change), so nothing was redeployed: new safes and new
schedules use them.

### Design decisions to be aware of

- **Pausing is immediate and takes one signature; releasing takes the full
  propose-and-apply path.** This asymmetry is deliberate: stopping must be fast,
  and resuming must be deliberate.
- **An unapplied pause is temporary.** If the owner proposes a pause and the
  apply step never lands, the pockets resume after the hold window. The window
  is `pending_pause_ttl` past the proposal's `next_apply`, and the proposer
  chooses `next_apply` (the library enforces only a minimum), so the proposer
  decides how long an unconfirmed pause holds.
- **With partners, one partner can pause.** If the pause Settings'
  `propose_auth` is satisfiable by a single partner, that partner alone stops
  every pocket for the hold window, and can repeat it. Stopping the shop is
  meant to be within any one partner's reach. Making a pause last without
  renewing it, and releasing one in force, go through `apply_auth`.
- **A payment link is a bearer link.** Whoever holds it can receive the
  money, as with cash in an envelope. The app says so, and the owner can take
  it back while nobody has used it.
- **The owner is not bound by the rules.** The rules restrain managers. The
  owner can spend from a pocket freely, change its rules, or close it.
- **The subscription can be left, not dodged.** An owner who stops paying
  keeps full control of the money (K8); only the managers' payments stop. An
  owner can also remove the rules (`UpdatePermissions`) or close the wallets:
  revenue depends on the service being worth paying for. Moving money to
  pockets other than through the safe is refused by the pockets themselves.
- **Volume months are fixed 30-day windows**, not calendar months, counted
  from a fixed origin (shifted to midnight in UTC-3); a paid month is 30 days
  from when it starts.

### Assumptions and out of scope

- **The owner's key is safe.** Whoever holds it controls everything, as with
  any wallet. On mainnet it belongs in a hardware wallet.
- **A script owner decides what it approves.** If `owner` is a script, its mere
  invocation approves every check that consults it in the transaction (the
  library's `is_authorized` convention). The base case is a key.
- **Manager and listed supplier colluding.** A manager can pay a listed
  supplier who hands the money back. No contract can tell; the daily cap bounds
  it and the chain records it.
- **Front-running the brake.** A manager's payment that lands before the
  owner's pause proposal is valid. The brake binds from the block that includes
  the proposal.
- **The library is pre-release and unaudited.** Kaja pins its versions. The
  library's own assumptions (smart-wallet spec §8) carry over; three matter
  here: deposits are open unless a depositor script restricts them, so anyone
  could fill a wallet with unwanted tokens (hence `asset_deposit_allow_list` on
  every wallet, §6.1); funds sent without a `Deposit` are stuck (§8); and the
  Settings `apply_delay` is not validated on chain, so the deployment must set
  it and check it.
- **A pocket's ADA has no daily cap in this design.** A pocket holds a little
  ADA for minimum UTxO values and fees. A manager can send it only to a listed
  supplier (K3) or spend it as the fee, which `fee_cap` bounds per transaction.
  The library's `lovelace_spending_period_limit` can cap it per day; whether to
  add it is decided when the pocket is assembled and its execution budget is
  measured.
- **The operator's Settings must stay available.** Every spend of a safe reads
  the price Settings UTxO. The library keeps its NFT locked at the Settings
  script; the operator can change the value (within the ceilings, with 30
  days' notice) but not remove the UTxO. The apply delay, which is the notice period, is
  not validated on chain (smart-wallet spec §8 notes the same for every
  Settings instance): the deployment sets it and publishes it.
- **Prices in pesos are set by the operator** (provisional design, nothing
  deployed). A peso safe would pay the dollar price converted by the
  operator, who publishes the peso amounts. Risk: the operator sets a high
  conversion. Bounds: 30 days' notice before any change, the safe's ceilings
  (3 times the prices when it was created, so inflation can eventually reach
  them), paying months ahead at the price in force, and leaving at any time.
  An on-chain exchange rate with a cap on each update was considered and left
  out: the library's Settings cannot bound how far a value moves per update.
- **Not yet covered.** K1 and K9 are stated but not tested on their own yet.
- **Not applicable.** `cheap-spam` (no shared open state: one pocket per
  manager, the safe only the owner moves), `hash-grinding` (no attacker-chosen
  hashes) and `signature-domain-separation` (no off-chain signed messages).

## 11. Implementation

- Rules: `on-chain/validators/kaja/` (Aiken). Shared test fixtures:
  `on-chain/lib/kaja/fixtures.ak`.
- Library contracts: `input-output-hk/contracts-library-aiken` (Aiken package)
  and `@contracts-library/meshjs` (precompiled validators and transaction
  parts), both pinned.
- Compiled validators: `blueprint/plutus.json` (CIP-57).
- Transactions: `off-chain/src/kaja/` (MeshJS, browser-safe: nothing in it
  imports Node-only modules, which a unit test checks).
- Web app: `web/` (Vite, React). It imports the off-chain library and builds
  no transaction itself; provider keys are given at run time only.
- Deployment: `off-chain/src/kaja-cli.ts` (Node), behind `just deploy-preprod`,
  `just verify-preprod` and `just demo-preprod` in `off-chain/`. What a
  deployment consists of is `deployments/<network>.json`; every shop's safe
  and pockets are derived from it and from the shop's own plans. It records
  the price Settings of each currency with its prices at launch, the month,
  the grace period and the test tokens' policies.
