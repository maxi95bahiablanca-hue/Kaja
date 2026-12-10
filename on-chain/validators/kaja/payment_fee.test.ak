//// Tests for the `payment_fee` rule (spec/kaja.md: rule R5, invariants K7,
//// K10 and K12). Every property has a transaction that passes and one that
//// is rejected; each `fail` test says what stops the attack.
////
//// The rate here is Kaja's, 1 % (10,000 parts per million). The maximum and
//// the threshold are example values: they are not decided yet.

use aiken/crypto.{ScriptHash}
use aiken/fuzz
use cardano/address.{
  Address, Script, from_script, from_verification_key, with_delegation_key,
}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{InlineDatum, Input, Output, Transaction, placeholder}
use contracts_library/settings/types.{SettingsDatum}
use kaja/fixtures.{
  key_output, manager_key, output_reference, owner_key, pocket_hash,
  pocket_input, pocket_output, pocket_token_name, supplier_key, tusd, tusd_name,
  tusd_policy,
}
use kaja/payment_fee.{FeeState, per_million}

// ---------------------------------------------------------------- fixtures

/// Script hash of the `payment_fee` instance delegated by the pocket.
const fee_hash: ScriptHash =
  #"d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5"

/// The NFT of the Settings instance holding the rate.
const rate_policy: PolicyId =
  #"c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5"

const rate_token_name: AssetName = "settings"

const protocol_key = #"a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5"

/// Kaja's rate, then example values, in parts per million and in the
/// token's smallest unit.
const rate = 10_000

const max_rate = 20_000

const threshold = 5_000_000

/// What the pocket holds before a spend: 1,000 tUSD and 100 ADA.
const balance = 1_000_000_000

const pocket_lovelace = 100_000_000

fn protocol() -> Address {
  from_verification_key(protocol_key)
}

fn owing(owed: Int) -> FeeState {
  FeeState { owed }
}

fn spenders(state: FeeState) -> Pairs<ScriptHash, Data> {
  let data: Data = state
  [Pair(fee_hash, data)]
}

fn pocket_value(tusd_quantity: Int) -> Assets {
  assets.merge(assets.from_lovelace(pocket_lovelace), tusd(tusd_quantity))
}

fn rate_settings(policy: PolicyId, value: Data) -> Input {
  Input {
    output_reference: output_reference(9),
    output: Output {
      address: from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, rate_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current: value, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn rate_is(value: Int) -> Input {
  rate_settings(rate_policy, value)
}

/// `amount` tUSD leaves the pocket for the supplier and `settled` for the
/// protocol, the debt going from `before` to `after`, signed by `signer`.
fn spend(
  amount: Int,
  settled: Int,
  before: FeeState,
  after: FeeState,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(before))],
    reference_inputs: [rate_is(rate)],
    outputs: [
      pocket_output(pocket_value(balance - amount - settled), spenders(after)),
      key_output(supplier_key, tusd(amount)),
      Output { ..key_output(protocol_key, tusd(settled)), address: protocol() },
    ],
    withdrawals: [Pair(Script(fee_hash), 0)],
    extra_signatories: [manager_key],
  }
}

/// The debt after paying `amount` from a debt of `owed`, before settling.
fn accrued(owed: Int, amount: Int) -> Int {
  owed + amount * rate
}

fn withdraw(tx: Transaction) -> Bool {
  payment_fee.payment_fee.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    rate_policy,
    rate_token_name,
    max_rate,
    threshold,
    protocol(),
    Void,
    Script(fee_hash),
    tx,
  )
}

fn publish_with(
  max_rate_parameter: Int,
  threshold_parameter: Int,
  certificate: Certificate,
  tx: Transaction,
) -> Bool {
  payment_fee.payment_fee.publish(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    rate_policy,
    rate_token_name,
    max_rate_parameter,
    threshold_parameter,
    protocol(),
    Void,
    certificate,
    tx,
  )
}

fn publish(certificate: Certificate, tx: Transaction) -> Bool {
  publish_with(max_rate, threshold, certificate, tx)
}

fn register() -> Certificate {
  RegisterCredential { credential: Script(fee_hash), deposit: Never }
}

fn unregister() -> Certificate {
  UnregisterCredential { credential: Script(fee_hash), refund: Never }
}

fn registration(state: FeeState) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value(balance), spenders(state))],
  }
}

// ---------------------------------------------------------------- publish

test publish_accepts_registration_with_nothing_owed() {
  publish(register(), registration(owing(0)))
}

// Stopped because a pocket cannot start owing...
test publish_rejects_registration_with_a_debt() fail {
  publish(register(), registration(owing(1)))
}

// ...nor with a credit, which would pay for later fees.
test publish_rejects_registration_with_a_credit() fail {
  publish(register(), registration(owing(-1)))
}

test publish_accepts_a_maximum_of_all_of_it() {
  publish_with(per_million, threshold, register(), registration(owing(0)))
}

// Stopped because the maximum rate is at most the whole payment...
test publish_rejects_a_maximum_above_all_of_it() fail {
  publish_with(per_million + 1, threshold, register(), registration(owing(0)))
}

// ...and not negative.
test publish_rejects_a_negative_maximum() fail {
  publish_with(-1, threshold, register(), registration(owing(0)))
}

// Stopped because a threshold of zero would ask every spend to settle a
// debt that cannot be paid in whole units.
test publish_rejects_a_threshold_of_zero() fail {
  publish_with(max_rate, 0, register(), registration(owing(0)))
}

test publish_accepts_unregistration_when_the_owner_removes_the_rule() {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(owing(5)))],
    outputs: [pocket_output(pocket_value(balance), [])],
  }
  publish(unregister(), tx)
}

// K7. Stopped because the rule is still listed in the pocket's continuation.
test publish_rejects_unregistration_while_still_listed() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(owing(5)))],
    outputs: [pocket_output(pocket_value(balance), spenders(owing(5)))],
  }
  publish(unregister(), tx)
}

// ------------------------------------------------ withdraw: accruing

test withdraw_accrues_the_rate_on_a_payment() {
  withdraw(spend(30_000_000, 0, owing(0), owing(accrued(0, 30_000_000))))
}

// Nothing is rounded: one unit at 1 % is a hundredth of a unit owed.
test withdraw_accrues_a_payment_of_one_unit_exactly() {
  withdraw(spend(1, 0, owing(0), owing(rate)))
}

test withdraw_adds_to_what_is_already_owed() {
  withdraw(
    spend(
      30_000_000,
      0,
      owing(1_000_000_000),
      owing(accrued(1_000_000_000, 30_000_000)),
    ),
  )
}

test withdraw_accepts_a_spend_of_nothing() {
  withdraw(spend(0, 0, owing(1_000_000_000), owing(1_000_000_000)))
}

// K12. Stopped because the new debt must be exactly the old one plus the
// fee: one millionth of a unit less is refused...
test withdraw_rejects_an_understated_debt() fail {
  withdraw(spend(30_000_000, 0, owing(0), owing(accrued(0, 30_000_000) - 1)))
}

// ...and so is leaving the debt as it was.
test withdraw_rejects_keeping_the_old_debt() fail {
  withdraw(spend(30_000_000, 0, owing(0), owing(0)))
}

// K12. Stopped because the owner's approval does not lift the fee.
test withdraw_charges_the_owner_too() fail {
  let tx = spend(30_000_000, 0, owing(0), owing(0))
  withdraw(Transaction { ..tx, extra_signatories: [owner_key] })
}

test withdraw_charges_the_owner_like_anyone() {
  let tx = spend(30_000_000, 0, owing(0), owing(accrued(0, 30_000_000)))
  withdraw(Transaction { ..tx, extra_signatories: [owner_key] })
}

// ------------------------------------------------ withdraw: settling

/// Owing 4.9 tUSD, a 30 tUSD payment brings the debt to 5.2 tUSD.
const nearly = 4_900_000 * per_million

test withdraw_accepts_a_debt_just_below_the_threshold() {
  let owed = threshold * per_million - 1 - 30_000_000 * rate
  withdraw(
    spend(30_000_000, 0, owing(owed), owing(threshold * per_million - 1)),
  )
}

// K12. Stopped because the debt reaches the threshold and the spend does not
// settle it.
test withdraw_rejects_reaching_the_threshold_without_settling() fail {
  let owed = threshold * per_million - 30_000_000 * rate
  withdraw(spend(30_000_000, 0, owing(owed), owing(threshold * per_million)))
}

// The spend that crosses the threshold settles in whole units, and keeps the
// remainder owed.
test withdraw_accepts_a_spend_that_settles() {
  let owed = accrued(nearly, 30_000_000) - 5_000_000 * per_million
  withdraw(spend(30_000_000, 5_000_000, owing(nearly), owing(owed)))
}

// Settling all of it at once is fine too.
test withdraw_accepts_settling_everything() {
  let owed = accrued(nearly, 30_000_000) - 5_200_000 * per_million
  withdraw(spend(30_000_000, 5_200_000, owing(nearly), owing(owed)))
}

// K12. Stopped because settling less than enough leaves the debt at or over
// the threshold.
test withdraw_rejects_settling_too_little() fail {
  let owed = accrued(nearly, 30_000_000) - 100_000 * per_million
  withdraw(spend(30_000_000, 100_000, owing(nearly), owing(owed)))
}

// K12. Stopped because the pocket cannot pay the protocol more than it owes:
// a debt below zero is refused.
test withdraw_rejects_paying_the_protocol_more_than_owed() fail {
  let owed = accrued(nearly, 30_000_000) - 6_000_000 * per_million
  withdraw(spend(30_000_000, 6_000_000, owing(nearly), owing(owed)))
}

// K12. Stopped because a settlement is counted only at the protocol's exact
// address: paid to the same key under another stake key, it is a payment
// like any other, and the debt is still due.
test withdraw_rejects_a_settlement_to_another_stake_address() fail {
  let owed = accrued(nearly, 30_000_000) - 5_000_000 * per_million
  let tx = spend(30_000_000, 5_000_000, owing(nearly), owing(owed))
  withdraw(
    Transaction {
      ..tx,
      outputs: [
        pocket_output(pocket_value(balance - 35_000_000), spenders(owing(owed))),
        key_output(supplier_key, tusd(30_000_000)),
        Output {
          ..key_output(protocol_key, tusd(5_000_000)),
          address: with_delegation_key(protocol(), supplier_key),
        },
      ],
    },
  )
}

// K12. Stopped because what settles must come out of the pocket: settled
// tokens the pocket did not lose would otherwise shrink the charged amount.
// The debt written is the one the formula gives, and it is in range.
test withdraw_rejects_settling_more_than_the_pocket_lost() fail {
  let funded = Input {
    output_reference: output_reference(1),
    output: key_output(manager_key, tusd(10_000_000)),
  }
  let owed = nearly - 1_000_000 * rate - 1_000_000 * per_million
  let tx = spend(0, 1_000_000, owing(nearly), owing(owed))
  withdraw(
    Transaction {
      ..tx,
      inputs: [
        pocket_input(pocket_value(balance), spenders(owing(nearly))),
        funded,
      ],
      outputs: [
        pocket_output(pocket_value(balance), spenders(owing(owed))),
        Output {
          ..key_output(protocol_key, tusd(1_000_000)),
          address: protocol(),
        },
        key_output(manager_key, tusd(9_000_000)),
      ],
    },
  )
}

// ------------------------------------------------ withdraw: the rate

test withdraw_accepts_the_maximum_rate() {
  let tx = spend(30_000_000, 0, owing(0), owing(30_000_000 * max_rate))
  withdraw(Transaction { ..tx, reference_inputs: [rate_is(max_rate)] })
}

test withdraw_accepts_a_rate_of_zero() {
  let tx = spend(30_000_000, 0, owing(7), owing(7))
  withdraw(Transaction { ..tx, reference_inputs: [rate_is(0)] })
}

// K12. Stopped because the rate cannot exceed the maximum fixed in the
// pocket's rule, whatever the Settings say.
test withdraw_rejects_a_rate_one_part_above_the_maximum() fail {
  let tx = spend(30_000_000, 0, owing(0), owing(30_000_000 * ( max_rate + 1 )))
  withdraw(Transaction { ..tx, reference_inputs: [rate_is(max_rate + 1)] })
}

// Stopped because a negative rate would pay the pocket back.
test withdraw_rejects_a_negative_rate() fail {
  let owed = 1_000_000_000_000
  let tx = spend(30_000_000, 0, owing(owed), owing(owed - 30_000_000))
  withdraw(Transaction { ..tx, reference_inputs: [rate_is(-1)] })
}

// K10. Stopped because the rate is read only from the Settings NFT fixed in
// the parameters: one under another policy, claiming a rate of zero, is not it.
test withdraw_rejects_a_rate_under_a_forged_policy() fail {
  let forged = #"c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6c6"
  let tx = spend(30_000_000, 0, owing(0), owing(0))
  withdraw(Transaction { ..tx, reference_inputs: [rate_settings(forged, 0)] })
}

// K10. Stopped because without the rate there is nothing to charge with.
test withdraw_rejects_a_spend_without_the_rate() fail {
  let tx = spend(30_000_000, 0, owing(0), owing(accrued(0, 30_000_000)))
  withdraw(Transaction { ..tx, reference_inputs: [] })
}

// Stopped because the Settings value must be a number.
test withdraw_rejects_a_malformed_rate() fail {
  let tx = spend(30_000_000, 0, owing(0), owing(accrued(0, 30_000_000)))
  withdraw(
    Transaction { ..tx, reference_inputs: [rate_settings(rate_policy, "1%")] },
  )
}

// K10. Stopped because the rule reads the debt from the pocket input.
test withdraw_rejects_a_transaction_that_does_not_spend_the_pocket() fail {
  let tx = spend(30_000_000, 0, owing(0), owing(accrued(0, 30_000_000)))
  withdraw(Transaction { ..tx, inputs: [] })
}

// ---------------------------------------------------------------- properties

fn payment_and_debt() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    fuzz.int_between(0, 100_000_000),
    fuzz.int_between(0, threshold * per_million - 1),
    fuzz.int_between(-3, 3),
  )
}

/// Of all the debts a spend that does not settle could write, only the exact
/// one is accepted, and only while it stays below the threshold.
test prop_only_the_exact_debt_is_accepted(scenario via payment_and_debt()) {
  let (amount, owed, off_by) = scenario
  let exact = accrued(owed, amount)
  let accepted = withdraw(spend(amount, 0, owing(owed), owing(exact + off_by)))
  fuzz.label(
    if exact >= threshold * per_million {
      @"must settle"
    } else {
      @"below the threshold"
    },
  )
  accepted == ( off_by == 0 && exact < threshold * per_million )
}

fn settlement() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    fuzz.int_between(0, 100_000_000),
    fuzz.int_between(4_000_000 * per_million, threshold * per_million - 1),
    fuzz.either(fuzz.int_between(0, 1_000_000), fuzz.int_between(0, 7_000_000)),
  )
}

/// Whatever is settled, the spend passes exactly when the debt left is
/// neither negative nor at the threshold.
test prop_settling_leaves_less_than_the_threshold(scenario via settlement()) {
  let (amount, owed, settled) = scenario
  let left = owed + amount * rate - settled * per_million
  let accepted = withdraw(spend(amount, settled, owing(owed), owing(left)))
  fuzz.label(
    if left < 0 {
      @"overpaid"
    } else if left >= threshold * per_million {
      @"underpaid"
    } else {
      @"settled"
    },
  )
  accepted == ( left >= 0 && left < threshold * per_million )
}
