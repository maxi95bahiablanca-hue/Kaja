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
cannot be skipped.

### What the library ships and what Kaja adds

The library already ships spending rules. Three of them come close to what a
shop needs and stop short of it, by their own documentation:

| Library rule | What it does | Why a shop needs more |
|---|---|---|
| `lovelace_spending_limit`, `lovelace_spending_period_limit` | Cap the wallet's ADA outflow | The smart-wallet spec (§8): "native tokens are not counted and can leave in any amount". A shop's money is a stablecoin, which is a native token. |
| `full_recipient_allow_list`, `payment_staking_allow_list` | Every output outside the wallet must go to a listed address | That includes the fee payer's change. The usage guide: "allow-lists must include the transaction's change output". Listing the manager's own address so that change works also lets the manager pay the pocket's funds to that address. |
| the same allow-lists | The list is a script parameter | Adding a supplier changes the script hash: unregister the old script and register a new one. |

Kaja adds three rules and reuses everything else:

| Rule | Adds |
|---|---|
| `daily_cap_token` (R1) | A per-period cap on the net outflow of one chosen asset, any policy, with state. |
| `suppliers_only` (R2) | An allow-list that counts only value leaving the pocket, per asset, so a manager's own change is fine and a disguised self-payment is not. The list is state, so the owner edits it with one transaction. |
| `brake` (R3) | A pause the owner engages with one transaction, for all pockets, read from a library Settings UTxO. |

## 2. Status at this commit

| Part | Origin | Status |
|---|---|---|
| `smart_wallet` (safe and pockets) | contracts-library, precompiled in `@contracts-library/meshjs` | Not wired yet |
| `settings` (wallet floors), `settings_typed` (pause flag) | contracts-library | `settings_typed` is driven by the scaffold's off-chain code; floors not wired yet |
| `fee_cap`, `asset_deposit_allow_list`, `lovelace_spending_period_limit`, `linear_vesting` | contracts-library | Not wired yet |
| `lib/protocol_settings.ak` (`ProtocolSettings { pause_protocol }`) | cardano-init scaffold | In use by `brake` |
| **R3 `brake`** | Kaja, `on-chain/validators/kaja/brake.ak` | **Implemented and tested** |
| R1 `daily_cap_token` | Kaja | Specified below; not implemented |
| R2 `suppliers_only` | Kaja | Specified below; not implemented |
| R4 `tusd` (test stablecoin) | Kaja | Specified below; not implemented |
| Off-chain actions, web app, preprod deployment | Kaja | Not built |
| Gift-card example (`giftcard.ak`, [`giftcard.md`](giftcard.md)) | cardano-init scaffold | Still present; it is removed when Kaja's own transactions replace it |

## 3. Who uses this, and who pays

**The customer is the owner of a small business with employees who handle
money**: a shop, a restaurant, a small farm. Today that owner has two options
for paying suppliers when not on the premises. Make every payment personally,
so suppliers wait; or hand someone the bank login or the cash, so the only
limit is trust.

- The **owner** is the customer: the one who decides to use Kaja, sets the
  rules, and pays for it.
- **Managers** are users. They pay suppliers from a phone, inside the limits,
  without calling the owner.
- **Suppliers** need nothing but an address. They are paid in a stablecoin.

Why the owner would choose it over what exists: the limits are enforced by the
ledger rather than by trust in a person; the funds never leave the business's
own control; and the owner can stop everything with one transaction.

**Why now.** AlphaGrowth's DeFi audit, as cited in the hackathon kickoff deck,
scores Cardano 51.3 / 100, with "Multisig & treasury" at 43.8 and "Wallets" at
50.0 among its weakest categories. The same deck lists "Business smart
accounts" (smart wallet, settings) and "Team treasury and payroll" (smart
wallet, vesting) among the dApps to build in those categories. Kaja is a
business account for the smallest kind of business: one owner, a few managers,
no crypto team.

**Where a fee could be charged.** No fee is implemented, and whether to charge
one, where, and how much are business decisions this document does not make.
The design leaves three places for it:

1. *In the transactions the app builds.* Any action can carry one more output
   to the operator. Enforced by the app, and visible in the transaction the
   user signs.
2. *As one more delegated script.* Pockets take rules as plug-ins, so a fee rule
   can be another entry in `spenders` (charged per manager payment) or in
   `depositors` (charged per top-up), requiring an output to the operator in
   that action. Enforced on-chain, per pocket.
3. *As a scheduled payment.* A subscription is a recurring payment from the safe
   through the library's `linear_vesting`, which the owner creates and can stop.

Because the protocol is non-custodial, the owner can always remove a fee rule or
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
    vesting["linear_vesting<br/>scheduled payments"]
  end

  subgraph kaja["Kaja rules (this repository)"]
    r1["R1 daily_cap_token"]
    r2["R2 suppliers_only"]
    r3["R3 brake"]
  end

  owner -- "tops up" --> safe
  safe -- "top-up (owner signs)" --> pocket
  safe -- "scheduled payment" --> vesting
  manager -- "pays, within the rules" --> pocket
  pocket -- "payment" --> supplier
  vesting -- "claim on the due date" --> supplier
  pocket -. "every spend runs" .-> r1 & r2 & r3 & feeCap
  safe -. "every spend runs" .-> feeCap
  safe & pocket -. "every deposit runs" .-> depositList
  safe -. "reads" .-> floors
  pocket -. "reads" .-> floors
  r3 -. "reads" .-> pause
  owner -- "pause / release" --> pause
```

### 6.1 Instances

For one shop with one manager:

| Instance | Contract | Configuration |
|---|---|---|
| Safe floor | library `settings` | `WalletConfig { members: [owner], threshold: 1 }` |
| Pocket floor | library `settings` | `WalletConfig { members: [manager, owner], threshold: 1 }`, with an apply delay so a change of manager is visible before it takes effect |
| Pause flag | library `settings_typed` | `ProtocolSettings { pause_protocol: False }`, no apply delay |
| Safe | library `smart_wallet`, `admin = owner` | `spenders`: `fee_cap`. `depositors`: `asset_deposit_allow_list` (ADA and the stablecoin) |
| Pocket | library `smart_wallet`, `admin = owner` | `spenders`: `fee_cap`, `daily_cap_token`, `suppliers_only`, `brake`. `depositors`: `asset_deposit_allow_list` (ADA and the stablecoin) |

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

### 7.3 R1 `daily_cap_token` (specified, not implemented)

A stateful rule. Parameters: the pocket, one asset (policy and name), a cap, a
period length and offset (a day, cut at the shop's local midnight), and the
owner. State: `{ period, spent }`, starting at `{ 0, 0 }`.

On a spend the owner did not approve: both validity bounds are finite and fall
in the same period; the asset's net outflow from the pocket (NFT-bearing input
minus NFT-bearing output, so every way of leaving counts) is added to `spent`
if the period is the stored one, or starts a new count if it is later; the
total must not exceed the cap; an earlier period is rejected; the output state
must be exactly the new one. On a spend the owner approved: no limit, and the
state must be unchanged.

One instance caps one asset: the pocket's stablecoin. See §10 for the pocket's
ADA.

### 7.4 R2 `suppliers_only` (specified, not implemented)

A stateful rule whose state is the list of supplier addresses (bounded in
length). On a spend the owner did not approve: the list is unchanged; the
transaction has no hidden outflows (the library's `no_hidden_outflows`); and,
for every asset, the amount sent to addresses outside the list plus the amount
burned is at most the amount the transaction's key-locked inputs brought in. So
a manager may add a personal UTxO to pay the fee and take the change back,
while value that was in the pocket can only reach a listed supplier or the fee.
Only key-locked inputs count as outside funding, so two pockets spent in one
transaction cannot each claim the other's funds as "outside". Rewriting the
list is part of the rule's own transition, open to a transaction the owner
approves and to no other.

### 7.5 R4 `tusd` (specified, not implemented)

A minting policy for a **test** stablecoin used on devnet and preprod. Minting
and burning both require the issuer's signature, and only the one asset name is
allowed. It has no value and is not part of the product: on mainnet the shop
uses an existing stablecoin.

## 8. Transactions

Off-chain builders for these do not exist yet (§2). The table states which
contracts each action touches and who must approve it.

| Action | Contracts | Approval |
|---|---|---|
| Create the safe / a pocket | `settings` launch; `smart_wallet` `Mint`, registering every delegated script | Owner |
| Deposit into the safe | `smart_wallet` `Deposit`; `asset_deposit_allow_list` | Anyone |
| Top up a pocket | Safe `Spend` and pocket `Deposit` in one transaction | Owner |
| Pay a supplier from a pocket | Pocket `Spend`; all four `spenders`; reference inputs: pocket floor, pause Settings | Manager |
| Pay anything from a pocket, or beyond its limits | Pocket `Spend`; all four `spenders` | Owner |
| Pay from the safe | Safe `Spend`; `fee_cap` | Owner (or M-of-N partners) |
| Scheduled payment (suppliers, rent, wages) | Safe `Spend` into library `linear_vesting`; the payee claims on the due date | Owner; then the payee |
| Pause | Pause Settings `Propose` (binds at once), then `Apply` | Owner |
| Release | Pause Settings `Propose`, then `Apply` (binds when applied) | Owner |
| Add or remove a supplier | Pocket `Spend` that rewrites R2's list | Owner |
| Change a pocket's manager | Pocket floor `Propose`, wait, `Apply` | Owner |
| Change a pocket's rules | Pocket `UpdatePermissions`, registering and unregistering scripts | Owner |
| Close a pocket | Pocket `Close`: burns the NFT, unregisters every script, releases the funds | Owner |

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
  runs the wallet and four delegated scripts in one transaction, which has to
  fit the per-transaction execution budget. Measured figures are published with
  the preprod deployment; none are estimated here.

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
  that was in a pocket leaves it only to a listed supplier or as the fee.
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
  script instances. The test token's issuer key is outside the product.
- **K10. Authentic state only.** A rule reads pocket state only from the UTxO
  carrying the pocket NFT, and the pause flag only from the UTxO carrying the
  Settings NFT fixed in its parameters.

### Traceability

Tests live next to each validator (`aiken check`). Invariants whose rule is not
implemented yet have no tests yet.

| Invariant | Tests (in `on-chain/validators/kaja/brake.test.ak`) |
|---|---|
| K4, pause in force | `withdraw_accepts_a_manager_spend_while_not_paused`, `withdraw_rejects_a_manager_spend_while_paused`, `withdraw_rejects_a_manager_spend_while_paused_however_late`, `withdraw_rejects_a_stranger_signature_while_paused` |
| K4, pause proposed | `withdraw_rejects_a_manager_spend_once_a_pause_is_proposed`, `withdraw_rejects_a_manager_spend_at_the_hold_deadline`, `withdraw_rejects_a_lapse_claimed_with_the_upper_bound_only`, `withdraw_accepts_a_manager_spend_after_an_unapplied_pause_lapsed` |
| K4, release proposed | `withdraw_rejects_a_manager_spend_while_a_release_is_only_proposed` |
| K4, who can pause | `control_the_owner_can_propose_a_pause`, `nobody_else_can_propose_a_pause`, `withdraw_ignores_a_pause_in_another_settings_instance` |
| K4, the owner's approval | `withdraw_accepts_an_owner_spend_while_paused`, `withdraw_accepts_an_owner_spend_without_the_pause_settings`, `withdraw_accepts_a_script_owner_that_was_invoked`, `withdraw_rejects_a_script_owner_that_was_not_invoked` |
| K4, every state at once | `prop_withdraw_approves_iff_owner_signed_or_not_paused` (property test) |
| K4, parameters | `publish_rejects_registration_without_a_hold_window` |
| K5 | `publish_accepts_registration_with_the_canonical_marker`, `publish_rejects_registration_with_another_marker`, `withdraw_rejects_a_rewritten_marker`, `withdraw_rejects_a_rewritten_marker_even_when_the_owner_signs` |
| K7 | `publish_accepts_unregistration_when_the_owner_removes_the_rule`, `publish_accepts_unregistration_when_the_pocket_is_closed`, `publish_rejects_unregistration_while_still_listed`, `publish_rejects_out_of_band_unregistration`, `publish_rejects_unregistration_justified_by_a_decoy`, `publish_rejects_any_other_certificate` |
| K10 | `withdraw_rejects_a_manager_spend_without_the_pause_settings`, `withdraw_rejects_pause_settings_under_a_forged_policy`, `withdraw_rejects_pause_settings_under_another_token_name`, `withdraw_ignores_a_look_alike_claiming_not_paused`, `withdraw_rejects_a_malformed_pause_value`, `withdraw_ignores_a_decoy_pocket_output`, `withdraw_rejects_a_transaction_that_does_not_spend_the_pocket` |
| K1, K2, K3, K6, K8, K9 | None yet |

## 10. Threat model

The adversary is a manager, or anyone holding a manager's key, who builds
transactions by hand. The app is a convenience, not a security boundary.

### Defended at this commit

Identifiers are those of the Cardano Developer Portal's smart-contract
vulnerability catalogue.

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
  K5). The data check runs before, and independently of, the approval check.
- **Faking the passage of time** (`time-handling`; K4). The end of a hold is
  proved only by the transaction's lower validity bound, which the ledger does
  not accept from the future. An upper bound proves nothing.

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
- **The owner is not bound by the rules.** The rules restrain managers. The
  owner can spend from a pocket freely, change its rules, or close it.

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
- **Not yet covered.** K1, K2, K3, K6, K8 and K9 are stated but not enforced or
  tested until their rules and the transaction builders exist (§2).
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
- Transactions: `off-chain/` (MeshJS). Kaja's are not built yet.
