//// What Kaja's subscription rules share: the state the safe keeps, the
//// prices the protocol's Settings holds, and how a transaction's stablecoin
//// flows are measured. Specified in `spec/kaja.md`.

use aiken/collection/list
use aiken/interval.{Finite, Interval}
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}

/// The safe's subscription, kept in its `spenders` map.
pub type SubState {
  /// Until when (POSIX ms) the subscription is paid. Managers can pay from
  /// pockets until this plus the grace period.
  paid_until: Int,
  /// End of the volume period being counted (exclusive); 0 before the first.
  period_end: Int,
  /// The stablecoin the safe has loaded into pockets (and other scripts) in
  /// that period, in its smallest unit.
  loaded: Int,
  /// How many volume lots have been paid in that period.
  lots_paid: Int,
}

/// The protocol's prices, the value of its Settings instance, in the
/// stablecoin's smallest unit: the base per period, and `lot_price` for every
/// `lot_size` loaded in a period.
pub type Prices {
  base: Int,
  lot_size: Int,
  lot_price: Int,
}

fn quantity(
  outputs: List<Output>,
  keep: fn(Output) -> Bool,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if keep(output) {
        total + assets.quantity_of(output.value, policy, name)
      } else {
        total
      }
    },
  )
}

/// How much of the asset leaves the safe (the UTxO with its NFT) in this
/// transaction; 0 if it gains.
pub fn safe_outflow(
  self: Transaction,
  safe: Credential,
  safe_token_name: AssetName,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  let before = sum_at_credential(
    list.map(self.inputs, fn(i) { i.output }),
    safe,
    safe_token_name,
  )
  let after = sum_at_credential(self.outputs, safe, safe_token_name)
  let flow = assets.quantity_of(before, policy, name) - assets.quantity_of(
    after,
    policy,
    name,
  )
  if flow > 0 {
    flow
  } else {
    0
  }
}

/// How much of the asset this transaction moves into script addresses other
/// than the safe's: for each such script, what its outputs hold minus what its
/// inputs held, counting only the scripts that gain. A script that loses (an
/// input of the asset from somewhere else) does not offset one that gains, so
/// money parked in another script and taken out in the same transaction that
/// loads a pocket cannot hide the load. Pockets are scripts; suppliers, the
/// owner and the protocol are keys.
pub fn net_into_other_scripts(
  self: Transaction,
  safe: Credential,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  let inputs = list.map(self.inputs, fn(i) { i.output })
  let gaining = list.foldl(
    self.outputs,
    [],
    fn(output, seen) {
      let credential = output.address.payment_credential
      when credential is {
        Script(_) ->
          if credential == safe || list.has(seen, credential) {
            seen
          } else {
            [credential, ..seen]
          }
        _ -> seen
      }
    },
  )
  list.foldl(
    gaining,
    0,
    fn(credential, total) {
      let at = fn(output: Output) {
        output.address.payment_credential == credential
      }
      let net = quantity(self.outputs, at, policy, name) - quantity(
        inputs,
        at,
        policy,
        name,
      )
      if net > 0 {
        total + net
      } else {
        total
      }
    },
  )
}

/// The end of the one period the whole validity range falls in (periods of
/// `period_length` ms starting `period_offset` past the multiples of it).
/// Fails unless both bounds are finite and the range sits in one period.
pub fn period_end_of(
  range: Interval,
  period_length: Int,
  period_offset: Int,
) -> Int {
  expect Finite(lower) = range.lower_bound.bound_type
  expect Finite(upper) = range.upper_bound.bound_type
  let first = if range.lower_bound.is_inclusive {
    lower
  } else {
    lower + 1
  }
  let last = if range.upper_bound.is_inclusive {
    upper
  } else {
    upper - 1
  }
  let period_end = ( ( first - period_offset ) / period_length + 1 ) * period_length + period_offset
  expect last < period_end
  period_end
}

/// The first instant of the validity range. Fails if it is not finite.
pub fn first_instant(range: Interval) -> Int {
  expect Finite(lower) = range.lower_bound.bound_type
  if range.lower_bound.is_inclusive {
    lower
  } else {
    lower + 1
  }
}

/// The last instant of the validity range. Fails if it is not finite.
pub fn last_instant(range: Interval) -> Int {
  expect Finite(upper) = range.upper_bound.bound_type
  if range.upper_bound.is_inclusive {
    upper
  } else {
    upper - 1
  }
}

/// How much of the asset the outputs at exactly `address` hold that name
/// `safe` in their inline datum: a payment counts for one safe only, so one
/// payment cannot settle the subscriptions of two safes spent together.
pub fn paid_for(
  self: Transaction,
  address: Address,
  safe: Data,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  quantity(
    self.outputs,
    fn(output) {
      output.address == address && output.datum == InlineDatum(safe)
    },
    policy,
    name,
  )
}
