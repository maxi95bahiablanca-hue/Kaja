//// Tests for the `brake` rule (spec/kaja.md: rule R3, invariants K4, K5, K7
//// and K10). Every property has a transaction that passes and one that is
//// rejected; each `fail` test says what stops the attack.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/fuzz
use aiken/interval
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets
use cardano/certificate.{
  Certificate, DelegateBlockProduction, DelegateCredential, RegisterCredential,
  UnregisterCredential,
}
use cardano/transaction.{InlineDatum, Input, Output, Transaction, placeholder}
use contracts_library/settings/reference
use contracts_library/settings/typed
use contracts_library/settings/types.{Propose, SettingsDatum}
use kaja/brake
use kaja/fixtures.{
  decoy_pocket_output, manager_key, output_reference, owner_key,
  pause_settings_input, pause_settings_policy, pause_settings_token_name,
  pocket_hash, pocket_input, pocket_output, pocket_token_name,
  proposal_applicable_at, settings_datum, settings_input, settings_output,
  stranger_key,
}

// ---------------------------------------------------------------- fixtures

/// Script hash of the `brake` instance delegated by the pocket.
const brake_hash: ScriptHash =
  #"d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3"

/// A script standing in for the owner (for example a partners' multisig).
const owner_script: ScriptHash =
  #"d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4"

/// A policy the owner does not control.
const forged_policy =
  #"f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0"

const hour = 3_600_000

/// The instance's `pending_pause_ttl`.
const ttl = hour

/// Until when a pause proposed in the fixtures holds the pocket if nobody
/// applies it.
const hold_until = proposal_applicable_at + ttl

const pocket_value = assets.from_lovelace(5_000_000)

fn spenders(data: Data) -> Pairs<ScriptHash, Data> {
  [Pair(brake_hash, data)]
}

fn publish_with(
  pending_pause_ttl: Int,
  certificate: Certificate,
  tx: Transaction,
) -> Bool {
  brake.brake.publish(
    Script(pocket_hash),
    pocket_token_name,
    pause_settings_policy,
    pause_settings_token_name,
    pending_pause_ttl,
    VerificationKey(owner_key),
    Void,
    certificate,
    tx,
  )
}

fn publish(certificate: Certificate, tx: Transaction) -> Bool {
  publish_with(ttl, certificate, tx)
}

fn withdraw_as(owner: Credential, tx: Transaction) -> Bool {
  brake.brake.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    pause_settings_policy,
    pause_settings_token_name,
    ttl,
    owner,
    Void,
    Script(brake_hash),
    tx,
  )
}

fn withdraw(tx: Transaction) -> Bool {
  withdraw_as(VerificationKey(owner_key), tx)
}

/// A manager's spend of the pocket: signed by the manager only, the rule's
/// marker untouched, the authentic pause Settings as the only reference input,
/// and no validity bounds.
fn manager_spend(paused: Bool, pending: Option<Bool>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value, spenders(0))],
    reference_inputs: [pause_settings_input(paused, pending)],
    outputs: [pocket_output(pocket_value, spenders(0))],
    withdrawals: [Pair(Script(brake_hash), 0)],
    extra_signatories: [manager_key],
  }
}

fn register() -> Certificate {
  RegisterCredential { credential: Script(brake_hash), deposit: Never }
}

fn unregister() -> Certificate {
  UnregisterCredential { credential: Script(brake_hash), refund: Never }
}

// ---------------------------------------------------------------- publish

test publish_accepts_registration_with_the_canonical_marker() {
  let tx = Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value, spenders(0))],
  }
  publish(register(), tx)
}

// Stopped because registration validates the rule's initial `Data`: anything
// but `0` would sit in the pocket datum for good.
test publish_rejects_registration_with_another_marker() fail {
  let tx = Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value, spenders(1))],
  }
  publish(register(), tx)
}

// Stopped because registration validates the parameters: with no hold window a
// proposed pause would lapse the moment it became applicable.
test publish_rejects_registration_without_a_hold_window() fail {
  let tx = Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value, spenders(0))],
  }
  publish_with(0, register(), tx)
}

test publish_accepts_unregistration_when_the_owner_removes_the_rule() {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value, spenders(0))],
    outputs: [pocket_output(pocket_value, [])],
  }
  publish(unregister(), tx)
}

test publish_accepts_unregistration_when_the_pocket_is_closed() {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value, spenders(0))],
  }
  publish(unregister(), tx)
}

// certificate-deregistration. Stopped because the rule is still listed in the
// pocket's continuation: unregistering it would make every later spend fail at
// the ledger and freeze the pocket.
test publish_rejects_unregistration_while_still_listed() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value, spenders(0))],
    outputs: [pocket_output(pocket_value, spenders(0))],
  }
  publish(unregister(), tx)
}

// certificate-deregistration. Stopped because no pocket input is spent: the
// credential cannot be unregistered out of band.
test publish_rejects_out_of_band_unregistration() fail {
  publish(unregister(), placeholder)
}

// certificate-deregistration, with a decoy. Stopped because the output that
// drops the rule does not carry the pocket NFT, so it is not the pocket: the
// authentic continuation still lists the rule.
test publish_rejects_unregistration_justified_by_a_decoy() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value, spenders(0))],
    outputs: [
      decoy_pocket_output(pocket_value, []),
      pocket_output(pocket_value, spenders(0)),
    ],
  }
  publish(unregister(), tx)
}

// Stopped because the rule approves only its own registration and removal:
// its stake credential can never be delegated.
test publish_rejects_any_other_certificate() fail {
  let certificate = DelegateCredential {
    credential: Script(brake_hash),
    delegate: DelegateBlockProduction {
      stake_pool: #"e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0",
    },
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value, spenders(0))],
    outputs: [pocket_output(pocket_value, spenders(0))],
  }
  publish(certificate, tx)
}

// ------------------------------------- withdraw: every state of the pause

test withdraw_accepts_a_manager_spend_while_not_paused() {
  withdraw(manager_spend(False, None))
}

// K4, pause in force. Stopped because the Settings value in force says paused
// and the owner did not approve the transaction.
test withdraw_rejects_a_manager_spend_while_paused() fail {
  withdraw(manager_spend(True, None))
}

// K4, pause in force. Stopped because an applied pause never lapses: it holds
// until a release is applied, however late the transaction is.
test withdraw_rejects_a_manager_spend_while_paused_however_late() fail {
  let tx = Transaction {
    ..manager_spend(True, None),
    validity_range: interval.after(hold_until + 1000 * hour),
  }
  withdraw(tx)
}

// K4, pause proposed. Stopped because the brake holds from the proposal on,
// before the Settings apply step.
test withdraw_rejects_a_manager_spend_once_a_pause_is_proposed() fail {
  withdraw(manager_spend(False, Some(True)))
}

// K4, pause proposed. Stopped because the hold lasts through its deadline: a
// lower bound exactly at the deadline does not prove it has passed.
test withdraw_rejects_a_manager_spend_at_the_hold_deadline() fail {
  let tx = Transaction {
    ..manager_spend(False, Some(True)),
    validity_range: interval.after(hold_until),
  }
  withdraw(tx)
}

// time-handling. Stopped because only the lower bound proves that time has
// passed: an upper bound beyond the deadline says nothing about when the
// transaction actually runs.
test withdraw_rejects_a_lapse_claimed_with_the_upper_bound_only() fail {
  let tx = Transaction {
    ..manager_spend(False, Some(True)),
    validity_range: interval.before(hold_until + 24 * hour),
  }
  withdraw(tx)
}

// A pause that was proposed and never applied does not hold the pocket for
// good: once the hold window has passed, the manager spends again.
test withdraw_accepts_a_manager_spend_after_an_unapplied_pause_lapsed() {
  let tx = Transaction {
    ..manager_spend(False, Some(True)),
    validity_range: interval.after(hold_until + 1),
  }
  withdraw(tx)
}

// K4, release proposed. Stopped because a release takes effect only when
// applied: while it is merely proposed the pause in force still holds, also
// after the proposal's own hold window.
test withdraw_rejects_a_manager_spend_while_a_release_is_only_proposed() fail {
  let tx = Transaction {
    ..manager_spend(True, Some(False)),
    validity_range: interval.after(hold_until + 1),
  }
  withdraw(tx)
}

// K4. Stopped because a signature that is not the owner's does not lift the
// brake.
test withdraw_rejects_a_stranger_signature_while_paused() fail {
  let tx = Transaction {
    ..manager_spend(True, None),
    extra_signatories: [manager_key, stranger_key],
  }
  withdraw(tx)
}

// ------------------------------------------- withdraw: the owner's approval

test withdraw_accepts_an_owner_spend_while_paused() {
  let tx = Transaction {
    ..manager_spend(True, None),
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

test withdraw_accepts_an_owner_spend_without_the_pause_settings() {
  let tx = Transaction {
    ..manager_spend(True, None),
    reference_inputs: [],
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

test withdraw_accepts_a_script_owner_that_was_invoked() {
  let tx = Transaction {
    ..manager_spend(True, None),
    withdrawals: [Pair(Script(brake_hash), 0), Pair(Script(owner_script), 0)],
  }
  withdraw_as(Script(owner_script), tx)
}

// K4. Stopped because a script owner approves by being invoked as a
// withdrawal, and it was not.
test withdraw_rejects_a_script_owner_that_was_not_invoked() fail {
  withdraw_as(Script(owner_script), manager_spend(True, None))
}

// ----------------------------- withdraw: authenticity of the pause Settings

// missing-utxo-authentication. Stopped because without the owner's approval
// the rule needs the Settings UTxO: leaving it out fails closed.
test withdraw_rejects_a_manager_spend_without_the_pause_settings() fail {
  let tx = Transaction { ..manager_spend(False, None), reference_inputs: [] }
  withdraw(tx)
}

// missing-utxo-authentication. Stopped because the Settings UTxO is located by
// the NFT fixed in the rule's parameters: a look-alike under another policy
// saying "not paused" is not it.
test withdraw_rejects_pause_settings_under_a_forged_policy() fail {
  let tx = Transaction {
    ..manager_spend(False, None),
    reference_inputs: [
      settings_input(forged_policy, pause_settings_token_name, False, None),
    ],
  }
  withdraw(tx)
}

// other-token-name. Stopped because the asset name is part of the NFT the
// rule looks for.
test withdraw_rejects_pause_settings_under_another_token_name() fail {
  let tx = Transaction {
    ..manager_spend(False, None),
    reference_inputs: [
      settings_input(pause_settings_policy, "settingz", False, None),
    ],
  }
  withdraw(tx)
}

// missing-utxo-authentication. Stopped because only the authentic Settings
// UTxO is read, and it says paused, whatever the look-alike placed before it
// claims.
test withdraw_ignores_a_look_alike_claiming_not_paused() fail {
  let tx = Transaction {
    ..manager_spend(True, None),
    reference_inputs: [
      settings_input(forged_policy, pause_settings_token_name, False, None),
      pause_settings_input(True, None),
    ],
  }
  withdraw(tx)
}

// The reverse attack, a free denial of service: a pause held or proposed in a
// Settings instance somebody else launched does not stop the pocket.
test withdraw_ignores_a_pause_in_another_settings_instance() {
  let tx = Transaction {
    ..manager_spend(False, None),
    reference_inputs: [
      settings_input(forged_policy, pause_settings_token_name, True, None),
      settings_input(
        forged_policy,
        pause_settings_token_name,
        False,
        Some(True),
      ),
      pause_settings_input(False, None),
    ],
  }
  withdraw(tx)
}

// Stopped because a Settings value that is not a `ProtocolSettings` cannot be
// read as "not paused": the rule fails closed.
test withdraw_rejects_a_malformed_pause_value() fail {
  let authentic = pause_settings_input(False, None)
  let malformed: Data = 0
  let tx = Transaction {
    ..manager_spend(False, None),
    reference_inputs: [
      Input {
        ..authentic,
        output: Output {
          ..authentic.output,
          datum: InlineDatum(
            SettingsDatum { current: malformed, next: None, next_apply: None },
          ),
        },
      },
    ],
  }
  withdraw(tx)
}

// ------------------- who can engage the brake (the library's Settings rules)

/// The pause Settings instance is the library's `settings_typed` validator
/// with the owner as both `propose_auth` and `apply_auth` and no apply delay.
/// This runs its spend rules on a transaction that proposes a pause, signed by
/// `signer`.
fn library_settings_accept_pause_proposal_from(
  signer: VerificationKeyHash,
) -> Bool {
  let tx = Transaction {
    ..placeholder,
    inputs: [pause_settings_input(False, None)],
    outputs: [
      settings_output(
        pause_settings_policy,
        pause_settings_token_name,
        False,
        Some(True),
      ),
    ],
    validity_range: interval.before(proposal_applicable_at),
    extra_signatories: [signer],
  }
  reference.reference_spend(
    VerificationKey(owner_key),
    VerificationKey(owner_key),
    0,
    Some(settings_datum(False, None)),
    Propose { out_ix: 0 },
    output_reference(9),
    tx,
    typed.validate_datum,
  )
}

test control_the_owner_can_propose_a_pause() {
  library_settings_accept_pause_proposal_from(owner_key)
}

// Stopped by the library's Settings validator: only its `propose_auth` can
// write a proposal into the authentic Settings UTxO, so nobody else can
// engage the brake.
test nobody_else_can_propose_a_pause() fail {
  library_settings_accept_pause_proposal_from(manager_key)
}

// ------------------------------------------ withdraw: the rule's own marker

// K5. Stopped because the marker must stay `0` on both pocket legs: a spend
// cannot write state the rule never validated.
test withdraw_rejects_a_rewritten_marker() fail {
  let tx = Transaction {
    ..manager_spend(False, None),
    outputs: [pocket_output(pocket_value, spenders(1))],
  }
  withdraw(tx)
}

// K5, evaluation-order. Stopped because the marker check runs before the
// owner's approval is considered: approval lifts the brake, it does not let
// anyone rewrite the rule's entry.
test withdraw_rejects_a_rewritten_marker_even_when_the_owner_signs() fail {
  let tx = Transaction {
    ..manager_spend(False, None),
    outputs: [pocket_output(pocket_value, spenders(1))],
    extra_signatories: [owner_key],
  }
  withdraw(tx)
}

// missing-utxo-authentication. Stopped because the rule reads its marker from
// the NFT-bearing continuation, where it was rewritten; the decoy carrying a
// clean marker is not the pocket.
test withdraw_ignores_a_decoy_pocket_output() fail {
  let tx = Transaction {
    ..manager_spend(False, None),
    outputs: [
      decoy_pocket_output(pocket_value, spenders(0)),
      pocket_output(pocket_value, spenders(1)),
    ],
  }
  withdraw(tx)
}

// Stopped because the rule only runs next to a spend of its own pocket: with
// no NFT-bearing pocket input there is no marker to read.
test withdraw_rejects_a_transaction_that_does_not_spend_the_pocket() fail {
  let tx = Transaction {
    ..manager_spend(False, None),
    inputs: [
      Input {
        output_reference: output_reference(1),
        output: decoy_pocket_output(pocket_value, spenders(0)),
      },
    ],
  }
  withdraw(tx)
}

// ---------------------------------------------------------------- property

/// The pause in force, the pending proposal (if any), whether the owner signs,
/// and the transaction's lower validity bound (if any). Weighted towards the
/// interesting states: the owner mostly absent, a pause mostly proposed, and a
/// lower bound either right around the hold deadline or up to two days away.
fn pause_scenario() -> Fuzzer<(Bool, Option<Bool>, Bool, Option<Int>)> {
  fuzz.tuple4(
    fuzz.map(fuzz.int_between(0, 2), fn(n) { n == 0 }),
    fuzz.one_of([None, Some(False), Some(True), Some(True), Some(True)]),
    fuzz.map(fuzz.int_between(0, 3), fn(n) { n == 0 }),
    lower_bound(),
  )
}

fn lower_bound() -> Fuzzer<Option<Int>> {
  let shape <- fuzz.and_then(fuzz.int_between(0, 3))
  when shape is {
    0 -> fuzz.constant(None)
    1 -> fuzz.map(fuzz.int_between(hold_until - 2, hold_until + 2), Some)
    _ ->
      fuzz.map(
        fuzz.int_between(hold_until - 48 * hour, hold_until + 48 * hour),
        Some,
      )
  }
}

// K4 over every state: with a well-formed pause Settings UTxO present, the
// rule approves exactly when the owner signed or the shop is not paused, where
// "paused" is a pause in force, or a proposed pause whose hold the transaction
// has not proved to be over.
test prop_withdraw_approves_iff_owner_signed_or_not_paused(
  scenario via pause_scenario(),
) {
  let (in_force, pending, owner_signs, lower_bound) = scenario
  let lapsed = when lower_bound is {
    Some(lower) -> lower > hold_until
    None -> False
  }
  let held = pending == Some(True) && !lapsed
  fuzz.label(
    if owner_signs {
      @"owner signed"
    } else if in_force {
      @"paused in force"
    } else if held {
      @"held by a proposed pause"
    } else if pending == Some(True) {
      @"proposed pause lapsed"
    } else {
      @"not paused"
    },
  )
  let tx = Transaction {
    ..manager_spend(in_force, pending),
    validity_range: when lower_bound is {
      Some(lower) -> interval.after(lower)
      None -> interval.everything
    },
    extra_signatories: if owner_signs {
      [manager_key, owner_key]
    } else {
      [manager_key]
    },
  }
  withdraw(tx) == ( owner_signs || !(in_force || held) )
}
