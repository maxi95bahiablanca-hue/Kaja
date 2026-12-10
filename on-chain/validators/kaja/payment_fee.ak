//// Kaja rule R5, `payment_fee`: the protocol's fee on payments out of a
//// pocket.
////
//// A pocket is a contracts-library smart wallet. This is one of its delegated
//// withdraw-0 spender scripts: it runs on every `Spend` of the pocket, whoever
//// signs, the owner included.
////
//// Every unit of the stablecoin that leaves the pocket, other than to settle
//// the fee itself, adds `rate` parts per million of it to what the pocket
//// owes. The debt is kept exactly, in millionths of the asset's smallest
//// unit, so nothing is rounded payment by payment. Once it reaches
//// `threshold`, the spend that crosses it must also settle it: it pays the
//// protocol's address, fixed in the parameters, until less than `threshold`
//// is owed.
////
//// The rate is read from a contracts-library Settings instance, so a change
//// is proposed and visible before it applies, and it can never exceed
//// `max_rate`, fixed in the parameters.
////
//// Stateful: the rule's entry in the pocket's `spenders` map is a `FeeState`.
//// Specified in `spec/kaja.md`.

use aiken/collection/list
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal

/// The rate's unit: parts per million.
pub const per_million = 1_000_000

/// What the pocket owes the protocol and has not settled yet, in millionths
/// of a unit of the asset.
pub type FeeState {
  owed: Int,
}

/// - `wallet` / `wallet_token_name`: the pocket this instance guards.
/// - `asset_policy` / `asset_name`: the stablecoin the fee is charged on and
///   paid in.
/// - `rate_settings_policy` / `rate_settings_token_name`: the NFT of the
///   Settings instance whose value is the rate, in parts per million.
/// - `max_rate`: the highest rate the rule accepts, whatever the Settings say.
/// - `threshold`: how much the pocket may owe, in the asset's smallest unit,
///   before a spend must settle. Positive.
/// - `protocol`: where the fee is paid.
validator payment_fee(
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
  rate_settings_policy: PolicyId,
  rate_settings_token_name: AssetName,
  max_rate: Int,
  threshold: Int,
  protocol: Address,
) {
  /// Registration validates the parameters and that nothing is owed yet.
  /// Unregistration is accepted only when the rule is leaving the pocket.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) {
        expect state: FeeState = data
        and {
          (max_rate >= 0)?,
          (max_rate <= per_million)?,
          (threshold > 0)?,
          (state == FeeState { owed: 0 })?,
        }
      },
    )
  }

  /// The same for every signer. `charged` is what leaves the pocket minus what
  /// settles the fee; the new debt is the old one plus `charged × rate`, minus
  /// what is settled. The debt never goes below zero, and after the spend it
  /// is below the threshold.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    expect current: FeeState = withdrawal.own_withdrawal_data_in(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect next: FeeState = withdrawal.own_withdrawal_data(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect rate: Int = get_settings_datum(
      self,
      rate_settings_policy,
      rate_settings_token_name,
    ).current
    let leaving = net_outflow(
      self,
      wallet,
      wallet_token_name,
      asset_policy,
      asset_name,
    )
    let settled = paid_to(self, protocol, asset_policy, asset_name)
    let owed = current.owed + ( leaving - settled ) * rate - settled * per_million
    and {
      (rate >= 0)?,
      (rate <= max_rate)?,
      (settled <= leaving)?,
      (owed >= 0)?,
      (owed < threshold * per_million)?,
      (next == FeeState { owed })?,
    }
  }

  else(_) {
    fail
  }
}

/// How much of the asset leaves the pocket: what the NFT-bearing pocket input
/// holds minus what the NFT-bearing pocket output holds.
fn net_outflow(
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

/// How much of the asset the outputs at exactly `protocol` hold.
fn paid_to(
  self: Transaction,
  protocol: Address,
  asset_policy: PolicyId,
  asset_name: AssetName,
) -> Int {
  list.foldl(
    self.outputs,
    0,
    fn(output, total) {
      if output.address == protocol {
        total + assets.quantity_of(output.value, asset_policy, asset_name)
      } else {
        total
      }
    },
  )
}
