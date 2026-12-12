//// Tests for `scheduled_payment` (spec/kaja.md, scheduled payments; K13).
//// Every property has a transaction that passes and one that is rejected;
//// each `fail` test says what stops it.

use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{
  Address, Script, from_script, from_verification_key, with_delegation_key,
}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, Transaction, placeholder}
use kaja/fixtures.{
  manager_key, output_reference, owner_key, owner_script, supplier_key, tusd,
  tusd_name, tusd_policy,
}
use kaja/scheduled_payment.{Cancel, Execute, Schedule}

const script: ScriptHash =
  #"5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c"

const unit = 1_000_000

const day = 86_400_000

const due = 1_000 * day

const rent = 1_200 * unit

const deposit = 3_000_000

fn own() -> Address {
  from_script(script)
}

fn owner() -> Address {
  from_verification_key(owner_key)
}

fn landlord() -> Address {
  from_verification_key(supplier_key)
}

fn schedule(remaining: Int) -> Schedule {
  Schedule {
    owner: owner(),
    beneficiary: landlord(),
    asset_policy: tusd_policy,
    asset_name: tusd_name,
    amount: rent,
    due,
    every: 30 * day,
    remaining,
    ada_each: 0,
  }
}

/// ADA each installment may take: the beneficiary's minimum and the fee.
const ada_each = 1_600_000

fn funded(remaining: Int) -> Schedule {
  Schedule { ..schedule(remaining), ada_each }
}

fn value(tokens: Int, lovelace: Int) {
  assets.merge(assets.from_lovelace(lovelace), tusd(tokens))
}

fn locked(s: Schedule, index: Int) -> Input {
  Input {
    output_reference: output_reference(index),
    output: Output {
      address: own(),
      value: value(s.remaining * s.amount, deposit),
      datum: InlineDatum(s),
      reference_script: None,
    },
  }
}

/// A payment out of the schedule, naming the schedule's own output (the
/// transactions here spend output_reference(0)).
fn at(address: Address, v) -> Output {
  let tag: Data = output_reference(0)
  Output { address, value: v, datum: InlineDatum(tag), reference_script: None }
}

/// The same payment, naming nothing.
fn untagged(address: Address, v) -> Output {
  Output { ..at(address, v), datum: transaction.NoDatum }
}

fn rest(s: Schedule, tokens: Int, lovelace: Int) -> Output {
  Output {
    address: own(),
    value: value(tokens, lovelace),
    datum: InlineDatum(s),
    reference_script: None,
  }
}

fn from(time: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(time), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: Finite(time + 600_000),
      is_inclusive: False,
    },
  }
}

/// An executor pays the first of three installments when it is due.
fn execute(outputs: List<Output>, time: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [locked(schedule(3), 0)],
    outputs,
    validity_range: from(time),
    extra_signatories: [manager_key],
  }
}

fn next() -> Schedule {
  Schedule { ..schedule(3), due: due + 30 * day, remaining: 2 }
}

fn right() -> List<Output> {
  [at(landlord(), tusd(rent)), rest(next(), 2 * rent, deposit)]
}

fn run(datum: Option<Schedule>, action, tx: Transaction) -> Bool {
  scheduled_payment.scheduled_payment.spend(
    datum,
    action,
    output_reference(0),
    tx,
  )
}

// ---------------------------------------------------------------- executing

test execute_pays_a_due_installment_and_keeps_the_rest() {
  run(Some(schedule(3)), Execute, execute(right(), due))
}

test execute_accepts_a_late_installment() {
  run(Some(schedule(3)), Execute, execute(right(), due + 9 * day))
}

// K13. Stopped because the installment is not due yet: one millisecond early.
test execute_rejects_an_installment_before_it_is_due() fail {
  run(Some(schedule(3)), Execute, execute(right(), due - 1))
}

// Stopped because when the transaction starts must be known.
test execute_rejects_an_open_lower_bound() fail {
  let tx = execute(right(), due)
  run(
    Some(schedule(3)),
    Execute,
    Transaction { ..tx, validity_range: interval.before(due + 1) },
  )
}

// K13. Stopped because the beneficiary gets one unit less than the installment.
test execute_rejects_paying_one_unit_less() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [at(landlord(), tusd(rent - 1)), rest(next(), 2 * rent + 1, deposit)],
      due,
    ),
  )
}

// K13. Stopped because the same key under another stake key is another address.
test execute_rejects_paying_another_address() fail {
  let elsewhere = with_delegation_key(landlord(), manager_key)
  run(
    Some(schedule(3)),
    Execute,
    execute([at(elsewhere, tusd(rent)), rest(next(), 2 * rent, deposit)], due),
  )
}

// K13. Stopped because the executor keeps one unit of what stays.
test execute_rejects_keeping_part_of_the_rest() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(next(), 2 * rent - 1, deposit),
        at(from_verification_key(manager_key), tusd(1)),
      ],
      due,
    ),
  )
}

// K13. Stopped because the executor takes one lovelace of the deposit.
test execute_rejects_taking_ada_from_the_rest() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [at(landlord(), tusd(rent)), rest(next(), 2 * rent, deposit - 1)],
      due,
    ),
  )
}

// Stopped because the next installment's date moves by exactly the period.
test execute_rejects_a_wrong_next_date() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(Schedule { ..next(), due: due + 29 * day }, 2 * rent, deposit),
      ],
      due,
    ),
  )
}

// Stopped because the count of installments goes down by one.
test execute_rejects_keeping_the_count() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(Schedule { ..next(), remaining: 3 }, 2 * rent, deposit),
      ],
      due,
    ),
  )
}

// Stopped because nothing else in the schedule may change: not the beneficiary.
test execute_rejects_a_new_beneficiary() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(
          Schedule { ..next(), beneficiary: from_verification_key(manager_key) },
          2 * rent,
          deposit,
        ),
      ],
      due,
    ),
  )
}

// Stopped because the rest must stay in one output here, not two.
test execute_rejects_splitting_the_rest() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(next(), 2 * rent, deposit),
        rest(next(), 0, 2_000_000),
      ],
      due,
    ),
  )
}

// K13, double satisfaction. Stopped because two schedules to the same
// beneficiary in one transaction could share one payment.
test execute_rejects_two_schedules_at_once() fail {
  let tx = execute(right(), due)
  run(
    Some(schedule(3)),
    Execute,
    Transaction {
      ..tx,
      inputs: [locked(schedule(3), 0), locked(schedule(3), 1)],
    },
  )
}

// ---------------------------------------------------------------- the last one

test execute_gives_the_rest_back_after_the_last_installment() {
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(schedule(1), 0)],
    outputs: [
      at(landlord(), tusd(rent)),
      at(owner(), assets.from_lovelace(deposit)),
    ],
    validity_range: from(due),
  }
  run(Some(schedule(1)), Execute, tx)
}

// K13. Stopped because the owner gets one lovelace less of the deposit.
test execute_rejects_keeping_the_deposit_after_the_last() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(schedule(1), 0)],
    outputs: [
      at(landlord(), tusd(rent)),
      at(owner(), assets.from_lovelace(deposit - 1)),
    ],
    validity_range: from(due),
  }
  run(Some(schedule(1)), Execute, tx)
}

// Stopped because whatever was left over after the last goes to the owner.
test execute_rejects_keeping_leftover_tokens_after_the_last() fail {
  let s = Schedule { ..schedule(1), amount: rent - 5 }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        ..locked(s, 0),
        output: Output { ..locked(s, 0).output, value: value(rent, deposit) },
      },
    ],
    outputs: [
      at(landlord(), tusd(rent - 5)),
      at(owner(), assets.from_lovelace(deposit)),
    ],
    validity_range: from(due),
  }
  run(Some(s), Execute, tx)
}

// ---------------------------------------------------------------- the schedule itself

// Stopped because an installment is positive.
test execute_rejects_an_amount_of_zero() fail {
  let s = Schedule { ..schedule(3), amount: 0 }
  run(
    Some(s),
    Execute,
    execute(
      [
        at(landlord(), tusd(0)),
        rest(
          Schedule { ..s, due: due + 30 * day, remaining: 2 },
          3 * rent,
          deposit,
        ),
      ],
      due,
    ),
  )
}

// Stopped because the script must hold the installment.
test execute_rejects_paying_more_than_is_held() fail {
  let s = Schedule { ..schedule(3), amount: 4 * rent }
  run(
    Some(s),
    Execute,
    execute(
      [
        at(landlord(), tusd(4 * rent)),
        rest(Schedule { ..s, due: due + 30 * day, remaining: 2 }, 0, deposit),
      ],
      due,
    ),
  )
}

// Stopped because with more than one installment left, the period is positive.
test execute_rejects_a_period_of_zero() fail {
  let s = Schedule { ..schedule(3), every: 0 }
  run(
    Some(s),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(Schedule { ..s, remaining: 2 }, 2 * rent, deposit),
      ],
      due,
    ),
  )
}

// Stopped because a schedule with nothing left pays nothing.
test execute_rejects_no_installment_left() fail {
  let s = Schedule { ..schedule(3), remaining: 0 }
  run(
    Some(s),
    Execute,
    execute(
      [
        at(landlord(), tusd(rent)),
        rest(
          Schedule { ..s, due: due + 30 * day, remaining: -1 },
          2 * rent,
          deposit,
        ),
      ],
      due,
    ),
  )
}

// Stopped because the owner is not a beneficiary: a payment to them would
// also count as giving the rest back.
test execute_rejects_the_owner_as_beneficiary() fail {
  let s = Schedule { ..schedule(1), beneficiary: owner() }
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(s, 0)],
    outputs: [at(owner(), value(rent, deposit))],
    validity_range: from(due),
  }
  run(Some(s), Execute, tx)
}

// Stopped because an output here is not a payment to the beneficiary.
test execute_rejects_this_script_as_beneficiary() fail {
  // The last installment "paid" back to this script, named as the rules ask:
  // it would wait here with no schedule, for no one.
  let s = Schedule { ..schedule(1), beneficiary: own() }
  run(
    Some(s),
    Execute,
    Transaction {
      ..placeholder,
      inputs: [locked(s, 0)],
      outputs: [
        at(own(), tusd(rent)),
        at(owner(), assets.from_lovelace(deposit)),
      ],
      validity_range: from(due),
    },
  )
}

// Stopped because an output without a schedule is anyone's: no datum, no spend.
test spend_rejects_an_output_without_a_datum() fail {
  run(None, Execute, execute(right(), due))
}

// ---------------------------------------------------------------- cancelling

test cancel_by_the_owner_takes_everything() {
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(schedule(3), 0)],
    outputs: [at(owner(), value(3 * rent, deposit))],
    extra_signatories: [owner_key],
  }
  run(Some(schedule(3)), Cancel, tx)
}

// K13. Stopped because only the owner cancels.
test cancel_rejects_anyone_else() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(schedule(3), 0)],
    outputs: [at(from_verification_key(manager_key), value(3 * rent, deposit))],
    extra_signatories: [manager_key],
  }
  run(Some(schedule(3)), Cancel, tx)
}

test cancel_by_a_script_owner_that_was_invoked() {
  let s = Schedule { ..schedule(3), owner: from_script(owner_script) }
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(s, 0)],
    withdrawals: [Pair(Script(owner_script), 0)],
  }
  run(Some(s), Cancel, tx)
}

// ---------------------------------------------------------------- the ADA it releases

/// A schedule that sets aside `ada_each` per installment: the first of three.
fn execute_funded(outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [locked(funded(3), 0)],
    outputs,
    validity_range: from(due),
    extra_signatories: [manager_key],
  }
}

fn funded_next() -> Schedule {
  Schedule { ..funded(3), due: due + 30 * day, remaining: 2 }
}

test execute_releases_ada_each_for_the_beneficiary_and_the_fee() {
  run(
    Some(funded(3)),
    Execute,
    execute_funded(
      [
        at(landlord(), value(rent, ada_each)),
        rest(funded_next(), 2 * rent, deposit - ada_each),
      ],
    ),
  )
}

// Stopped because the installment takes one lovelace more than `ada_each`.
test execute_rejects_releasing_more_than_ada_each() fail {
  run(
    Some(funded(3)),
    Execute,
    execute_funded(
      [
        at(landlord(), value(rent, ada_each)),
        rest(funded_next(), 2 * rent, deposit - ada_each - 1),
      ],
    ),
  )
}

test execute_gives_back_all_but_ada_each_after_the_last() {
  run(
    Some(funded(1)),
    Execute,
    Transaction {
      ..placeholder,
      inputs: [locked(funded(1), 0)],
      outputs: [
        at(landlord(), tusd(rent)),
        at(owner(), assets.from_lovelace(deposit - ada_each)),
      ],
      validity_range: from(due),
    },
  )
}

// Stopped because the owner gets back one lovelace less than the deposit
// less `ada_each`.
test execute_rejects_keeping_more_than_ada_each_after_the_last() fail {
  run(
    Some(funded(1)),
    Execute,
    Transaction {
      ..placeholder,
      inputs: [locked(funded(1), 0)],
      outputs: [
        at(landlord(), tusd(rent)),
        at(owner(), assets.from_lovelace(deposit - ada_each - 1)),
      ],
      validity_range: from(due),
    },
  )
}

// Stopped because `ada_each` cannot be negative (it would ask an executor
// for ADA).
test execute_rejects_a_negative_ada_each() fail {
  let s = Schedule { ..schedule(3), ada_each: -1 }
  run(
    Some(s),
    Execute,
    Transaction {
      ..placeholder,
      inputs: [locked(s, 0)],
      outputs: [
        at(landlord(), tusd(rent)),
        rest(
          Schedule { ..s, due: due + 30 * day, remaining: 2 },
          2 * rent,
          deposit + 1,
        ),
      ],
      validity_range: from(due),
    },
  )
}

// ---------------------------------------------------------------- naming the schedule

// Double satisfaction across versions. Stopped because a payment that names
// no schedule could be counted by another schedule's script in the same
// transaction (an older version, with another address).
test execute_rejects_a_payment_naming_no_schedule() fail {
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [untagged(landlord(), tusd(rent)), rest(next(), 2 * rent, deposit)],
      due,
    ),
  )
}

// Stopped because a payment naming another schedule's output is that one's.
test execute_rejects_a_payment_naming_another_schedule() fail {
  let other: Data = output_reference(7)
  run(
    Some(schedule(3)),
    Execute,
    execute(
      [
        Output { ..at(landlord(), tusd(rent)), datum: InlineDatum(other) },
        rest(next(), 2 * rent, deposit),
      ],
      due,
    ),
  )
}

// Stopped because after the last, what goes back must name this schedule too.
test execute_rejects_giving_back_without_naming_the_schedule() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [locked(schedule(1), 0)],
    outputs: [
      at(landlord(), tusd(rent)),
      untagged(owner(), assets.from_lovelace(deposit)),
    ],
    validity_range: from(due),
  }
  run(Some(schedule(1)), Execute, tx)
}

const other_policy = #"6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d"

/// A schedule that also holds 5 of another token.
fn with_other(s: Schedule) -> Input {
  let i = locked(s, 0)
  Input {
    ..i,
    output: Output {
      ..i.output,
      value: assets.add(i.output.value, other_policy, "x", 5),
    },
  }
}

test execute_keeps_other_tokens_with_the_rest() {
  run(
    Some(schedule(3)),
    Execute,
    Transaction {
      ..execute([], due),
      inputs: [with_other(schedule(3))],
      outputs: [
        at(landlord(), tusd(rent)),
        Output {
          ..rest(next(), 2 * rent, deposit),
          value: assets.add(value(2 * rent, deposit), other_policy, "x", 5),
        },
      ],
    },
  )
}

// Stopped because the executor takes a token the schedule held besides the asset.
test execute_rejects_taking_another_token() fail {
  run(
    Some(schedule(3)),
    Execute,
    Transaction {
      ..execute([], due),
      inputs: [with_other(schedule(3))],
      outputs: [
        at(landlord(), tusd(rent)),
        rest(next(), 2 * rent, deposit),
        at(
          from_verification_key(manager_key),
          assets.from_asset(other_policy, "x", 5),
        ),
      ],
    },
  )
}

// Stopped because after the last, the other tokens go back to the owner too.
test execute_rejects_keeping_another_token_after_the_last() fail {
  run(
    Some(schedule(1)),
    Execute,
    Transaction {
      ..placeholder,
      inputs: [with_other(schedule(1))],
      outputs: [
        at(landlord(), tusd(rent)),
        at(owner(), assets.from_lovelace(deposit)),
      ],
      validity_range: from(due),
    },
  )
}

test execute_gives_other_tokens_back_after_the_last() {
  run(
    Some(schedule(1)),
    Execute,
    Transaction {
      ..placeholder,
      inputs: [with_other(schedule(1))],
      outputs: [
        at(landlord(), tusd(rent)),
        at(
          owner(),
          assets.add(assets.from_lovelace(deposit), other_policy, "x", 5),
        ),
      ],
      validity_range: from(due),
    },
  )
}
