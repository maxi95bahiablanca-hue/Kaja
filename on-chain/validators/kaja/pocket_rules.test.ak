//// Tests for `pocket_rules`: every rule of a pocket in one script
//// (spec/kaja.md: rules R1, R2, R3, the gate and the fee bound; invariants
//// K1 to K4, K7, K10 and K12). Each check has a transaction that passes and
//// one that is rejected; each `fail` test says what stops it. The checks the
//// rules share (`kaja/rules`) are also tested, at length, by each separate
//// rule's tests.
////
//// The owner's approval is tested rule by rule: a payment that breaks only
//// one rule is rejected for the manager and accepted with the owner's
//// approval, for each of R1, R2, R3 and the gate.

use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{
  Address, Credential, Script, VerificationKey, from_verification_key,
}
use cardano/assets.{AssetName, Assets}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{Input, Output, Transaction, placeholder}
use kaja/billing.{SubState}
use kaja/daily_cap_token.{CapState}
use kaja/fixtures.{
  decoy_pocket_output, key_output, manager_key, output_reference, owner_key,
  owner_script, pause_settings_input, pocket_hash, pocket_input, pocket_output,
  pocket_token_name, stranger_key, supplier_key, tusd, tusd_name, tusd_policy,
  wallet_output,
}
use kaja/pocket_rules.{PocketState}
use kaja/suppliers_only.{max_suppliers}

// ---------------------------------------------------------------- fixtures

/// Script hash of the `pocket_rules` instance delegated by the pocket.
const rules_hash: ScriptHash =
  #"d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9"

const safe_hash: ScriptHash =
  #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

const safe_token_name: AssetName = "safe"

const sub_hash: ScriptHash =
  #"d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6"

const minute = 60_000

const hour = 3_600_000

const day = 86_400_000

/// The shop's day starts at 03:00 UTC (midnight in Argentina).
const offset = 3 * hour

/// 50 tUSD per day.
const cap = 50_000_000

const today = 20_834 * day + offset

const tomorrow = today + day

const noon = today + 12 * hour

const ttl = hour

const grace = 7 * day

/// The subscription is paid until the end of tomorrow.
const paid_until = tomorrow + day

const max_fee = 5_000_000

const fee = 400_000

/// 1,000 tUSD and 100 ADA in the pocket.
const balance = 1_000_000_000

const pocket_lovelace = 100_000_000

const nothing_counted = CapState { period_end: 0, spent: 0 }

fn counted_today(spent: Int) -> CapState {
  CapState { period_end: tomorrow, spent }
}

fn supplier() -> Address {
  from_verification_key(supplier_key)
}

fn stranger() -> Address {
  from_verification_key(stranger_key)
}

fn state(count: CapState, suppliers: List<Address>) -> PocketState {
  PocketState { cap: count, suppliers }
}

fn spenders(s: PocketState) -> Pairs<ScriptHash, Data> {
  let data: Data = s
  [Pair(rules_hash, data)]
}

fn pocket_value(tusd_quantity: Int) -> Assets {
  assets.merge(assets.from_lovelace(pocket_lovelace), tusd(tusd_quantity))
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

fn at_noon() -> Interval {
  window(noon, noon + 5 * minute)
}

/// The safe, with its subscription paid until `paid`.
fn safe_ref(paid: Int) -> Input {
  let data: Data = SubState {
    paid_until: paid,
    period_end: 0,
    loaded: 0,
    lots_paid: 0,
  }
  Input {
    output_reference: output_reference(7),
    output: wallet_output(
      safe_hash,
      safe_token_name,
      tusd(5_000 * tusd_unit),
      [Pair(sub_hash, data)],
    ),
  }
}

const tusd_unit = 1_000_000

/// A payment from the pocket: `amount` tUSD to `payee`, the state going from
/// `before` to `after`, valid for `validity`, with the brake off and the
/// subscription paid. Signed by the manager.
fn pay(
  payee: Address,
  amount: Int,
  before: PocketState,
  after: PocketState,
  validity: Interval,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(before))],
    reference_inputs: [safe_ref(paid_until), pause_settings_input(False, None)],
    outputs: [
      pocket_output(
        assets.add(pocket_value(balance - amount), #"", #"", -fee),
        spenders(after),
      ),
      Output { ..key_output(supplier_key, tusd(amount)), address: payee },
    ],
    fee,
    withdrawals: [Pair(Script(rules_hash), 0)],
    validity_range: validity,
    extra_signatories: [manager_key],
  }
}

/// The ordinary payment: 30 tUSD to the listed supplier at noon, the first
/// of the day.
fn payment(amount: Int) -> Transaction {
  pay(
    supplier(),
    amount,
    state(nothing_counted, [supplier()]),
    state(counted_today(amount), [supplier()]),
    at_noon(),
  )
}

fn signed_by_owner(tx: Transaction) -> Transaction {
  Transaction { ..tx, extra_signatories: [owner_key] }
}

fn with_references(tx: Transaction, refs: List<Input>) -> Transaction {
  Transaction { ..tx, reference_inputs: refs }
}

fn braked(tx: Transaction) -> Transaction {
  with_references(tx, [safe_ref(paid_until), pause_settings_input(True, None)])
}

fn lapsed(tx: Transaction) -> Transaction {
  with_references(
    tx,
    [safe_ref(noon - grace - hour), pause_settings_input(False, None)],
  )
}

fn withdraw_with(
  pending_pause_ttl: Int,
  owner: Credential,
  tx: Transaction,
) -> Bool {
  pocket_rules.pocket_rules.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    cap,
    day,
    offset,
    fixtures.pause_settings_policy,
    fixtures.pause_settings_token_name,
    pending_pause_ttl,
    safe_hash,
    safe_token_name,
    sub_hash,
    grace,
    max_fee,
    owner,
    Void,
    Script(rules_hash),
    tx,
  )
}

fn withdraw_as(owner: Credential, tx: Transaction) -> Bool {
  withdraw_with(ttl, owner, tx)
}

fn withdraw(tx: Transaction) -> Bool {
  withdraw_as(VerificationKey(owner_key), tx)
}

/// The parameters `publish` checks, in one record.
type Params {
  cap: Int,
  length: Int,
  offset: Int,
  ttl: Int,
  grace: Int,
  max_fee: Int,
}

fn params() -> Params {
  Params { cap, length: day, offset, ttl, grace, max_fee }
}

fn publish_with(p: Params, certificate: Certificate, tx: Transaction) -> Bool {
  pocket_rules.pocket_rules.publish(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    p.cap,
    p.length,
    p.offset,
    fixtures.pause_settings_policy,
    fixtures.pause_settings_token_name,
    p.ttl,
    safe_hash,
    safe_token_name,
    sub_hash,
    p.grace,
    p.max_fee,
    VerificationKey(owner_key),
    Void,
    certificate,
    tx,
  )
}

fn register() -> Certificate {
  RegisterCredential { credential: Script(rules_hash), deposit: Never }
}

fn unregister() -> Certificate {
  UnregisterCredential { credential: Script(rules_hash), refund: Never }
}

/// The transaction that creates the pocket (and registers the script): the
/// pocket starts with ADA only.
fn registration(data: Data) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value(0), [Pair(rules_hash, data)])],
  }
}

fn initial() -> Data {
  let data: Data = state(nothing_counted, [supplier()])
  data
}

fn many_suppliers(n: Int) -> List<Address> {
  if n == 0 {
    []
  } else {
    [supplier(), ..many_suppliers(n - 1)]
  }
}

// ---------------------------------------------------------------- publish

test publish_accepts_the_initial_state() {
  publish_with(params(), register(), registration(initial()))
}

// Stopped because a pocket created with the asset in it would hold money
// that never went through the safe, where the subscription counts it.
test publish_rejects_a_pocket_created_with_the_asset() fail {
  publish_with(
    params(),
    register(),
    Transaction {
      ..placeholder,
      outputs: [pocket_output(pocket_value(1), [Pair(rules_hash, initial())])],
    },
  )
}

test publish_accepts_a_pocket_created_with_ada_and_other_tokens() {
  publish_with(
    params(),
    register(),
    Transaction {
      ..placeholder,
      outputs: [
        pocket_output(
          assets.add(
            pocket_value(0),
            #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1",
            "other",
            5,
          ),
          [Pair(rules_hash, initial())],
        ),
      ],
    },
  )
}

// Stopped because money parked without the pocket's NFT at its address is
// not counted, but money in the pocket itself is: a look-alike name does not
// hide it.
test publish_rejects_the_asset_under_another_output_of_the_pocket() fail {
  publish_with(
    params(),
    register(),
    Transaction {
      ..placeholder,
      outputs: [
        key_output(supplier_key, tusd(5)),
        pocket_output(pocket_value(7), [Pair(rules_hash, initial())]),
      ],
    },
  )
}

test publish_accepts_the_asset_elsewhere_in_the_transaction() {
  publish_with(
    params(),
    register(),
    Transaction {
      ..placeholder,
      outputs: [
        key_output(owner_key, tusd(500)),
        pocket_output(pocket_value(0), [Pair(rules_hash, initial())]),
      ],
    },
  )
}

test publish_accepts_the_longest_list() {
  let data: Data = state(nothing_counted, many_suppliers(max_suppliers))
  publish_with(params(), register(), registration(data))
}

// Stopped because the list is one supplier too long.
test publish_rejects_a_list_one_supplier_too_long() fail {
  let data: Data = state(nothing_counted, many_suppliers(max_suppliers + 1))
  publish_with(params(), register(), registration(data))
}

// Stopped because the pocket starts with nothing counted.
test publish_rejects_registration_with_a_count() fail {
  let data: Data = state(counted_today(1), [supplier()])
  publish_with(params(), register(), registration(data))
}

// Stopped because the count's period must start empty too.
test publish_rejects_registration_with_a_period() fail {
  let data: Data = state(CapState { period_end: tomorrow, spent: 0 }, [])
  publish_with(params(), register(), registration(data))
}

// Stopped because the state is not a `PocketState`.
test publish_rejects_malformed_state() fail {
  let data: Data = nothing_counted
  publish_with(params(), register(), registration(data))
}

test publish_accepts_a_cap_of_zero() {
  publish_with(
    Params { ..params(), cap: 0 },
    register(),
    registration(initial()),
  )
}

// Stopped because the cap cannot be negative.
test publish_rejects_a_negative_cap() fail {
  publish_with(
    Params { ..params(), cap: -1 },
    register(),
    registration(initial()),
  )
}

// Stopped because the offset must fall inside the period.
test publish_rejects_a_period_offset_as_long_as_the_period() fail {
  publish_with(
    Params { ..params(), offset: day },
    register(),
    registration(initial()),
  )
}

// Stopped because the offset cannot be negative.
test publish_rejects_a_negative_period_offset() fail {
  publish_with(
    Params { ..params(), offset: -1 },
    register(),
    registration(initial()),
  )
}

// Stopped because a pending pause must hold for some time.
test publish_rejects_a_pending_pause_ttl_of_zero() fail {
  publish_with(
    Params { ..params(), ttl: 0 },
    register(),
    registration(initial()),
  )
}

test publish_accepts_a_grace_of_zero() {
  publish_with(
    Params { ..params(), grace: 0 },
    register(),
    registration(initial()),
  )
}

// Stopped because the grace period cannot be negative.
test publish_rejects_a_negative_grace() fail {
  publish_with(
    Params { ..params(), grace: -1 },
    register(),
    registration(initial()),
  )
}

// Stopped because the fee bound must allow some fee.
test publish_rejects_a_fee_bound_of_zero() fail {
  publish_with(
    Params { ..params(), max_fee: 0 },
    register(),
    registration(initial()),
  )
}

test publish_accepts_unregistration_when_the_owner_removes_the_rule() {
  publish_with(
    params(),
    unregister(),
    Transaction {
      ..placeholder,
      inputs: [
        pocket_input(
          pocket_value(balance),
          spenders(state(nothing_counted, [supplier()])),
        ),
      ],
      outputs: [pocket_output(pocket_value(balance), [])],
    },
  )
}

// Stopped because the rule is still listed: it is not leaving the pocket.
test publish_rejects_unregistration_while_still_listed() fail {
  let s = state(nothing_counted, [supplier()])
  publish_with(
    params(),
    unregister(),
    Transaction {
      ..placeholder,
      inputs: [pocket_input(pocket_value(balance), spenders(s))],
      outputs: [pocket_output(pocket_value(balance), spenders(s))],
    },
  )
}

// ---------------------------------------------------------------- the manager

test withdraw_accepts_a_payment_to_a_listed_supplier_within_the_cap() {
  withdraw(payment(30_000_000))
}

test withdraw_accepts_exactly_the_cap() {
  withdraw(payment(cap))
}

// R1. Stopped because it is one unit above the day's cap.
test withdraw_rejects_one_unit_above_the_cap() fail {
  withdraw(payment(cap + 1))
}

test withdraw_adds_to_what_was_spent_today() {
  withdraw(
    pay(
      supplier(),
      20_000_000,
      state(counted_today(30_000_000), [supplier()]),
      state(counted_today(50_000_000), [supplier()]),
      at_noon(),
    ),
  )
}

// R1. Stopped because, with what was spent today, it goes over the cap.
test withdraw_rejects_going_over_the_cap_with_earlier_spends() fail {
  withdraw(
    pay(
      supplier(),
      20_000_001,
      state(counted_today(30_000_000), [supplier()]),
      state(counted_today(50_000_001), [supplier()]),
      at_noon(),
    ),
  )
}

test withdraw_starts_a_new_count_the_next_day() {
  withdraw(
    pay(
      supplier(),
      cap,
      state(CapState { period_end: today, spent: cap }, [supplier()]),
      state(counted_today(cap), [supplier()]),
      at_noon(),
    ),
  )
}

// R1. Stopped because the count must say what was really spent.
test withdraw_rejects_an_understated_count() fail {
  withdraw(
    pay(
      supplier(),
      30_000_000,
      state(nothing_counted, [supplier()]),
      state(counted_today(29_999_999), [supplier()]),
      at_noon(),
    ),
  )
}

// R1. Stopped because the output must carry the new count.
test withdraw_rejects_keeping_the_old_count() fail {
  withdraw(
    pay(
      supplier(),
      30_000_000,
      state(counted_today(10_000_000), [supplier()]),
      state(counted_today(10_000_000), [supplier()]),
      at_noon(),
    ),
  )
}

// R1. Stopped because the count cannot move to an earlier period: today's
// spends cannot be charged to yesterday.
test withdraw_rejects_a_count_from_a_later_period() fail {
  withdraw(
    pay(
      supplier(),
      10_000_000,
      state(CapState { period_end: tomorrow + day, spent: 0 }, [supplier()]),
      state(counted_today(10_000_000), [supplier()]),
      at_noon(),
    ),
  )
}

// R1. Stopped because the asset coming into the pocket is not a payment
// (a negative outflow would lower the count).
test withdraw_rejects_a_transaction_that_adds_the_asset() fail {
  withdraw(
    pay(
      supplier(),
      -10_000_000,
      state(counted_today(40_000_000), [supplier()]),
      state(counted_today(30_000_000), [supplier()]),
      at_noon(),
    ),
  )
}

// R1. Stopped because a range that crosses midnight is in two periods.
test withdraw_rejects_a_range_that_crosses_midnight() fail {
  withdraw(
    pay(
      supplier(),
      30_000_000,
      state(nothing_counted, [supplier()]),
      state(counted_today(30_000_000), [supplier()]),
      window(tomorrow - minute, tomorrow + minute),
    ),
  )
}

// R2. Stopped because the payee is not on the list.
test withdraw_rejects_a_payment_to_an_unlisted_address() fail {
  withdraw(
    pay(
      stranger(),
      30_000_000,
      state(nothing_counted, [supplier()]),
      state(counted_today(30_000_000), [supplier()]),
      at_noon(),
    ),
  )
}

// R2. Stopped because the manager cannot add a supplier.
test withdraw_rejects_a_manager_adding_a_supplier() fail {
  withdraw(
    pay(
      supplier(),
      30_000_000,
      state(nothing_counted, [supplier()]),
      state(counted_today(30_000_000), [supplier(), stranger()]),
      at_noon(),
    ),
  )
}

// R2. Stopped because the list cannot change without the owner, even to the
// payee it already holds.
test withdraw_rejects_a_manager_removing_a_supplier() fail {
  withdraw(
    pay(
      supplier(),
      30_000_000,
      state(nothing_counted, [supplier(), stranger()]),
      state(counted_today(30_000_000), [supplier()]),
      at_noon(),
    ),
  )
}

// R2. Stopped because a deposit-taking certificate is a hidden outflow.
test withdraw_rejects_a_deposit_taking_certificate() fail {
  let tx = payment(30_000_000)
  withdraw(
    Transaction {
      ..tx,
      certificates: [
        RegisterCredential {
          credential: VerificationKey(manager_key),
          deposit: Never,
        },
      ],
    },
  )
}

// R2. Stopped because tokens parked at the pocket's address without its NFT
// are not the pocket: they went to an unlisted output.
test withdraw_rejects_an_output_at_the_pockets_address_without_the_nft() fail {
  let tx = payment(20_000_000)
  withdraw(
    Transaction {
      ..tx,
      outputs: [
        pocket_output(
          pocket_value(balance - 20_000_000 - 20_000_000),
          spenders(state(counted_today(40_000_000), [supplier()])),
        ),
        key_output(supplier_key, tusd(20_000_000)),
        decoy_pocket_output(tusd(20_000_000), []),
      ],
    },
  )
}

// R3. Stopped because the brake is on.
test withdraw_rejects_a_payment_while_the_brake_is_on() fail {
  withdraw(braked(payment(30_000_000)))
}

// R3. Stopped because a pause proposed and still holding counts as on.
test withdraw_rejects_a_payment_while_a_pause_is_pending() fail {
  withdraw_with(
    2 * day,
    VerificationKey(owner_key),
    with_references(
      payment(30_000_000),
      [safe_ref(paid_until), pause_settings_input(False, Some(True))],
    ),
  )
}

test withdraw_accepts_a_payment_once_a_pending_pause_has_lapsed() {
  withdraw(
    with_references(
      payment(30_000_000),
      [safe_ref(paid_until), pause_settings_input(False, Some(True))],
    ),
  )
}

test withdraw_accepts_a_payment_while_only_a_release_is_pending() {
  withdraw(
    with_references(
      payment(30_000_000),
      [safe_ref(paid_until), pause_settings_input(False, Some(False))],
    ),
  )
}

// R3. Stopped because without the pause Settings the brake cannot be read.
test withdraw_rejects_a_payment_without_the_pause_settings() fail {
  withdraw(with_references(payment(30_000_000), [safe_ref(paid_until)]))
}

// The gate. Stopped because the subscription lapsed more than the grace ago.
test withdraw_rejects_a_payment_after_the_grace() fail {
  withdraw(lapsed(payment(30_000_000)))
}

test withdraw_accepts_a_payment_ending_on_the_last_instant_of_the_grace() {
  withdraw(
    with_references(
      payment(30_000_000),
      [
        safe_ref(noon + 5 * minute - 1 - grace),
        pause_settings_input(False, None),
      ],
    ),
  )
}

// The gate. Stopped because the payment runs one millisecond past the grace.
test withdraw_rejects_a_payment_one_instant_past_the_grace() fail {
  withdraw(
    with_references(
      payment(30_000_000),
      [
        safe_ref(noon + 5 * minute - 2 - grace),
        pause_settings_input(False, None),
      ],
    ),
  )
}

// The gate. Stopped because without the safe nobody knows if it is paid.
test withdraw_rejects_a_payment_without_the_safe() fail {
  withdraw(
    with_references(payment(30_000_000), [pause_settings_input(False, None)]),
  )
}

test withdraw_accepts_the_largest_fee() {
  let tx = payment(30_000_000)
  withdraw(Transaction { ..tx, fee: max_fee })
}

// The fee bound. Stopped because the fee is one lovelace over it.
test withdraw_rejects_a_fee_over_the_bound() fail {
  let tx = payment(30_000_000)
  withdraw(Transaction { ..tx, fee: max_fee + 1 })
}

// Stopped because a transaction that does not spend the pocket has no state
// to read.
test withdraw_rejects_a_transaction_that_does_not_spend_the_pocket() fail {
  let tx = payment(30_000_000)
  withdraw(Transaction { ..tx, inputs: [] })
}

// ---------------------------------------------------------------- the owner

/// The owner's approval releases each rule on its own. Each payment below
/// breaks one rule only. For the manager it carries the exact new count, so
/// that rule alone stops it; for the owner the count stays as it was, since
/// an approved spend is not charged.
fn manager_count(spent: Int) -> CapState {
  counted_today(spent)
}

/// Breaks only R1: over the cap.
fn over_the_cap(after: CapState) -> Transaction {
  pay(
    supplier(),
    cap + 1,
    state(nothing_counted, [supplier()]),
    state(after, [supplier()]),
    at_noon(),
  )
}

/// Breaks only R2: an unlisted payee.
fn to_a_stranger(after: CapState) -> Transaction {
  pay(
    stranger(),
    30_000_000,
    state(nothing_counted, [supplier()]),
    state(after, [supplier()]),
    at_noon(),
  )
}

fn to_the_supplier(after: CapState) -> Transaction {
  pay(
    supplier(),
    30_000_000,
    state(nothing_counted, [supplier()]),
    state(after, [supplier()]),
    at_noon(),
  )
}

// R1 alone stops the manager.
test owner_release_r1_the_manager_is_stopped() fail {
  withdraw(over_the_cap(manager_count(cap + 1)))
}

test owner_release_r1_the_owner_passes() {
  withdraw(signed_by_owner(over_the_cap(nothing_counted)))
}

// R2 alone stops the manager.
test owner_release_r2_the_manager_is_stopped() fail {
  withdraw(to_a_stranger(manager_count(30_000_000)))
}

test owner_release_r2_the_owner_passes() {
  withdraw(signed_by_owner(to_a_stranger(nothing_counted)))
}

// R3 alone stops the manager.
test owner_release_r3_the_manager_is_stopped() fail {
  withdraw(braked(to_the_supplier(manager_count(30_000_000))))
}

test owner_release_r3_the_owner_passes() {
  withdraw(signed_by_owner(braked(to_the_supplier(nothing_counted))))
}

// The gate alone stops the manager.
test owner_release_gate_the_manager_is_stopped() fail {
  withdraw(lapsed(to_the_supplier(manager_count(30_000_000))))
}

test owner_release_gate_the_owner_passes() {
  withdraw(signed_by_owner(lapsed(to_the_supplier(nothing_counted))))
}

test owner_release_all_at_once() {
  withdraw(signed_by_owner(braked(lapsed(over_the_cap(nothing_counted)))))
}

test owner_needs_neither_settings_nor_safe_nor_bounds() {
  let tx = signed_by_owner(to_a_stranger(nothing_counted))
  withdraw(
    Transaction {
      ..tx,
      reference_inputs: [],
      validity_range: interval.everything,
    },
  )
}

// Stopped because the owner's spend is not charged: the count must stay as
// it was.
test owner_rejects_a_count_changed_with_the_approval() fail {
  withdraw(
    signed_by_owner(
      pay(
        supplier(),
        30_000_000,
        state(nothing_counted, [supplier()]),
        state(counted_today(30_000_000), [supplier()]),
        at_noon(),
      ),
    ),
  )
}

test owner_adds_a_supplier() {
  withdraw(
    signed_by_owner(
      pay(
        supplier(),
        0,
        state(nothing_counted, [supplier()]),
        state(nothing_counted, [supplier(), stranger()]),
        at_noon(),
      ),
    ),
  )
}

test owner_writes_the_longest_list() {
  withdraw(
    signed_by_owner(
      pay(
        supplier(),
        0,
        state(nothing_counted, [supplier()]),
        state(nothing_counted, many_suppliers(max_suppliers)),
        at_noon(),
      ),
    ),
  )
}

// Stopped because the list is one supplier too long, even for the owner.
test owner_rejects_a_list_one_too_long() fail {
  withdraw(
    signed_by_owner(
      pay(
        supplier(),
        0,
        state(nothing_counted, [supplier()]),
        state(nothing_counted, many_suppliers(max_suppliers + 1)),
        at_noon(),
      ),
    ),
  )
}

// The fee bound. Stopped because it applies to the owner too.
test owner_rejects_a_fee_over_the_bound() fail {
  let tx = signed_by_owner(to_a_stranger(nothing_counted))
  withdraw(Transaction { ..tx, fee: max_fee + 1 })
}

test owner_script_that_was_invoked_releases() {
  let tx = to_a_stranger(nothing_counted)
  withdraw_as(
    Script(owner_script),
    Transaction {
      ..tx,
      withdrawals: [Pair(Script(owner_script), 0), Pair(Script(rules_hash), 0)],
    },
  )
}

// Stopped because the owner script was not invoked: R2 applies.
test owner_script_that_was_not_invoked_does_not_release() fail {
  withdraw_as(Script(owner_script), to_a_stranger(manager_count(30_000_000)))
}

// Stopped because a stranger's signature is not the owner's.
test owner_stranger_signature_does_not_release() fail {
  let tx = to_a_stranger(manager_count(30_000_000))
  withdraw(Transaction { ..tx, extra_signatories: [stranger_key] })
}
