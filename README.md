# Kaja

**The shop's digital safe.** Kaja is a non-custodial treasury for a small
business on Cardano. The owner holds the safe, and each manager gets a *pocket*
that can spend only inside rules the chain enforces: a daily cap per token
(counted on the stablecoin itself, not only on ADA), payments to listed
suppliers only, and a panic brake the owner pulls with one transaction.

It is for the owner of a shop, a restaurant or a small farm whose employees pay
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
| Rule R5 `payment_fee`, the protocol's fee on pocket payments: 1 % (its maximum, the notice before a change and the settlement threshold are not decided yet) | Done and tested: [`on-chain/validators/kaja/`](on-chain/validators/kaja/); installed in every pocket |
| Test stablecoin `tUSD` for devnet and preprod (a faucet, no value) | Minting policy done and tested: [`on-chain/validators/kaja/tusd.ak`](on-chain/validators/kaja/tusd.ak) |
| Transactions: create the safe and a pocket with all its rules, deposit, top up a pocket from the safe, pay a supplier (settling the protocol's fee when due), pause and release, edit the suppliers, close a pocket and take back its scripts' ADA | Built and run end to end on a local devnet: [`off-chain/src/kaja/`](off-chain/src/kaja/) |
| Other transactions (scheduled payments, changing a manager or a rule) | Planned |
| Web app | Planned |
| Preprod deployment | Planned |

## Team

- **Maxi Fraggetta**: product owner, shop-software operator.
- Built with Claude Code (Anthropic) as AI pair programmer.

## Build and test

Requirements: [`just`](https://just.systems), [Aiken](https://aiken-lang.org)
v1.1.24, Node.js 22 or later and, for the devnet end-to-end test,
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`).
`cardano-init doctor` reports what is missing.

```bash
just build    # Aiken validators, then the off-chain library
just test     # Aiken tests, off-chain unit tests, devnet end-to-end test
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

Each component has its own `Justfile` (`on-chain/`, `off-chain/`, `devnet/`);
`just -f <dir>/Justfile --list` shows its targets. [`AGENTS.md`](AGENTS.md)
describes how the components fit together.

## What is ours, and what comes from the template and ContractsLibrary

Kaja's own protocol is the spending rules. ContractsLibrary provides what they
plug into, and the cardano-init template provides the project around them.

| What | Where | Origin |
|---|---|---|
| The spending rules, the reference-script store, the test token, their tests and fixtures, and the mutation check | `on-chain/validators/kaja/`, `on-chain/lib/kaja/`, `on-chain/scripts/` | Written for this project |
| Kaja's transaction builders and their tests | `off-chain/src/kaja/` | Written for this project |
| The Kaja specification | `spec/kaja.md` | Written for this project |
| The delegated-script framework, authorization and Settings helpers the rules are built on | Aiken dependency `input-output-hk/contracts-library-aiken` v0.2.0 | [ContractsLibrary](https://github.com/input-output-hk/contracts-library), unmodified. In use and tested. |
| Settings, holding the pause flag the `brake` rule reads | npm dependency `@contracts-library/meshjs` 0.2.0 (precompiled validators) | ContractsLibrary, unmodified. In use: the devnet end-to-end test launches it and flips the flag. |
| Smart wallet (the safe and each pocket), Settings for each wallet's signers and for the protocol's fee rate, `asset_deposit_allow_list`, `fee_cap` | The same npm dependency | ContractsLibrary, unmodified. In use: Kaja's builders create, fund, spend and close wallets with the library's transaction parts. |
| `UpdatePermissions` as the way to replace a rule, vesting for scheduled payments | The same npm dependency | ContractsLibrary. Planned: not wired yet. |
| Project layout, build and test wiring, devnet driver | `Justfile`, `*/Justfile`, `devnet/`, `AGENTS.md`, `off-chain/scripts/` | Generated by [cardano-init](https://github.com/input-output-hk/cardano-init) 0.6.1 |
| Gift-card example and its pause flag | `on-chain/validators/giftcard.ak`, `on-chain/lib/helpers.ak`, `on-chain/lib/protocol_settings.ak`, `off-chain/src/`, `spec/giftcard.md` | Generated by cardano-init; `protocol_settings.ak` is also read by the `brake` rule |

The gift-card example stays until Kaja's own transactions replace it: it is what
the devnet end-to-end test exercises today. The library is pre-release and not
audited; its validators ship precompiled in the npm package, so they are not in
`blueprint/plutus.json`.

## Network and secrets

`CARDANO_NETWORK` in the committed root [`.env`](.env) selects the network
(`preview`, `preprod` or `mainnet`); the other keys there are connection
details a local devnet fills in. **Secrets never go in that file.** The
provider key (`DEMETER_API_KEY`) and the wallet mnemonic (`MNEMONIC`) belong in
`off-chain/.env.local`, which is git-ignored. Start from
[`off-chain/.env.example`](off-chain/.env.example).
