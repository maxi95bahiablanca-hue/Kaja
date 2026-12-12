//// `scheduled_payment`: payments that make themselves on their date (rent,
//// wages, a regular supplier), without anyone holding the shop's money.
////
//// The owner locks, at this script, the stablecoin for a number of equal
//// installments, with a datum that fixes the beneficiary's exact address, the
//// amount, the first due date and the period between installments. Once an
//// installment is due, ANYONE may execute it: the transaction must pay the
//// beneficiary exactly the amount, and put the rest back here with the next
//// due date, or, after the last installment, give everything left back to
//// the owner. So a service can execute payments on time, and it cannot send
//// the money anywhere else. The owner can cancel at any time and take it all.
////
//// No parameters: one address for every shop's scheduled payments, each
//// output governed by its own datum. Specified in `spec/kaja.md`.

use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use contracts_library/authorization

pub type Schedule {
  /// Who cancels, and where whatever is left goes after the last installment.
  owner: Address,
  /// Who is paid: this exact address (payment and stake parts).
  beneficiary: Address,
  asset_policy: PolicyId,
  asset_name: AssetName,
  /// Each installment, in the asset's smallest unit; positive.
  amount: Int,
  /// When the next installment may be paid (POSIX ms).
  due: Int,
  /// Between installments (ms); positive when more than one is left.
  every: Int,
  /// Installments left, this one included; at least 1.
  remaining: Int,
  /// The ADA (lovelace) each installment may take from what waits here: the
  /// minimum ADA of the beneficiary's output and the executor's fee, set
  /// aside by the owner. Whoever executes is then never out of pocket, and
  /// a schedule cannot drain an executor's ADA. At least 0.
  ada_each: Int,
}

pub type Action {
  /// Pay the installment that is due. Anyone may.
  Execute
  /// Take everything back. The owner only.
  Cancel
}

validator scheduled_payment {
  spend(
    datum: Option<Schedule>,
    action: Action,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(s) = datum
    expect Some(own_input) = transaction.find_input(self.inputs, own_ref)
    let own_address = own_input.output.address
    when action is {
      Cancel ->
        authorization.is_authorized(
          s.owner.payment_credential,
          self.extra_signatories,
          self.withdrawals,
        )
      Execute -> {
        // One scheduled output per transaction: an installment paid to the
        // beneficiary can never count for two schedules at once.
        let own_inputs = list.count(
          self.inputs,
          fn(i) {
            i.output.address.payment_credential == own_address.payment_credential
          },
        )
        expect Finite(now) = self.validity_range.lower_bound.bound_type
        let held = assets.quantity_of(
          own_input.output.value,
          s.asset_policy,
          s.asset_name,
        )
        // Only what names this schedule's own output counts: a payment for
        // another schedule (of this version or another) cannot count here.
        let tag: Data = own_ref
        let paid = list.foldl(
          self.outputs,
          0,
          fn(o, total) {
            if o.address == s.beneficiary && o.datum == InlineDatum(tag) {
              total + assets.quantity_of(o.value, s.asset_policy, s.asset_name)
            } else {
              total
            }
          },
        )
        and {
          (own_inputs == 1)?,
          (s.beneficiary != own_address)?,
          (s.beneficiary != s.owner)?,
          (s.amount > 0)?,
          (s.ada_each >= 0)?,
          (s.remaining >= 1)?,
          (now >= s.due)?,
          (held >= s.amount)?,
          (paid >= s.amount)?,
          if s.remaining == 1 {
            // The last installment: everything left goes back to the owner.
            gives_back(self.outputs, s.owner, own_input.output, s, tag)
          } else {
            continues(self.outputs, own_address, own_input.output, s)
          }?,
        }
      }
    }
  }

  else(_) {
    fail
  }
}

/// Everything the schedule held but the installment's asset and ADA: its
/// other tokens must stay, or come back, whole.
fn other_tokens(input: Output, s: Schedule) {
  assets.without_lovelace(input.value)
    |> assets.add(
        s.asset_policy,
        s.asset_name,
        -assets.quantity_of(input.value, s.asset_policy, s.asset_name),
      )
}

/// The rest stays here: one output at this address with at least the ADA
/// (less `ada_each`), the rest of the asset and every other token it held,
/// and the same datum but for the next due date and one installment less.
fn continues(
  outputs: List<Output>,
  own_address: Address,
  input: Output,
  s: Schedule,
) -> Bool {
  expect [next] = list.filter(outputs, fn(o) { o.address == own_address })
  expect InlineDatum(raw) = next.datum
  expect after: Schedule = raw
  and {
    (s.every > 0)?,
    (after == Schedule { ..s, due: s.due + s.every, remaining: s.remaining - 1 })?,
    (assets.lovelace_of(next.value) >= assets.lovelace_of(input.value) - s.ada_each)?,
    (assets.quantity_of(next.value, s.asset_policy, s.asset_name) >= assets.quantity_of(
      input.value,
      s.asset_policy,
      s.asset_name,
    ) - s.amount)?,
    holds_all(next.value, other_tokens(input, s))?,
  }
}

/// Whether `value` holds at least every token of `wanted`.
fn holds_all(value, wanted) -> Bool {
  list.all(
    assets.flatten(wanted),
    fn(t) {
      let (policy, name, quantity) = t
      assets.quantity_of(value, policy, name) >= quantity
    },
  )
}

/// After the last installment, the owner's exact address gets back, in
/// outputs that name this schedule's own output, at least the ADA (less
/// `ada_each`), the rest of the asset, and every other token it held.
fn gives_back(
  outputs: List<Output>,
  owner: Address,
  input: Output,
  s: Schedule,
  tag: Data,
) -> Bool {
  let to_owner = list.filter(
    outputs,
    fn(o) { o.address == owner && o.datum == InlineDatum(tag) },
  )
  let back = list.foldl(
    to_owner,
    assets.zero,
    fn(o, t) { assets.merge(t, o.value) },
  )
  and {
    (assets.lovelace_of(back) >= assets.lovelace_of(input.value) - s.ada_each)?,
    (assets.quantity_of(back, s.asset_policy, s.asset_name) >= assets.quantity_of(
      input.value,
      s.asset_policy,
      s.asset_name,
    ) - s.amount)?,
    holds_all(back, other_tokens(input, s))?,
  }
}
