//// Tests for the `tars` test peso token (spec/kaja.md, R4).

use aiken/fuzz
use cardano/assets.{Assets}
use cardano/transaction.{Transaction, placeholder}
use kaja/tars.{max_mint, token_name}

/// The policy's own hash, as the ledger passes it to the handler.
const policy = #"e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0"

const other_policy = #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

/// The policy's verdict on a transaction that mints `minted`. Nobody signs it:
/// the faucet is open to anyone.
fn mint(minted: Assets) -> Bool {
  tars.tars.mint(Void, policy, Transaction { ..placeholder, mint: minted })
}

test mint_accepts_an_amount_within_the_maximum() {
  mint(assets.from_asset(policy, token_name, 100_000_000))
}

test mint_accepts_exactly_the_maximum() {
  mint(assets.from_asset(policy, token_name, max_mint))
}

// Stopped because a transaction mints at most `max_mint`.
test mint_rejects_one_unit_above_the_maximum() fail {
  mint(assets.from_asset(policy, token_name, max_mint + 1))
}

test mint_accepts_a_burn_of_any_size() {
  mint(assets.from_asset(policy, token_name, -5 * max_mint))
}

// other-token-name. Stopped because the policy mints one asset name only.
test mint_rejects_another_asset_name() fail {
  mint(assets.from_asset(policy, "tARSx", 1))
}

// other-token-name. Stopped because nothing else may be minted under the
// policy next to the right name either.
test mint_rejects_a_second_asset_name_next_to_the_right_one() fail {
  mint(
    assets.merge(
      assets.from_asset(policy, token_name, 1),
      assets.from_asset(policy, "tARSx", 1),
    ),
  )
}

test mint_ignores_what_other_policies_mint() {
  mint(
    assets.merge(
      assets.from_asset(policy, token_name, 1),
      assets.from_asset(other_policy, token_name, 5 * max_mint),
    ),
  )
}

/// A quantity to mint or burn: never zero, up to twice the maximum either way.
fn quantity() -> Fuzzer<Int> {
  fuzz.either(
    fuzz.int_between(1, 2 * max_mint),
    fuzz.int_between(-2 * max_mint, -1),
  )
}

// The policy approves exactly the mints up to the maximum, and every burn.
test prop_mint_is_approved_iff_within_the_maximum(minted via quantity()) {
  fuzz.label(
    if minted < 0 {
      @"burn"
    } else if minted <= max_mint {
      @"mint within the maximum"
    } else {
      @"mint above the maximum"
    },
  )
  mint(assets.from_asset(policy, token_name, minted)) == ( minted <= max_mint )
}
