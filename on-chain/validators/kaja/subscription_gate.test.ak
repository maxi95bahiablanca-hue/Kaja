//// Tests for `subscription_gate` (pockets) and `deposit_from_safe`
//// (spec/kaja.md: the subscription, invariants K10 and K12).

use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Credential, Script, VerificationKey, from_script}
use cardano/assets.{AssetName, Assets}
use cardano/certificate.{RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use kaja/billing.{SubState}
use kaja/deposit_from_safe
use kaja/fixtures.{
  key_output, manager_key, output_reference, owner_key, owner_script,
  pocket_hash, pocket_input, pocket_output, pocket_token_name, supplier_key,
  tusd, tusd_name, tusd_policy, wallet_output,
}
use kaja/subscription_gate

const safe_hash: ScriptHash =
  #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

const safe_token_name: AssetName = "safe"

const sub_hash: ScriptHash =
  #"d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6"

const gate_hash: ScriptHash =
  #"d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7"

const depositor_hash: ScriptHash =
  #"d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8d8"

const day = 86_400_000

const grace = 7 * day

const paid_until = 1_800_000_000_000

const tusd_unit = 1_000_000

// ---------------------------------------------------------------- the gate

fn safe_utxo(paid: Int) -> Output {
  let data: Data = SubState {
    paid_until: paid,
    period_end: 0,
    loaded: 0,
    lots_paid: 0,
  }
  wallet_output(
    safe_hash,
    safe_token_name,
    tusd(5_000 * tusd_unit),
    [Pair(sub_hash, data)],
  )
}

fn safe_ref(paid: Int) -> Input {
  Input { output_reference: output_reference(7), output: safe_utxo(paid) }
}

fn marker(i: Int) -> Data {
  let d: Data = i
  d
}

fn gate_spenders() -> Pairs<ScriptHash, Data> {
  [Pair(gate_hash, marker(0))]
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

/// A manager pays 30 tUSD from the pocket, valid until `until` (exclusive).
fn payment(until: Int, safe: Input) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pocket_input(tusd(100 * tusd_unit), gate_spenders())],
    reference_inputs: [safe],
    outputs: [
      pocket_output(tusd(70 * tusd_unit), gate_spenders()),
      key_output(supplier_key, tusd(30 * tusd_unit)),
    ],
    withdrawals: [Pair(Script(gate_hash), 0)],
    validity_range: window(until - 60_000, until),
    extra_signatories: [manager_key],
  }
}

fn gate(owner: Credential, tx: Transaction) -> Bool {
  subscription_gate.subscription_gate.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    safe_hash,
    safe_token_name,
    sub_hash,
    grace,
    owner,
    Void,
    Script(gate_hash),
    tx,
  )
}

fn gate_withdraw(tx: Transaction) -> Bool {
  gate(VerificationKey(owner_key), tx)
}

fn gate_publish(grace_parameter: Int, data: Data) -> Bool {
  subscription_gate.subscription_gate.publish(
    Script(pocket_hash),
    pocket_token_name,
    safe_hash,
    safe_token_name,
    sub_hash,
    grace_parameter,
    VerificationKey(owner_key),
    Void,
    RegisterCredential { credential: Script(gate_hash), deposit: Never },
    Transaction {
      ..placeholder,
      outputs: [pocket_output(tusd(0), [Pair(gate_hash, data)])],
    },
  )
}

test gate_publish_accepts_the_marker() {
  gate_publish(grace, marker(0))
}

// Stopped because the grace period cannot be negative.
test gate_publish_rejects_a_negative_grace() fail {
  gate_publish(-1, marker(0))
}

// Stopped because the gate's entry is the canonical marker.
test gate_publish_rejects_another_marker() fail {
  gate_publish(grace, marker(1))
}

test gate_lets_a_manager_pay_while_paid() {
  gate_withdraw(payment(paid_until - day, safe_ref(paid_until)))
}

test gate_lets_a_manager_pay_on_the_last_instant_of_grace() {
  gate_withdraw(payment(paid_until + grace + 1, safe_ref(paid_until)))
}

// K12, lapsed. Stopped because the transaction could still land one
// millisecond after the grace period.
test gate_stops_a_manager_one_ms_after_grace() fail {
  gate_withdraw(payment(paid_until + grace + 2, safe_ref(paid_until)))
}

// Stopped because the end of the transaction must be known.
test gate_rejects_an_open_validity_range() fail {
  let tx = payment(paid_until, safe_ref(paid_until))
  gate_withdraw(
    Transaction { ..tx, validity_range: interval.after(paid_until - day) },
  )
}

test gate_lets_the_owner_pay_when_lapsed() {
  let tx = payment(paid_until + 30 * day, safe_ref(paid_until))
  gate_withdraw(Transaction { ..tx, extra_signatories: [owner_key] })
}

test gate_lets_a_script_owner_that_was_invoked_pay_when_lapsed() {
  let tx = payment(paid_until + 30 * day, safe_ref(paid_until))
  gate(
    Script(owner_script),
    Transaction {
      ..tx,
      withdrawals: [Pair(Script(gate_hash), 0), Pair(Script(owner_script), 0)],
    },
  )
}

// K10. Stopped because "paid until" is read only from the safe's UTxO.
test gate_rejects_a_payment_without_the_safe() fail {
  let tx = payment(paid_until - day, safe_ref(paid_until))
  gate_withdraw(Transaction { ..tx, reference_inputs: [] })
}

// K10. Stopped because a look-alike without the safe's NFT, claiming a paid
// subscription, is not the safe.
test gate_ignores_a_decoy_safe_without_the_nft() fail {
  let decoy = Input {
    output_reference: output_reference(8),
    output: Output { ..safe_utxo(paid_until + 300 * day), value: tusd(1) },
  }
  gate_withdraw(payment(paid_until + 30 * day, decoy))
}

// K10. Stopped because the safe's NFT counts only at the safe's address.
test gate_ignores_the_nft_at_another_address() fail {
  let moved = Input {
    output_reference: output_reference(8),
    output: Output {
      ..safe_utxo(paid_until + 300 * day),
      address: from_script(gate_hash),
    },
  }
  gate_withdraw(payment(paid_until + 30 * day, moved))
}

// Stopped because the gate's marker cannot be rewritten.
test gate_rejects_a_rewritten_marker() fail {
  let tx = payment(paid_until - day, safe_ref(paid_until))
  gate_withdraw(
    Transaction {
      ..tx,
      outputs: [
        pocket_output(tusd(70 * tusd_unit), [Pair(gate_hash, marker(1))]),
        key_output(supplier_key, tusd(30 * tusd_unit)),
      ],
    },
  )
}

// ---------------------------------------------------------------- deposits

fn depositors() -> Pairs<ScriptHash, Data> {
  [Pair(depositor_hash, marker(0))]
}

fn pocket_with(amount: Int) -> Assets {
  assets.merge(assets.from_lovelace(2_000_000), tusd(amount))
}

fn pocket_in_d() -> Input {
  Input {
    output_reference: output_reference(0),
    output: Output {
      ..wallet_output(
        pocket_hash,
        pocket_token_name,
        pocket_with(100 * tusd_unit),
        [],
      ),
      datum: InlineDatum(WalletDatum { spenders: [], depositors: depositors() }),
    },
  }
}

fn pocket_out_d(amount: Int) -> Output {
  Output {
    ..wallet_output(
      pocket_hash,
      pocket_token_name,
      pocket_with(100 * tusd_unit + amount),
      [],
    ),
    datum: InlineDatum(WalletDatum { spenders: [], depositors: depositors() }),
  }
}

fn safe_in_d() -> Input {
  Input { output_reference: output_reference(5), output: safe_utxo(paid_until) }
}

fn safe_out_d(given: Int) -> Output {
  Output {
    ..safe_utxo(paid_until),
    value: assets.merge(
      tusd(5_000 * tusd_unit - given),
      assets.from_asset(safe_hash, safe_token_name, 1),
    ),
  }
}

/// A top-up of `amount` tUSD into the pocket, the safe giving `given`, with
/// an owner's key input of `own` tUSD.
fn deposit(amount: Int, given: Int, own: Int, with_safe: Bool) -> Transaction {
  let owner_in = Input {
    output_reference: output_reference(6),
    output: key_output(owner_key, tusd(own)),
  }
  Transaction {
    ..placeholder,
    inputs: if with_safe {
      [pocket_in_d(), safe_in_d(), owner_in]
    } else {
      [pocket_in_d(), owner_in]
    },
    outputs: if with_safe {
      [
        pocket_out_d(amount),
        safe_out_d(given),
        key_output(owner_key, tusd(own + given - amount)),
      ]
    } else {
      [pocket_out_d(amount), key_output(owner_key, tusd(own - amount))]
    },
    withdrawals: [Pair(Script(depositor_hash), 0)],
  }
}

fn deposit_withdraw(tx: Transaction) -> Bool {
  deposit_from_safe.deposit_from_safe.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    safe_hash,
    safe_token_name,
    tusd_policy,
    tusd_name,
    Void,
    Script(depositor_hash),
    tx,
  )
}

test deposit_accepts_a_top_up_from_the_safe() {
  deposit_withdraw(deposit(100 * tusd_unit, 100 * tusd_unit, 0, True))
}

// K12, outside loading. Stopped because the stablecoin cannot enter a pocket
// without the safe: it would not be counted.
test deposit_rejects_tusd_from_outside_the_safe() fail {
  deposit_withdraw(deposit(100 * tusd_unit, 0, 100 * tusd_unit, False))
}

// K12. Stopped because the safe is spent but gives one unit less than enters
// the pocket: the rest came from outside and would not be counted.
test deposit_rejects_a_safe_giving_one_unit_less() fail {
  deposit_withdraw(deposit(100 * tusd_unit, 100 * tusd_unit - 1, 1, True))
}

test deposit_accepts_ada_alone_without_the_safe() {
  let tx = deposit(0, 0, 0, False)
  let more_ada = Output {
    ..wallet_output(
      pocket_hash,
      pocket_token_name,
      assets.merge(
        pocket_with(100 * tusd_unit),
        assets.from_lovelace(3_000_000),
      ),
      [],
    ),
    datum: InlineDatum(WalletDatum { spenders: [], depositors: depositors() }),
  }
  deposit_withdraw(Transaction { ..tx, outputs: [more_ada] })
}

// K10. Stopped because an input that only looks like the safe (no NFT)
// does not count as spending it.
test deposit_rejects_a_decoy_safe() fail {
  let tx = deposit(100 * tusd_unit, 100 * tusd_unit, 0, True)
  let decoy = Input {
    output_reference: output_reference(5),
    output: Output { ..safe_utxo(paid_until), value: tusd(5_000 * tusd_unit) },
  }
  deposit_withdraw(Transaction { ..tx, inputs: [pocket_in_d(), decoy] })
}

// K12, splitting. Stopped because two pockets get 100 each and the safe gives
// only 100: the safe must cover everything that enters scripts.
test deposit_rejects_a_safe_covering_only_one_of_two_pockets() fail {
  let other = #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3"
  let tx = deposit(100 * tusd_unit, 100 * tusd_unit, 100 * tusd_unit, True)
  deposit_withdraw(
    Transaction {
      ..tx,
      inputs: [
        pocket_in_d(),
        safe_in_d(),
        Input {
          output_reference: output_reference(6),
          output: key_output(owner_key, tusd(100 * tusd_unit)),
        },
      ],
      outputs: [
        pocket_out_d(100 * tusd_unit),
        safe_out_d(100 * tusd_unit),
        wallet_output(other, "pocket", tusd(100 * tusd_unit), []),
      ],
    },
  )
}

// K12. Stopped because moving the currency from another pocket into this one
// nets to nothing across scripts, but the safe is not spent: the load would
// not be counted.
test deposit_rejects_a_transfer_from_another_pocket() fail {
  let other = #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3"
  deposit_withdraw(
    Transaction {
      ..placeholder,
      inputs: [
        pocket_in_d(),
        Input {
          output_reference: output_reference(4),
          output: wallet_output(other, "pocket", tusd(100 * tusd_unit), []),
        },
      ],
      outputs: [
        pocket_out_d(100 * tusd_unit),
        wallet_output(other, "pocket", tusd(0), []),
      ],
      withdrawals: [Pair(Script(depositor_hash), 0)],
    },
  )
}

// K10. Stopped because an input at the safe's address without its NFT does
// not count as spending the safe.
test deposit_rejects_a_transfer_from_another_pocket_beside_a_decoy_safe() fail {
  let other = #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3"
  let decoy = Output { ..safe_utxo(paid_until), value: tusd(5 * tusd_unit) }
  deposit_withdraw(
    Transaction {
      ..placeholder,
      inputs: [
        pocket_in_d(),
        Input { output_reference: output_reference(5), output: decoy },
        Input {
          output_reference: output_reference(4),
          output: wallet_output(other, "pocket", tusd(100 * tusd_unit), []),
        },
      ],
      outputs: [
        pocket_out_d(100 * tusd_unit),
        decoy,
        wallet_output(other, "pocket", tusd(0), []),
      ],
      withdrawals: [Pair(Script(depositor_hash), 0)],
    },
  )
}

// Stopped because the depositor's marker cannot be rewritten.
test deposit_rejects_a_rewritten_marker() fail {
  let tx = deposit(100 * tusd_unit, 100 * tusd_unit, 0, True)
  deposit_withdraw(
    Transaction {
      ..tx,
      outputs: [
        Output {
          ..pocket_out_d(100 * tusd_unit),
          datum: InlineDatum(
            WalletDatum {
              spenders: [],
              depositors: [Pair(depositor_hash, marker(1))],
            },
          ),
        },
        safe_out_d(100 * tusd_unit),
      ],
    },
  )
}

// ---------------------------------------------------------------- reviewed attack (12 December)

/// The attacker's own script, holding tUSD to move into the pocket.
const parking: ScriptHash =
  #"e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7"

// K12. Stopped because money taken out of another script does not offset
// what enters the pocket: it came from outside the safe and would not be
// counted (with the safe spent alongside, giving nothing, or not at all).
test deposit_rejects_tusd_moved_in_from_another_script() fail {
  let at_parking = fn(amount) {
    Output {
      address: from_script(parking),
      value: assets.merge(assets.from_lovelace(2_000_000), tusd(amount)),
      datum: NoDatum,
      reference_script: None,
    }
  }
  let tx = deposit(100 * tusd_unit, 0, 100 * tusd_unit, True)
  deposit_withdraw(
    Transaction {
      ..tx,
      inputs: [
        Input {
          output_reference: output_reference(7),
          output: at_parking(300 * tusd_unit),
        },
        ..tx.inputs
      ],
      outputs: [at_parking(200 * tusd_unit), ..tx.outputs],
    },
  )
}
