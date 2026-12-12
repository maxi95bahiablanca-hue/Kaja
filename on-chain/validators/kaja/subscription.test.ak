//// Tests for the `subscription` rule on the safe (spec/kaja.md: the
//// subscription, invariant K12). Every property has a transaction that
//// passes and one that is rejected; each `fail` test says what stops it.

use aiken/crypto.{ScriptHash}
use aiken/fuzz
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{
  Address, Script, from_script, from_verification_key, with_delegation_key,
}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum}
use kaja/billing.{Prices, SubState}
use kaja/fixtures.{
  key_output, output_reference, owner_key, pocket_hash, pocket_token_name,
  supplier_key, tusd, tusd_name, tusd_policy, wallet_output,
}
use kaja/subscription

// ---------------------------------------------------------------- fixtures

const safe_hash: ScriptHash =
  #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

const safe_token_name: AssetName = "safe"

const sub_hash: ScriptHash =
  #"d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6"

const price_policy: PolicyId =
  #"c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7"

const price_token_name: AssetName = "settings"

const protocol_key = #"a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5"

const tusd_unit = 1_000_000

/// Kaja's prices: 10 tUSD a period, and 5 tUSD for every 6,000 tUSD loaded.
const base = 10_000_000

const lot_size = 6_000_000_000

const lot_price = 5_000_000

const day = 86_400_000

const period = 30 * day

/// A volume period: [start, finish).
const start = 1_000 * period

const finish = start + period

const noon = start + 3 * day

/// What the safe holds: 20,000 tUSD and 100 ADA.
const balance = 20_000_000_000

fn protocol() -> Address {
  from_verification_key(protocol_key)
}

fn prices_input(policy: PolicyId, prices: Prices) -> Input {
  let value: Data = prices
  Input {
    output_reference: output_reference(9),
    output: Output {
      address: from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, price_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current: value, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn kaja_prices() -> Input {
  prices_input(price_policy, Prices { base, lot_size, lot_price })
}

fn state(
  paid_until: Int,
  period_end: Int,
  loaded: Int,
  lots_paid: Int,
) -> SubState {
  SubState { paid_until, period_end, loaded, lots_paid }
}

fn spenders(s: SubState) -> Pairs<ScriptHash, Data> {
  let data: Data = s
  [Pair(sub_hash, data)]
}

fn safe_value(tusd_quantity: Int) -> Assets {
  assets.merge(assets.from_lovelace(100_000_000), tusd(tusd_quantity))
}

fn safe_input(s: SubState) -> Input {
  Input {
    output_reference: output_reference(0),
    output: wallet_output(
      safe_hash,
      safe_token_name,
      safe_value(balance),
      spenders(s),
    ),
  }
}

fn safe_output(left: Int, s: SubState) -> Output {
  wallet_output(safe_hash, safe_token_name, safe_value(left), spenders(s))
}

/// A pocket of the shop, before and after receiving `amount` tUSD.
fn pocket_in() -> Input {
  Input {
    output_reference: output_reference(1),
    output: wallet_output(pocket_hash, pocket_token_name, tusd(1_000_000), []),
  }
}

fn pocket_out(amount: Int) -> Output {
  wallet_output(pocket_hash, pocket_token_name, tusd(1_000_000 + amount), [])
}

/// A payment to the protocol for this safe: it names the safe in its datum.
fn to_protocol(amount: Int) -> Output {
  let tag: Data = safe_hash
  Output {
    ..key_output(protocol_key, tusd(amount)),
    address: protocol(),
    datum: InlineDatum(tag),
  }
}

fn window(from: Int, until: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(from), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: Finite(until),
      is_inclusive: False,
    },
  }
}

/// The owner moves `load` tUSD from the safe into a pocket and pays
/// `fee` tUSD to the protocol, the subscription going from `before` to
/// `after`, at `now`.
fn top_up(
  load: Int,
  fee: Int,
  before: SubState,
  after: SubState,
  now: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [safe_input(before), pocket_in()],
    reference_inputs: [kaja_prices()],
    outputs: [
      safe_output(balance - load - fee, after),
      pocket_out(load),
      to_protocol(fee),
    ],
    withdrawals: [Pair(Script(sub_hash), 0)],
    validity_range: window(now, now + 5 * 60_000),
    extra_signatories: [owner_key],
  }
}

fn withdraw_with(
  max_base: Int,
  max_lot_price: Int,
  min_lot_size: Int,
  tx: Transaction,
) -> Bool {
  subscription.subscription.withdraw(
    Script(safe_hash),
    safe_token_name,
    tusd_policy,
    tusd_name,
    price_policy,
    price_token_name,
    max_base,
    max_lot_price,
    min_lot_size,
    period,
    0,
    protocol(),
    Void,
    Script(sub_hash),
    tx,
  )
}

fn withdraw(tx: Transaction) -> Bool {
  withdraw_with(base, lot_price, lot_size, tx)
}

fn publish_with(
  min_lot_size: Int,
  offset: Int,
  cert: Certificate,
  tx: Transaction,
) -> Bool {
  subscription.subscription.publish(
    Script(safe_hash),
    safe_token_name,
    tusd_policy,
    tusd_name,
    price_policy,
    price_token_name,
    base,
    lot_price,
    min_lot_size,
    period,
    offset,
    protocol(),
    Void,
    cert,
    tx,
  )
}

fn register() -> Certificate {
  RegisterCredential { credential: Script(sub_hash), deposit: Never }
}

/// The safe's creation (its token minted), valid from `start` for a minute,
/// with the initial state `s`.
fn creation(s: SubState, start: Int) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [safe_output(0, s)],
    mint: assets.from_asset(safe_hash, safe_token_name, 1),
    validity_range: window(start, start + 60_000),
  }
}

const paid = finish + 10 * day

// ---------------------------------------------------------------- publish

// Stopped because the rule is registered only with the safe's creation: added
// back later, it would start another free period with nothing counted.
test publish_rejects_registering_outside_the_safes_creation() fail {
  publish_with(
    lot_size,
    0,
    register(),
    Transaction {
      ..creation(state(noon + period - 1, 0, 0, 0), noon),
      mint: assets.zero,
    },
  )
}

// The free period counts from the transaction's start, not from a far end of its range.
test publish_rejects_a_free_period_stretched_by_the_range_end() fail {
  publish_with(
    lot_size,
    0,
    register(),
    Transaction {
      ..creation(state(noon + period + 30 * 3_600_000, 0, 0, 0), noon),
      validity_range: window(noon, noon + 36 * 3_600_000),
    },
  )
}

test publish_accepts_the_first_period_free() {
  publish_with(
    lot_size,
    0,
    register(),
    creation(state(noon + period - 1, 0, 0, 0), noon),
  )
}

// Stopped because the free first period is one period, not one millisecond more.
test publish_rejects_a_first_period_one_ms_longer() fail {
  publish_with(
    lot_size,
    0,
    register(),
    creation(state(noon + period + 1, 0, 0, 0), noon),
  )
}

// Stopped because a new safe has loaded nothing yet...
test publish_rejects_an_initial_load() fail {
  publish_with(lot_size, 0, register(), creation(state(noon, 0, 1, 0), noon))
}

// ...and paid no lots...
test publish_rejects_initial_lots() fail {
  publish_with(lot_size, 0, register(), creation(state(noon, 0, 0, 1), noon))
}

// ...and counts no period.
test publish_rejects_an_initial_period() fail {
  publish_with(
    lot_size,
    0,
    register(),
    creation(state(noon, finish, 0, 0), noon),
  )
}

// Stopped because a lot cannot be empty: every loading would cost a lot.
test publish_rejects_a_minimum_lot_of_zero() fail {
  publish_with(0, 0, register(), creation(state(noon, 0, 0, 0), noon))
}

// Stopped because the offset shifts the period start within one period.
test publish_rejects_an_offset_as_long_as_the_period() fail {
  publish_with(
    lot_size,
    period,
    register(),
    creation(state(noon, 0, 0, 0), noon),
  )
}

// Stopped because the first period is counted from a known time.
test publish_rejects_an_open_validity_range() fail {
  let tx = creation(state(noon, 0, 0, 0), noon)
  publish_with(
    lot_size,
    0,
    register(),
    Transaction { ..tx, validity_range: interval.everything },
  )
}

// ---------------------------------------------------------------- counting

test withdraw_counts_a_load_below_a_lot() {
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid, finish, 0, 0),
      state(paid, finish, 100 * tusd_unit, 0),
      noon,
    ),
  )
}

test withdraw_adds_to_the_period_count() {
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid, finish, 2_000 * tusd_unit, 0),
      state(paid, finish, 2_100 * tusd_unit, 0),
      noon,
    ),
  )
}

test withdraw_starts_the_first_period() {
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid, 0, 0, 0),
      state(paid, finish, 100 * tusd_unit, 0),
      noon,
    ),
  )
}

test withdraw_starts_a_new_period_from_zero() {
  let next_noon = finish + 3 * day
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid + period, finish, 5_900 * tusd_unit, 0),
      state(paid + period, finish + period, 100 * tusd_unit, 0),
      next_noon,
    ),
  )
}

// K12, the counter. Stopped because the new count must be the old one plus
// the load: one unit less is refused...
test withdraw_rejects_an_understated_count() fail {
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid, finish, 0, 0),
      state(paid, finish, 100 * tusd_unit - 1, 0),
      noon,
    ),
  )
}

// ...and so is keeping the old count.
test withdraw_rejects_keeping_the_old_count() fail {
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid, finish, 0, 0),
      state(paid, finish, 0, 0),
      noon,
    ),
  )
}

// K12, old period. Stopped because the counted period never moves back: a
// load cannot be filed under an earlier, empty period.
test withdraw_rejects_a_load_in_an_earlier_period() fail {
  let earlier = start - 3 * day
  withdraw(
    top_up(
      100 * tusd_unit,
      0,
      state(paid, finish, 5_000 * tusd_unit, 0),
      state(paid, start, 100 * tusd_unit, 0),
      earlier,
    ),
  )
}

// Stopped because the validity range must sit inside one period.
test withdraw_rejects_a_range_across_two_periods() fail {
  let tx = top_up(
    100 * tusd_unit,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 100 * tusd_unit, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      validity_range: window(finish - 60_000, finish + 60_000),
    },
  )
}

// ---------------------------------------------------------------- lots

test withdraw_charges_a_crossed_lot() {
  withdraw(
    top_up(
      200 * tusd_unit,
      lot_price,
      state(paid, finish, 5_900 * tusd_unit, 0),
      state(paid, finish, 6_100 * tusd_unit, 1),
      noon,
    ),
  )
}

test withdraw_charges_two_lots_crossed_at_once() {
  withdraw(
    top_up(
      12_000 * tusd_unit,
      2 * lot_price,
      state(paid, finish, 0, 0),
      state(paid, finish, 12_000 * tusd_unit, 2),
      noon,
    ),
  )
}

// K12, crossing without paying. Stopped because the load completes a lot and
// the protocol gets nothing...
test withdraw_rejects_crossing_a_lot_without_paying() fail {
  withdraw(
    top_up(
      200 * tusd_unit,
      0,
      state(paid, finish, 5_900 * tusd_unit, 0),
      state(paid, finish, 6_100 * tusd_unit, 1),
      noon,
    ),
  )
}

// ...or one unit too little...
test withdraw_rejects_a_lot_paid_one_unit_short() fail {
  withdraw(
    top_up(
      200 * tusd_unit,
      lot_price - 1,
      state(paid, finish, 5_900 * tusd_unit, 0),
      state(paid, finish, 6_100 * tusd_unit, 1),
      noon,
    ),
  )
}

// ...or without counting the lot as paid.
test withdraw_rejects_a_lot_not_recorded() fail {
  withdraw(
    top_up(
      200 * tusd_unit,
      lot_price,
      state(paid, finish, 5_900 * tusd_unit, 0),
      state(paid, finish, 6_100 * tusd_unit, 0),
      noon,
    ),
  )
}

// K12, paying elsewhere. Stopped because a payment counts only at the
// protocol's exact address: the same key under another stake key is not it.
test withdraw_rejects_a_lot_paid_to_another_address() fail {
  let tx = top_up(
    200 * tusd_unit,
    lot_price,
    state(paid, finish, 5_900 * tusd_unit, 0),
    state(paid, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      outputs: [
        safe_output(
          balance - 200 * tusd_unit - lot_price,
          state(paid, finish, 6_100 * tusd_unit, 1),
        ),
        pocket_out(200 * tusd_unit),
        Output {
          ..to_protocol(lot_price),
          address: with_delegation_key(protocol(), supplier_key),
        },
      ],
    },
  )
}

// Stopped because paying the protocol more than due is refused too: the
// amount is exact.
test withdraw_rejects_an_overpayment() fail {
  withdraw(
    top_up(
      100 * tusd_unit,
      1,
      state(paid, finish, 0, 0),
      state(paid, finish, 100 * tusd_unit, 0),
      noon,
    ),
  )
}

// K12. Stopped because the owner's approval does not lift the subscription.
test withdraw_charges_the_owner() fail {
  let tx = top_up(
    200 * tusd_unit,
    0,
    state(paid, finish, 5_900 * tusd_unit, 0),
    state(paid, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  withdraw(Transaction { ..tx, extra_signatories: [owner_key] })
}

// A payment to the owner or a supplier straight from the safe is not loading.
test withdraw_does_not_count_a_payment_to_a_key() {
  let tx = top_up(
    0,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 0, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      inputs: [safe_input(state(paid, finish, 0, 0))],
      outputs: [
        safe_output(balance - 500 * tusd_unit, state(paid, finish, 0, 0)),
        key_output(supplier_key, tusd(500 * tusd_unit)),
      ],
    },
  )
}

// A top-up that also pays a supplier from the safe counts only the top-up,
// not what the pocket already held.
test withdraw_counts_only_the_load_when_the_safe_also_pays_a_key() {
  let s = state(paid, finish, 0, 0)
  let tx = top_up(
    100 * tusd_unit,
    0,
    s,
    state(paid, finish, 100 * tusd_unit, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      outputs: [
        safe_output(
          balance - 600 * tusd_unit,
          state(paid, finish, 100 * tusd_unit, 0),
        ),
        pocket_out(100 * tusd_unit),
        key_output(supplier_key, tusd(500 * tusd_unit)),
      ],
    },
  )
}

// Money coming back into the safe is not loading, and does not lower the count.
test withdraw_does_not_count_a_deposit_into_the_safe() {
  let owner_in = Input {
    output_reference: output_reference(3),
    output: key_output(owner_key, tusd(500 * tusd_unit)),
  }
  let s = state(paid, finish, 100 * tusd_unit, 0)
  let tx = top_up(0, 0, s, s, noon)
  withdraw(
    Transaction {
      ..tx,
      inputs: [safe_input(s), owner_in],
      outputs: [safe_output(balance + 500 * tusd_unit, s)],
    },
  )
}

// Two pockets loaded in one transaction count together: splitting a load
// between pockets does not avoid a lot.
test withdraw_counts_two_pockets_together() {
  let other_in = Input {
    output_reference: output_reference(2),
    output: wallet_output(
      #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3",
      "pocket",
      tusd(0),
      [],
    ),
  }
  let other_out = wallet_output(
    #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3",
    "pocket",
    tusd(3_100 * tusd_unit),
    [],
  )
  let tx = top_up(
    3_000 * tusd_unit,
    lot_price,
    state(paid, finish, 0, 0),
    state(paid, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      inputs: [safe_input(state(paid, finish, 0, 0)), pocket_in(), other_in],
      outputs: [
        safe_output(
          balance - 6_100 * tusd_unit - lot_price,
          state(paid, finish, 6_100 * tusd_unit, 1),
        ),
        pocket_out(3_000 * tusd_unit),
        other_out,
        to_protocol(lot_price),
      ],
    },
  )
}

// K12, splitting. Stopped because the same load split between two pockets
// still completes the lot.
test withdraw_rejects_splitting_a_lot_between_pockets_without_paying() fail {
  let other_in = Input {
    output_reference: output_reference(2),
    output: wallet_output(
      #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3",
      "pocket",
      tusd(0),
      [],
    ),
  }
  let other_out = wallet_output(
    #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3",
    "pocket",
    tusd(3_100 * tusd_unit),
    [],
  )
  let tx = top_up(
    3_000 * tusd_unit,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 6_100 * tusd_unit, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      inputs: [safe_input(state(paid, finish, 0, 0)), pocket_in(), other_in],
      outputs: [
        safe_output(
          balance - 6_100 * tusd_unit,
          state(paid, finish, 6_100 * tusd_unit, 0),
        ),
        pocket_out(3_000 * tusd_unit),
        other_out,
      ],
    },
  )
}

// ---------------------------------------------------------------- the base

test withdraw_extends_by_one_period_for_the_base() {
  withdraw(
    top_up(
      0,
      base,
      state(paid, finish, 0, 0),
      state(paid + period, finish, 0, 0),
      noon,
    ),
  )
}

test withdraw_extends_by_three_periods_paid_ahead() {
  withdraw(
    top_up(
      0,
      3 * base,
      state(paid, finish, 0, 0),
      state(paid + 3 * period, finish, 0, 0),
      noon,
    ),
  )
}

// A lapsed subscription restarts from now, not from when it lapsed.
test withdraw_restarts_a_lapsed_subscription_from_now() {
  let lapsed = start - 20 * day
  withdraw(
    top_up(
      0,
      base,
      state(lapsed, finish, 0, 0),
      state(noon + period, finish, 0, 0),
      noon,
    ),
  )
}

// K12. Stopped because extending a lapsed subscription from when it lapsed
// would charge for time already past and leave it unpaid.
test withdraw_rejects_extending_a_lapsed_subscription_from_the_past() fail {
  let lapsed = start - 20 * day
  withdraw(
    top_up(
      0,
      base,
      state(lapsed, finish, 0, 0),
      state(lapsed + period, finish, 0, 0),
      noon,
    ),
  )
}

// K12. Stopped because a period is not extended for free...
test withdraw_rejects_extending_without_paying() fail {
  withdraw(
    top_up(
      0,
      0,
      state(paid, finish, 0, 0),
      state(paid + period, finish, 0, 0),
      noon,
    ),
  )
}

// ...nor by part of a period: a month and a half for one base...
test withdraw_rejects_extending_by_part_of_a_period() fail {
  withdraw(
    top_up(
      0,
      base,
      state(paid, finish, 0, 0),
      state(paid + period + 15 * day, finish, 0, 0),
      noon,
    ),
  )
}

// ...nor moved back.
test withdraw_rejects_moving_paid_until_back() fail {
  withdraw(
    top_up(
      0,
      0,
      state(paid, finish, 0, 0),
      state(paid - day, finish, 0, 0),
      noon,
    ),
  )
}

test withdraw_charges_the_base_and_a_lot_together() {
  withdraw(
    top_up(
      200 * tusd_unit,
      base + lot_price,
      state(paid, finish, 5_900 * tusd_unit, 0),
      state(paid + period, finish, 6_100 * tusd_unit, 1),
      noon,
    ),
  )
}

// ---------------------------------------------------------------- prices

// K12, ceilings. Stopped because the base in the Settings is one unit above
// the ceiling fixed in the rule...
test withdraw_rejects_a_base_above_the_ceiling() fail {
  let tx = top_up(
    0,
    base + 1,
    state(paid, finish, 0, 0),
    state(paid + period, finish, 0, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(
          price_policy,
          Prices { base: base + 1, lot_size, lot_price },
        ),
      ],
    },
  )
}

// ...or the lot price is...
test withdraw_rejects_a_lot_price_above_the_ceiling() fail {
  let tx = top_up(
    200 * tusd_unit,
    lot_price + 1,
    state(paid, finish, 5_900 * tusd_unit, 0),
    state(paid, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(
          price_policy,
          Prices { base, lot_size, lot_price: lot_price + 1 },
        ),
      ],
    },
  )
}

// ...or the lot is one unit smaller than the smallest allowed.
test withdraw_rejects_a_lot_smaller_than_the_minimum() fail {
  let tx = top_up(
    100 * tusd_unit,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 100 * tusd_unit, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(
          price_policy,
          Prices { base, lot_size: lot_size - 1, lot_price },
        ),
      ],
    },
  )
}

test withdraw_accepts_lower_prices() {
  let tx = top_up(
    0,
    7_000_000,
    state(paid, finish, 0, 0),
    state(paid + period, finish, 0, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(
          price_policy,
          Prices { base: 7_000_000, lot_size, lot_price },
        ),
      ],
    },
  )
}

// Stopped because prices are read only from the Settings NFT fixed in the
// rule: free prices under another policy are not them.
test withdraw_rejects_prices_under_a_forged_policy() fail {
  let forged = #"c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8c8"
  let tx = top_up(
    0,
    0,
    state(paid, finish, 0, 0),
    state(paid + period, finish, 0, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(forged, Prices { base: 0, lot_size, lot_price }),
      ],
    },
  )
}

// Stopped because the rule needs the prices, even for a spend that pays nothing.
test withdraw_rejects_a_spend_without_the_prices() fail {
  let tx = top_up(
    0,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 0, 0),
    noon,
  )
  withdraw(Transaction { ..tx, reference_inputs: [] })
}

// The rule counts what the safe gave, never more: if the pockets get more
// than the safe gives, only the safe's part is counted (and `deposit_from_safe`
// refuses such a deposit anyway).
test withdraw_counts_only_what_the_safe_gave() {
  let owner_in = Input {
    output_reference: output_reference(3),
    output: key_output(owner_key, tusd(100 * tusd_unit)),
  }
  let tx = top_up(
    200 * tusd_unit,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 100 * tusd_unit, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      inputs: [safe_input(state(paid, finish, 0, 0)), pocket_in(), owner_in],
      outputs: [
        safe_output(
          balance - 100 * tusd_unit,
          state(paid, finish, 100 * tusd_unit, 0),
        ),
        pocket_out(200 * tusd_unit),
      ],
    },
  )
}

// Stopped because a negative base would pay the shop back.
test withdraw_rejects_a_negative_base() fail {
  let tx = top_up(
    200 * tusd_unit,
    0,
    state(paid, finish, 5_900 * tusd_unit, 0),
    state(paid + period, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(
          price_policy,
          Prices { base: -lot_price, lot_size, lot_price },
        ),
      ],
    },
  )
}

// Stopped because a negative lot price would pay for the base.
test withdraw_rejects_a_negative_lot_price() fail {
  let tx = top_up(
    200 * tusd_unit,
    0,
    state(paid, finish, 5_900 * tusd_unit, 0),
    state(paid + period, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(price_policy, Prices { base, lot_size, lot_price: -base }),
      ],
    },
  )
}

// Stopped because "paid until" moves only by whole periods, even when free.
test withdraw_rejects_a_free_partial_extension() fail {
  let tx = top_up(
    0,
    0,
    state(paid, finish, 0, 0),
    state(paid + period - 1, finish, 0, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(price_policy, Prices { base: 0, lot_size, lot_price }),
      ],
    },
  )
}

// Stopped because "paid until" never moves back, even by a whole period at a
// base of zero.
test withdraw_rejects_moving_paid_until_back_by_a_period() fail {
  let tx = top_up(
    0,
    0,
    state(paid, finish, 0, 0),
    state(paid - period, finish, 0, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [
        prices_input(price_policy, Prices { base: 0, lot_size, lot_price }),
      ],
    },
  )
}

// ---------------------------------------------------------------- properties

fn loads() -> Fuzzer<(Int, Int)> {
  fuzz.both(fuzz.int_between(0, 20_000), fuzz.int_between(0, 20_000))
}

/// For any count and load, the spend passes exactly when it pays the lots
/// the load completes, and records them.
test prop_lots_are_paid_exactly(scenario via loads()) {
  let (before, load) = scenario
  let before = before * tusd_unit
  let load = load * tusd_unit
  let lots_before = before / lot_size
  let lots_after = ( before + load ) / lot_size
  let due = ( lots_after - lots_before ) * lot_price
  let right = top_up(
    load,
    due,
    state(paid, finish, before, lots_before),
    state(paid, finish, before + load, lots_after),
    noon,
  )
  fuzz.label(
    if due > 0 {
      @"crosses a lot"
    } else {
      @"within a lot"
    },
  )
  and {
    withdraw(right),
    due == 0 || !withdraw(
      top_up(
        load,
        due - 1,
        state(paid, finish, before, lots_before),
        state(paid, finish, before + load, lots_after),
        noon,
      ),
    ),
  }
}

// ---------------------------------------------------------------- reviewed attacks (12 December)

/// Another script the attacker controls, holding tUSD of their own.
const parking: ScriptHash =
  #"e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7"

fn at_parking(amount: Int) -> Output {
  Output {
    address: from_script(parking),
    value: assets.merge(assets.from_lovelace(2_000_000), tusd(amount)),
    datum: NoDatum,
    reference_script: None,
  }
}

/// A top-up of 200 that crosses the lot, while 200 of the 300 parked in
/// another script leave it in the same transaction (to the owner's key).
fn top_up_behind_parking(fee: Int, after: SubState) -> Transaction {
  let tx = top_up(
    200 * tusd_unit,
    fee,
    state(paid, finish, 5_900 * tusd_unit, 0),
    after,
    noon,
  )
  Transaction {
    ..tx,
    inputs: [
      Input {
        output_reference: output_reference(5),
        output: at_parking(300 * tusd_unit),
      },
      ..tx.inputs
    ],
    outputs: [
      at_parking(100 * tusd_unit),
      key_output(owner_key, tusd(200 * tusd_unit)),
      ..tx.outputs
    ],
  }
}

// Stopped because a script losing the asset does not offset the pocket
// gaining it: the load is counted, and crossing the lot must be paid.
test withdraw_rejects_hiding_a_load_behind_another_script() fail {
  withdraw(top_up_behind_parking(0, state(paid, finish, 5_900 * tusd_unit, 0)))
}

test withdraw_counts_a_load_next_to_another_script_losing_the_asset() {
  withdraw(
    top_up_behind_parking(lot_price, state(paid, finish, 6_100 * tusd_unit, 1)),
  )
}

/// A crossed lot paid to the protocol, with a datum other than this safe's.
fn paid_with_tag(tag: Data) -> Transaction {
  let tx = top_up(
    200 * tusd_unit,
    lot_price,
    state(paid, finish, 5_900 * tusd_unit, 0),
    state(paid, finish, 6_100 * tusd_unit, 1),
    noon,
  )
  expect [safe_out, pocket, _] = tx.outputs
  Transaction {
    ..tx,
    outputs: [
      safe_out,
      pocket,
      Output { ..to_protocol(lot_price), datum: InlineDatum(tag) },
    ],
  }
}

// Stopped because the payment names another safe: one payment cannot settle
// two safes spent together.
test withdraw_rejects_a_payment_naming_another_safe() fail {
  let other: Data = parking
  withdraw(paid_with_tag(other))
}

// Stopped because a payment that names no safe counts for none.
test withdraw_rejects_a_payment_naming_no_safe() fail {
  let tx = paid_with_tag(0)
  expect [safe_out, pocket, protocol_out] = tx.outputs
  withdraw(
    Transaction {
      ..tx,
      outputs: [safe_out, pocket, Output { ..protocol_out, datum: NoDatum }],
    },
  )
}

test withdraw_accepts_the_payment_naming_this_safe() {
  let tag: Data = safe_hash
  withdraw(paid_with_tag(tag))
}

// A pocket with a second output at its address (without its NFT), while the
// safe also pays a key: the load into that script is counted once.
test withdraw_counts_a_script_once_whatever_its_outputs() {
  let tx = top_up(
    100 * tusd_unit,
    0,
    state(paid, finish, 0, 0),
    state(paid, finish, 100 * tusd_unit, 0),
    noon,
  )
  withdraw(
    Transaction {
      ..tx,
      outputs: [
        safe_output(
          balance - 600 * tusd_unit,
          state(paid, finish, 100 * tusd_unit, 0),
        ),
        pocket_out(100 * tusd_unit),
        Output {
          address: from_script(pocket_hash),
          value: assets.from_lovelace(2_000_000),
          datum: NoDatum,
          reference_script: None,
        },
        key_output(supplier_key, tusd(500 * tusd_unit)),
      ],
    },
  )
}
