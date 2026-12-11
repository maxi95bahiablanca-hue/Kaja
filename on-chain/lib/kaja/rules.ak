//// The checks Kaja's pocket rules share: the separate rules (`daily_cap_token`,
//// `suppliers_only`, `brake`, `subscription_gate`) and `pocket_rules`, which
//// runs all of them as one script. Specified in `spec/kaja.md`.

use aiken/collection/list
use aiken/collection/pairs
use aiken/interval.{Finite, Interval}
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/types.{WalletDatum}
use kaja/billing.{SubState}
use protocol_settings.{ProtocolSettings}

/// The end of the period that contains `time`: the first period boundary
/// strictly after it.
pub fn period_end_at(time: Int, period_length: Int, period_offset: Int) -> Int {
  ( ( time - period_offset ) / period_length + 1 ) * period_length + period_offset
}

/// The end of the one period the whole validity range falls in. The ledger
/// only accepts a transaction inside its validity range, so that period is the
/// one the transaction actually runs in: a spend cannot be charged to
/// yesterday's budget or to tomorrow's.
///
/// Fails unless both bounds are finite and the first and last instants of the
/// range are in the same period.
pub fn period_end_of(
  validity_range: Interval,
  period_length: Int,
  period_offset: Int,
) -> Int {
  expect Finite(lower) = validity_range.lower_bound.bound_type
  expect Finite(upper) = validity_range.upper_bound.bound_type
  let first = if validity_range.lower_bound.is_inclusive {
    lower
  } else {
    lower + 1
  }
  let last = if validity_range.upper_bound.is_inclusive {
    upper
  } else {
    upper - 1
  }
  let period_end = period_end_at(first, period_length, period_offset)
  expect last < period_end
  period_end
}

/// How much of the asset leaves the pocket in this transaction: what the
/// NFT-bearing pocket input holds minus what the NFT-bearing pocket output
/// holds. Where it goes does not matter: a payment, a burn, or an output at the
/// pocket's address without the NFT all count as leaving.
pub fn net_outflow(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
) -> Int {
  let before = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let after = sum_at_credential(self.outputs, wallet, wallet_token_name)
  assets.quantity_of(before, asset_policy, asset_name) - assets.quantity_of(
    after,
    asset_policy,
    asset_name,
  )
}

/// Whether the shop is paused for this transaction.
///
/// - The Settings value in force says so: paused until a release is applied.
/// - Or a pause is proposed and not applied yet: the brake holds from the
///   proposal on, without waiting for the Settings apply step. That hold is
///   temporary. It lapses `pending_pause_ttl` after the proposal became
///   applicable (`next_apply`), so a proposal nobody applies cannot hold the
///   pocket forever. A transaction proves the hold has lapsed with its
///   validity range: the lower bound must be past the deadline, and the ledger
///   only accepts a lower bound that is not in the future.
///
/// A proposed release never counts: releasing takes a full propose and apply.
///
/// Fails when no reference input carries the Settings NFT, or when a value in
/// its datum is not a `ProtocolSettings`.
pub fn paused(
  self: Transaction,
  pause_settings_policy: PolicyId,
  pause_settings_token_name: AssetName,
  pending_pause_ttl: Int,
) -> Bool {
  let settings = get_settings_datum(
    self,
    pause_settings_policy,
    pause_settings_token_name,
  )
  expect current: ProtocolSettings = settings.current
  current.pause_protocol || when settings.next is {
    None -> False
    Some(proposed) -> {
      expect next: ProtocolSettings = proposed
      if next.pause_protocol {
        expect Some(next_apply) = settings.next_apply
        !interval.is_entirely_after(
          self.validity_range,
          next_apply + pending_pause_ttl,
        )
      } else {
        False
      }
    }
  }
}

/// For every asset: what goes to outputs that are neither the pocket nor a
/// listed supplier, plus what is burned, is at most what the key-locked inputs
/// bring in.
///
/// Why this protects the pocket: whatever the pocket loses goes to the pocket
/// output, a supplier, an unlisted output, a burn, or the fee. Unlisted
/// outputs and burns are paid for by key-locked inputs first, so the pocket's
/// own value can only reach a supplier or the fee. Script-locked inputs do not
/// count as outside funds: two pockets spent together cannot each claim the
/// other's value. Minting does not count either.
pub fn only_outside_funds_leave_unlisted(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  suppliers: List<Address>,
) -> Bool {
  expect Script(wallet_hash) = wallet
  let unlisted = list.foldl(
    self.outputs,
    assets.zero,
    fn(output: Output, total: Assets) {
      if or {
        and {
          output.address.payment_credential == wallet,
          assets.has_nft(output.value, wallet_hash, wallet_token_name),
        },
        list.has(suppliers, output.address),
      } {
        total
      } else {
        assets.merge(total, output.value)
      }
    },
  )
  let leaving = assets.reduce(
    self.mint,
    unlisted,
    fn(policy, name, quantity, total) {
      if quantity < 0 {
        assets.add(total, policy, name, -quantity)
      } else {
        total
      }
    },
  )
  let outside = list.foldl(
    self.inputs,
    assets.zero,
    fn(input, total) {
      when input.output.address.payment_credential is {
        VerificationKey(_) -> assets.merge(total, input.output.value)
        Script(_) -> total
      }
    },
  )
  list.all(
    assets.flatten(leaving),
    fn(asset) {
      let (policy, name, quantity) = asset
      quantity <= assets.quantity_of(outside, policy, name)
    },
  )
}

/// The safe's subscription state, from the reference input that carries the
/// safe's NFT at the safe's address. Fails without it.
pub fn paid_until(
  self: Transaction,
  safe_hash: PolicyId,
  safe_token_name: AssetName,
  subscription_hash: PolicyId,
) -> SubState {
  expect Some(safe) = list.find(
    self.reference_inputs,
    fn(input) {
      input.output.address.payment_credential == Script(safe_hash) && assets.has_nft(
        input.output.value,
        safe_hash,
        safe_token_name,
      )
    },
  )
  expect InlineDatum(raw) = safe.output.datum
  expect datum: WalletDatum = raw
  expect Some(data) = pairs.get_first(datum.spenders, subscription_hash)
  expect state: SubState = data
  state
}
