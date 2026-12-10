//// Tests for the `daily_cap_token` rule (spec/kaja.md: rule R1, invariants
//// K2, K5, K6, K7 and K10). Every property has a transaction that passes and
//// one that is rejected; each `fail` test says what stops the attack.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/fuzz
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{Input, Transaction, placeholder}
use kaja/daily_cap_token.{CapState, period_end_at}
use kaja/fixtures.{
  decoy_pocket_output, key_output, manager_key, output_reference, owner_key,
  owner_script, pocket_hash, pocket_input, pocket_output, pocket_token_name,
  supplier_key, tusd, tusd_name, tusd_policy, wallet_output,
}

// ---------------------------------------------------------------- fixtures

/// Script hash of the `daily_cap_token` instance delegated by the pocket.
const cap_hash: ScriptHash =
  #"d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"

/// Another pocket of the same shop, and a token the rule does not cap.
const other_pocket_hash: ScriptHash =
  #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const other_token_policy =
  #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

const minute = 60_000

const hour = 3_600_000

const day = 86_400_000

/// The shop's day is cut at midnight UTC-3, that is 03:00 UTC.
const offset = 3 * hour

/// The cap: 50 tUSD a day (the token has 6 decimals).
const cap = 50_000_000

/// A day of the shop: `[today, tomorrow)`, with `noon` inside it.
const today = 20_834 * day + offset

const tomorrow = today + day

const noon = today + 12 * hour

/// What the pocket holds before a spend: 1,000 tUSD and 100 ADA.
const balance = 1_000_000_000

const pocket_lovelace = 100_000_000

const nothing_counted = CapState { period_end: 0, spent: 0 }

fn counted_today(spent: Int) -> CapState {
  CapState { period_end: tomorrow, spent }
}

fn pocket_value(tusd_quantity: Int) -> Assets {
  assets.merge(assets.from_lovelace(pocket_lovelace), tusd(tusd_quantity))
}

fn spenders(state: CapState) -> Pairs<ScriptHash, Data> {
  let data: Data = state
  [Pair(cap_hash, data)]
}

/// The validity range `[from, until)`: the lower bound included, the upper
/// bound excluded.
fn window(from: Int, until: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(from), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: Finite(until),
      is_inclusive: False,
    },
  }
}

fn publish_with(
  cap_parameter: Int,
  period_length: Int,
  period_offset: Int,
  certificate: Certificate,
  tx: Transaction,
) -> Bool {
  daily_cap_token.daily_cap_token.publish(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    cap_parameter,
    period_length,
    period_offset,
    VerificationKey(owner_key),
    Void,
    certificate,
    tx,
  )
}

fn publish(certificate: Certificate, tx: Transaction) -> Bool {
  publish_with(cap, day, offset, certificate, tx)
}

fn withdraw_as(owner: Credential, tx: Transaction) -> Bool {
  daily_cap_token.daily_cap_token.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    cap,
    day,
    offset,
    owner,
    Void,
    Script(cap_hash),
    tx,
  )
}

fn withdraw(tx: Transaction) -> Bool {
  withdraw_as(VerificationKey(owner_key), tx)
}

/// A manager pays `amount` tUSD from the pocket to a supplier in a transaction
/// valid for `validity`, the rule's state going from `before` to `after`.
fn payment(
  amount: Int,
  before: CapState,
  after: CapState,
  validity: Interval,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(before))],
    outputs: [
      pocket_output(pocket_value(balance - amount), spenders(after)),
      key_output(supplier_key, tusd(amount)),
    ],
    withdrawals: [Pair(Script(cap_hash), 0)],
    validity_range: validity,
    extra_signatories: [manager_key],
  }
}

/// The same payment, made around noon today.
fn payment_at_noon(
  amount: Int,
  before: CapState,
  after: CapState,
) -> Transaction {
  payment(amount, before, after, window(noon, noon + 5 * minute))
}

fn register() -> Certificate {
  RegisterCredential { credential: Script(cap_hash), deposit: Never }
}

fn unregister() -> Certificate {
  UnregisterCredential { credential: Script(cap_hash), refund: Never }
}

fn registration(state: CapState) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value(balance), spenders(state))],
  }
}

// ---------------------------------------------------------------- publish

test publish_accepts_registration_with_nothing_counted() {
  publish(register(), registration(nothing_counted))
}

// K6. Stopped because the rule validates its initial state: a pocket cannot
// start with part of its budget already marked as spent...
test publish_rejects_registration_with_a_count() fail {
  publish(register(), registration(CapState { period_end: 0, spent: 5 }))
}

// ...nor with a negative count, which would be extra budget on top of the cap.
test publish_rejects_registration_with_a_negative_count() fail {
  publish(register(), registration(CapState { period_end: 0, spent: -5 }))
}

// K6. Stopped because the initial state names no period.
test publish_rejects_registration_with_a_period() fail {
  publish(register(), registration(CapState { period_end: tomorrow, spent: 0 }))
}

// Stopped because the initial data must decode as a `CapState`.
test publish_rejects_registration_with_malformed_state() fail {
  let data: Data = 0
  let tx = Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value(balance), [Pair(cap_hash, data)])],
  }
  publish(register(), tx)
}

test publish_accepts_a_cap_of_zero() {
  publish_with(0, day, offset, register(), registration(nothing_counted))
}

// Stopped because registration validates the parameters.
test publish_rejects_a_negative_cap() fail {
  publish_with(-1, day, offset, register(), registration(nothing_counted))
}

// Stopped because registration validates the parameters: no offset fits inside
// a period of zero length.
test publish_rejects_a_period_without_length() fail {
  publish_with(cap, 0, 0, register(), registration(nothing_counted))
}

// Stopped because registration validates the parameters: the offset shifts the
// cut inside one period, so it is at least zero...
test publish_rejects_a_negative_period_offset() fail {
  publish_with(cap, day, -1, register(), registration(nothing_counted))
}

// ...and shorter than the period.
test publish_rejects_a_period_offset_as_long_as_the_period() fail {
  publish_with(cap, day, day, register(), registration(nothing_counted))
}

test publish_accepts_unregistration_when_the_owner_removes_the_rule() {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(counted_today(5)))],
    outputs: [pocket_output(pocket_value(balance), [])],
  }
  publish(unregister(), tx)
}

// K7, certificate-deregistration. Stopped because the rule is still listed in
// the pocket's continuation: unregistering it would make every later spend
// fail at the ledger and freeze the pocket.
test publish_rejects_unregistration_while_still_listed() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(counted_today(5)))],
    outputs: [pocket_output(pocket_value(balance), spenders(counted_today(5)))],
  }
  publish(unregister(), tx)
}

// K7, certificate-deregistration. Stopped because no pocket input is spent:
// the credential cannot be unregistered out of band.
test publish_rejects_out_of_band_unregistration() fail {
  publish(unregister(), placeholder)
}

// ------------------------------------------------ withdraw: counting spends

test withdraw_accepts_a_first_spend_within_the_cap() {
  withdraw(
    payment_at_noon(30_000_000, nothing_counted, counted_today(30_000_000)),
  )
}

test withdraw_accepts_spends_that_add_up_to_exactly_the_cap() {
  withdraw(
    payment_at_noon(20_000_000, counted_today(30_000_000), counted_today(cap)),
  )
}

// K2. Stopped because one spend takes out the cap plus one unit.
test withdraw_rejects_a_spend_one_unit_above_the_cap() fail {
  withdraw(payment_at_noon(cap + 1, nothing_counted, counted_today(cap + 1)))
}

// K2. Stopped because the rule keeps state: the count of earlier spends in the
// period is added to this one, and together they exceed the cap. A cap that is
// checked per transaction would let the pocket be drained in slices.
test withdraw_rejects_spends_that_together_exceed_the_cap_by_one_unit() fail {
  withdraw(
    payment_at_noon(
      20_000_001,
      counted_today(30_000_000),
      counted_today(50_000_001),
    ),
  )
}

test withdraw_starts_a_new_count_the_next_day() {
  let tx = payment(
    40_000_000,
    counted_today(cap),
    CapState { period_end: tomorrow + day, spent: 40_000_000 },
    window(tomorrow + hour, tomorrow + hour + 5 * minute),
  )
  withdraw(tx)
}

// The day changes at one instant: a spend whose range starts exactly at
// midnight is the first of the new day, even with yesterday's cap used up.
test withdraw_starts_a_new_count_at_the_first_instant_of_the_next_day() {
  let tx = payment(
    cap,
    counted_today(cap),
    CapState { period_end: tomorrow + day, spent: cap },
    window(tomorrow, tomorrow + 5 * minute),
  )
  withdraw(tx)
}

test withdraw_accepts_a_spend_of_nothing() {
  withdraw(payment_at_noon(0, counted_today(cap), counted_today(cap)))
}

// K2. Stopped because the count is of what leaves the pocket, not of each
// output: two payments in one transaction that are each within the cap exceed
// it together, by one unit.
test withdraw_rejects_two_payments_in_one_transaction_that_together_exceed_the_cap() fail {
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    outputs: [
      pocket_output(
        pocket_value(balance - cap - 1),
        spenders(counted_today(cap + 1)),
      ),
      key_output(supplier_key, tusd(30_000_000)),
      key_output(manager_key, tusd(20_000_001)),
    ],
  }
  withdraw(tx)
}

// ----------------------------- withdraw: what counts as leaving the pocket

// K2: the cap counts the token, not only ADA. Stopped because 60 tUSD leave the
// pocket. Not one lovelace does, and the manager writes down a count of zero: a
// limit that counts lovelace only would approve this transaction.
test cap_counts_the_token_not_only_ada() fail {
  withdraw(payment_at_noon(60_000_000, nothing_counted, counted_today(0)))
}

// Stopped because the rule does not look at what the transaction mints, nor at
// who mints it: 60 tUSD minted elsewhere in the same transaction do not offset
// the 60 that leave the pocket.
test cap_is_not_offset_by_tokens_minted_in_the_same_transaction() fail {
  let tx = Transaction {
    ..payment_at_noon(60_000_000, nothing_counted, counted_today(0)),
    mint: tusd(60_000_000),
  }
  withdraw(tx)
}

// other-token-name. Stopped because the asset is identified by policy and
// name: 60 tUSD leave while 60 units of a token with the same name under
// another policy come in, and the look-alike does not offset them.
test cap_is_not_offset_by_a_look_alike_token_coming_in() fail {
  let look_alike = assets.from_asset(other_token_policy, tusd_name, 60_000_000)
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    outputs: [
      pocket_output(
        assets.merge(pocket_value(balance - 60_000_000), look_alike),
        spenders(counted_today(0)),
      ),
      key_output(supplier_key, tusd(60_000_000)),
    ],
  }
  withdraw(tx)
}

// The reverse: a look-alike leaving the pocket is not the capped asset and
// does not use up the budget.
test cap_does_not_count_a_look_alike_token_going_out() {
  let look_alike = assets.from_asset(other_token_policy, tusd_name, 60_000_000)
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    inputs: [
      pocket_input(
        assets.merge(pocket_value(balance), look_alike),
        spenders(nothing_counted),
      ),
    ],
    outputs: [
      pocket_output(pocket_value(balance), spenders(counted_today(0))),
      key_output(supplier_key, look_alike),
    ],
  }
  withdraw(tx)
}

// The rule caps one asset. ADA and other tokens leaving the pocket are not its
// business: here 50 ADA and another token leave, and the tUSD count stays at
// the 10 tUSD that left.
test cap_does_not_count_ada_or_other_tokens() {
  let other_token = assets.from_asset(other_token_policy, "other", 7)
  let tx = Transaction {
    ..payment_at_noon(10_000_000, nothing_counted, counted_today(10_000_000)),
    inputs: [
      pocket_input(
        assets.merge(pocket_value(balance), other_token),
        spenders(nothing_counted),
      ),
    ],
    outputs: [
      pocket_output(
        assets.merge(
          assets.from_lovelace(50_000_000),
          tusd(balance - 10_000_000),
        ),
        spenders(counted_today(10_000_000)),
      ),
      key_output(
        supplier_key,
        assets.merge(
          assets.merge(assets.from_lovelace(50_000_000), tusd(10_000_000)),
          other_token,
        ),
      ),
    ],
  }
  withdraw(tx)
}

/// The pocket burns `amount` tUSD: the tokens leave the pocket and reach no
/// output.
fn burn(amount: Int, after: CapState) -> Transaction {
  Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    outputs: [pocket_output(pocket_value(balance - amount), spenders(after))],
    mint: tusd(-amount),
  }
}

test withdraw_counts_a_burn_within_the_cap() {
  withdraw(burn(10_000_000, counted_today(10_000_000)))
}

// K2, token-security. Stopped because burning the token takes it out of the
// pocket like any payment, so it has to be counted: the count does not depend
// on where the tokens go...
test withdraw_rejects_a_burn_that_is_not_counted() fail {
  withdraw(burn(10_000_000, counted_today(0)))
}

// ...and a counted burn above the cap is above the cap.
test withdraw_rejects_a_burn_above_the_cap() fail {
  withdraw(burn(60_000_000, counted_today(60_000_000)))
}

// K2, K10. Stopped because tokens parked in an output at the pocket's address
// that lacks the pocket NFT have left the pocket: only the NFT-bearing
// continuation is the pocket.
test withdraw_counts_tokens_parked_without_the_nft_as_leaving() fail {
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    outputs: [
      pocket_output(
        pocket_value(balance - 60_000_000),
        spenders(counted_today(60_000_000)),
      ),
      decoy_pocket_output(tusd(60_000_000), spenders(nothing_counted)),
    ],
  }
  withdraw(tx)
}

// K2, double-satisfaction. Stopped because tokens moved to another pocket of
// the same shop have left this one: each instance counts its own pocket only.
test withdraw_counts_a_transfer_to_another_pocket_as_leaving() fail {
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    inputs: [
      pocket_input(pocket_value(balance), spenders(nothing_counted)),
      Input {
        output_reference: output_reference(1),
        output: wallet_output(other_pocket_hash, "pocket", tusd(0), []),
      },
    ],
    outputs: [
      pocket_output(
        pocket_value(balance - 60_000_000),
        spenders(counted_today(60_000_000)),
      ),
      wallet_output(other_pocket_hash, "pocket", tusd(60_000_000), []),
    ],
  }
  withdraw(tx)
}

// The other pocket's own spend, in the same transaction, is not charged to
// this pocket: 40 tUSD leave the other pocket and 30 leave this one.
test withdraw_does_not_count_another_pockets_spend() {
  let tx = Transaction {
    ..payment_at_noon(30_000_000, nothing_counted, counted_today(30_000_000)),
    inputs: [
      pocket_input(pocket_value(balance), spenders(nothing_counted)),
      Input {
        output_reference: output_reference(1),
        output: wallet_output(
          other_pocket_hash,
          "pocket",
          tusd(100_000_000),
          [],
        ),
      },
    ],
    outputs: [
      pocket_output(
        pocket_value(balance - 30_000_000),
        spenders(counted_today(30_000_000)),
      ),
      wallet_output(other_pocket_hash, "pocket", tusd(60_000_000), []),
      key_output(supplier_key, tusd(70_000_000)),
    ],
  }
  withdraw(tx)
}

// K6. Stopped because a transaction that adds the asset to the pocket would
// lower the count. Adding funds is a `Deposit`, where spender rules do not run.
test withdraw_rejects_a_transaction_that_adds_the_asset() fail {
  let tx = Transaction {
    ..payment_at_noon(0, counted_today(30_000_000), counted_today(30_000_000)),
    outputs: [
      pocket_output(
        pocket_value(balance + 10_000_000),
        spenders(counted_today(20_000_000)),
      ),
    ],
  }
  withdraw(tx)
}

// ------------------------------------------ withdraw: the rule's own state

// K6. Stopped because the output state must be exactly the new count: the
// manager cannot write down less than was spent.
test withdraw_rejects_an_understated_count() fail {
  withdraw(
    payment_at_noon(30_000_000, nothing_counted, counted_today(10_000_000)),
  )
}

// K2, K6. Stopped because the new count adds this spend to the earlier ones of
// the day: a count of this spend alone would hide that together they exceed
// the cap.
test withdraw_rejects_a_count_that_forgets_earlier_spends() fail {
  withdraw(
    payment_at_noon(
      30_000_000,
      counted_today(30_000_000),
      counted_today(30_000_000),
    ),
  )
}

// K6. Stopped because the output state must be exactly the new count: leaving
// the old state in place would make the spend free.
test withdraw_rejects_keeping_the_old_state() fail {
  withdraw(
    payment_at_noon(
      30_000_000,
      counted_today(10_000_000),
      counted_today(10_000_000),
    ),
  )
}

// K6. Stopped because the output state must name the period the transaction
// runs in: filing today's spend under a later period would leave today's
// budget untouched.
test withdraw_rejects_a_count_filed_under_another_period() fail {
  withdraw(
    payment_at_noon(
      30_000_000,
      nothing_counted,
      CapState { period_end: tomorrow + day, spent: 30_000_000 },
    ),
  )
}

// K6. Stopped because the stored period never moves back.
test withdraw_rejects_a_spend_charged_to_an_earlier_period() fail {
  withdraw(
    payment_at_noon(
      30_000_000,
      CapState { period_end: tomorrow + day, spent: 0 },
      counted_today(30_000_000),
    ),
  )
}

// Stopped because the output state must decode as a `CapState`.
test withdraw_rejects_a_malformed_output_state() fail {
  let data: Data = 0
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    outputs: [pocket_output(pocket_value(balance), [Pair(cap_hash, data)])],
  }
  withdraw(tx)
}

// K10. Stopped because the rule reads its state from the NFT-bearing
// continuation, which understates the count; the decoy carrying the right
// count is not the pocket.
test withdraw_ignores_a_decoy_pocket_output() fail {
  let tx = Transaction {
    ..payment_at_noon(30_000_000, nothing_counted, nothing_counted),
    outputs: [
      decoy_pocket_output(assets.zero, spenders(counted_today(30_000_000))),
      pocket_output(
        pocket_value(balance - 30_000_000),
        spenders(nothing_counted),
      ),
      key_output(supplier_key, tusd(30_000_000)),
    ],
  }
  withdraw(tx)
}

// Stopped because the rule only runs next to a spend of its own pocket.
test withdraw_rejects_a_transaction_that_does_not_spend_the_pocket() fail {
  let tx = Transaction {
    ..payment_at_noon(0, nothing_counted, nothing_counted),
    inputs: [
      Input {
        output_reference: output_reference(1),
        output: decoy_pocket_output(tusd(balance), spenders(nothing_counted)),
      },
    ],
  }
  withdraw(tx)
}

// ------------------------------------------------------ withdraw: the clock

test period_is_cut_at_the_shops_midnight() {
  and {
    // 02:59:59.999 UTC is still yesterday in UTC-3: that day ends at 03:00.
    period_end_at(today - 1, day, offset) == today,
    // 03:00:00.000 UTC is the first instant of today.
    period_end_at(today, day, offset) == tomorrow,
    period_end_at(noon, day, offset) == tomorrow,
    period_end_at(tomorrow - 1, day, offset) == tomorrow,
  }
}

test withdraw_accepts_a_range_that_ends_with_the_day() {
  let tx = payment(
    30_000_000,
    nothing_counted,
    counted_today(30_000_000),
    window(tomorrow - 5 * minute, tomorrow),
  )
  withdraw(tx)
}

// time-handling. Stopped because the validity range crosses midnight: the
// transaction could run on either day, so it cannot be charged to one budget.
test withdraw_rejects_a_range_that_crosses_midnight() fail {
  let tx = payment(
    30_000_000,
    nothing_counted,
    counted_today(30_000_000),
    window(tomorrow - 5 * minute, tomorrow + 1),
  )
  withdraw(tx)
}

// time-handling. Stopped for the same reason when the upper bound is
// inclusive: its last instant is the first instant of the next day.
test withdraw_rejects_an_inclusive_upper_bound_at_midnight() fail {
  let tx = payment(
    30_000_000,
    nothing_counted,
    counted_today(30_000_000),
    interval.between(tomorrow - 5 * minute, tomorrow),
  )
  withdraw(tx)
}

// time-handling. Stopped because the range starts yesterday and ends today.
// Yesterday the pocket spent 10 of its 50 tUSD and has not spent yet today: a
// backdated lower bound would charge this spend to the 40 left over from
// yesterday, on top of today's full budget.
test withdraw_rejects_a_backdated_lower_bound() fail {
  let tx = payment(
    40_000_000,
    CapState { period_end: today, spent: 10_000_000 },
    CapState { period_end: today, spent: cap },
    window(today - hour, today + hour),
  )
  withdraw(tx)
}

// time-handling. Stopped because without an upper bound the transaction could
// run on any later day.
test withdraw_rejects_a_missing_upper_bound() fail {
  let tx = payment(
    30_000_000,
    nothing_counted,
    counted_today(30_000_000),
    interval.after(noon),
  )
  withdraw(tx)
}

// time-handling. Stopped because without a lower bound nothing says the day
// has started.
test withdraw_rejects_a_missing_lower_bound() fail {
  let tx = payment(
    30_000_000,
    nothing_counted,
    counted_today(30_000_000),
    interval.before(noon),
  )
  withdraw(tx)
}

// An exclusive lower bound at the last instant of yesterday means the range
// starts at the first instant of today: the whole range is in today.
test withdraw_reads_an_exclusive_lower_bound_as_the_next_instant() {
  let validity = Interval {
    lower_bound: IntervalBound {
      bound_type: Finite(today - 1),
      is_inclusive: False,
    },
    upper_bound: IntervalBound {
      bound_type: Finite(today + 5 * minute),
      is_inclusive: False,
    },
  }
  withdraw(
    payment(30_000_000, nothing_counted, counted_today(30_000_000), validity),
  )
}

// ------------------------------------------- withdraw: the owner's approval

test withdraw_accepts_an_owner_spend_above_the_cap() {
  let tx = Transaction {
    ..payment_at_noon(500_000_000, counted_today(cap), counted_today(cap)),
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

test withdraw_needs_no_validity_bounds_when_the_owner_approves() {
  let tx = Transaction {
    ..payment(
      500_000_000,
      counted_today(cap),
      counted_today(cap),
      interval.everything,
    ),
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

test withdraw_accepts_a_script_owner_that_was_invoked() {
  let tx = Transaction {
    ..payment_at_noon(500_000_000, counted_today(cap), counted_today(cap)),
    withdrawals: [Pair(Script(cap_hash), 0), Pair(Script(owner_script), 0)],
  }
  withdraw_as(Script(owner_script), tx)
}

// K2. Stopped because a script owner approves by being invoked as a
// withdrawal, and it was not: the spend is counted and exceeds the cap.
test withdraw_rejects_a_script_owner_that_was_not_invoked() fail {
  withdraw_as(
    Script(owner_script),
    payment_at_noon(500_000_000, counted_today(cap), counted_today(cap)),
  )
}

// K5, evaluation-order. Stopped because approval lifts the cap, not the
// bookkeeping: an approved transaction cannot reset the count...
test withdraw_rejects_an_approved_spend_that_resets_the_count() fail {
  let tx = Transaction {
    ..payment_at_noon(0, counted_today(cap), counted_today(0)),
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

// ...nor write a count of its own, even the one an unapproved spend would
// have produced.
test withdraw_rejects_an_approved_spend_that_advances_the_count() fail {
  let tx = Transaction {
    ..payment_at_noon(
      10_000_000,
      counted_today(10_000_000),
      counted_today(20_000_000),
    ),
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

// K5. Stopped because the output state is decoded before the approval is
// considered: the owner cannot leave the entry malformed either.
test withdraw_rejects_an_approved_spend_with_a_malformed_state() fail {
  let data: Data = 0
  let tx = Transaction {
    ..payment_at_noon(0, counted_today(cap), counted_today(cap)),
    outputs: [pocket_output(pocket_value(balance), [Pair(cap_hash, data)])],
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

// -------------------------------------------------------------- properties

/// A period and an instant: any positive length, any offset inside it, any
/// time from the epoch to the year 2096.
fn period_and_time() -> Fuzzer<(Int, Int, Int)> {
  let length <- fuzz.and_then(fuzz.int_between(1, 40 * day))
  let period_offset <- fuzz.and_then(fuzz.int_between(0, length - 1))
  let time <- fuzz.map(fuzz.int_between(0, 4_000_000_000_000))
  (length, period_offset, time)
}

// The period arithmetic: the end is strictly after the instant, at most one
// period away, and on the grid of boundaries.
test prop_period_end_bounds_the_period_containing_the_instant(
  scenario via period_and_time(),
) {
  let (length, period_offset, time) = scenario
  let end = period_end_at(time, length, period_offset)
  and {
    time < end,
    end - length <= time,
    ( end - period_offset ) % length == 0,
  }
}

/// Up to twelve payments, each between nothing and 30 tUSD: a day of them
/// usually runs into the 50 tUSD cap.
fn payments() -> Fuzzer<List<Int>> {
  fuzz.list_between(fuzz.int_between(0, 30_000_000), 1, 12)
}

/// The states a cheating manager might write to the output after a payment of
/// `amount` charged to the period ending at `period_end`: the honest count
/// first, then counts that forget something.
fn candidate_states(
  state: CapState,
  amount: Int,
  period_end: Int,
) -> List<CapState> {
  let counted = if state.period_end == period_end {
    state.spent
  } else {
    0
  }
  [
    CapState { period_end, spent: counted + amount },
    CapState { period_end, spent: amount },
    CapState { period_end, spent: 0 },
    state,
    nothing_counted,
  ]
}

/// The manager attempts a payment at `time`, trying each candidate state in
/// turn: the first state the rule approves, if any.
fn attempt(amount: Int, state: CapState, time: Int) -> Option<CapState> {
  list.find(
    candidate_states(state, amount, period_end_at(time, day, offset)),
    fn(after) {
      withdraw(payment(amount, state, after, window(time, time + 5 * minute)))
    },
  )
}

// K2: whatever sequence of payments a manager attempts in one day, and
// whatever state the manager tries to write, the payments the rule approves
// never add up to more than the cap, the stored count is exactly their sum,
// and a payment is refused only when it would exceed the cap.
test prop_spends_approved_in_one_day_never_exceed_the_cap(
  amounts via payments(),
) {
  let (approved, rejected, state, fair) = list.foldl(
    amounts,
    (0, 0, nothing_counted, True),
    fn(amount, progress) {
      let (approved, rejected, state, fair) = progress
      when attempt(amount, state, noon) is {
        Some(after) -> (approved + amount, rejected, after, fair)
        None -> (approved, rejected + 1, state, fair && approved + amount > cap)
      }
    },
  )
  fuzz.label(
    if rejected == 0 {
      @"every payment approved"
    } else {
      @"some payments rejected"
    },
  )
  and {
    approved <= cap,
    state.spent == approved,
    fair,
  }
}

/// Payments spread over several days: each one comes with the number of days
/// that pass before it, mostly none.
fn payments_over_days() -> Fuzzer<List<(Int, Int)>> {
  fuzz.list_between(
    fuzz.both(fuzz.one_of([0, 0, 0, 0, 1, 2]), fuzz.int_between(0, 30_000_000)),
    1,
    12,
  )
}

// K2, K6: each day has its own budget. Over any sequence of payments spread
// over several days, the payments approved within each single day never exceed
// the cap, and a payment is refused only when it would exceed that day's cap.
test prop_each_day_has_its_own_budget(schedule via payments_over_days()) {
  let (_, _, _, several_days, sound) = list.foldl(
    schedule,
    (nothing_counted, noon, 0, False, True),
    fn(step, progress) {
      let (days_passed, amount) = step
      let (state, last_time, approved_that_day, several_days, sound) = progress
      let time = last_time + days_passed * day
      let approved_today = if days_passed == 0 {
        approved_that_day
      } else {
        0
      }
      when attempt(amount, state, time) is {
        Some(after) ->
          (
            after,
            time,
            approved_today + amount,
            several_days || days_passed > 0,
            sound && approved_today + amount <= cap,
          )
        None ->
          (
            state,
            time,
            approved_today,
            several_days || days_passed > 0,
            sound && approved_today + amount > cap,
          )
      }
    },
  )
  fuzz.label(
    if several_days {
      @"spans several days"
    } else {
      @"stays within one day"
    },
  )
  sound
}

/// The count before a payment, the payment, and how far the state written to
/// the output is off from the right one, in periods and in amount.
fn written_state() -> Fuzzer<(Int, Int, Int, Int)> {
  fuzz.tuple4(
    fuzz.int_between(0, cap),
    fuzz.int_between(0, 40_000_000),
    fuzz.one_of([0, 0, 0, 0, 0, 0, -1, 1]),
    fuzz.one_of([0, 0, 0, 0, 0, 0, -1, 1, -10_000_000, 10_000_000]),
  )
}

// K6: of all the states a manager could write to the output, the rule accepts
// one: the right period and the right count, and only if it is within the cap.
test prop_only_the_exact_new_count_is_accepted(scenario via written_state()) {
  let (counted, amount, period_error, count_error) = scenario
  let exact = period_error == 0 && count_error == 0
  let within_cap = counted + amount <= cap
  fuzz.label(
    if !exact {
      @"wrong state written"
    } else if within_cap {
      @"exact state, within the cap"
    } else {
      @"exact state, above the cap"
    },
  )
  let after = CapState {
    period_end: tomorrow + period_error * day,
    spent: counted + amount + count_error,
  }
  withdraw(payment_at_noon(amount, counted_today(counted), after)) == (
    exact && within_cap
  )
}

/// The state before and after a spend the owner approves, and the amount
/// spent. Half of the time the two states are the same.
fn approved_spend() -> Fuzzer<(CapState, CapState, Int)> {
  let state = fuzz.map2(
    fuzz.one_of([0, tomorrow, tomorrow + day]),
    fuzz.int_between(0, 2 * cap),
    fn(period_end, spent) { CapState { period_end, spent } },
  )
  let before <- fuzz.and_then(state)
  let after <- fuzz.and_then(fuzz.either(fuzz.constant(before), state))
  let amount <- fuzz.map(fuzz.int_between(0, balance))
  (before, after, amount)
}

// K5: with the owner's approval any amount may leave, and the state must come
// out exactly as it went in.
test prop_an_approved_spend_never_changes_the_state(
  scenario via approved_spend(),
) {
  let (before, after, amount) = scenario
  fuzz.label(
    if after == before {
      @"state unchanged"
    } else {
      @"state changed"
    },
  )
  let tx = Transaction {
    ..payment_at_noon(amount, before, after),
    extra_signatories: [owner_key],
  }
  withdraw(tx) == ( after == before )
}
