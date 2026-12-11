//// Kaja's subscription gate, `subscription_gate`: a rule on every pocket.
////
//// A manager can pay from a pocket only while the shop's subscription is
//// paid, or within the grace period after it lapses. The rule reads "paid
//// until" from the shop's safe, as a reference input identified by the safe's
//// NFT, and needs the transaction to end by then plus the grace period. The
//// owner's approval lifts it: the owner can always move the shop's money.
////
//// Stateless: the rule's entry in the pocket's `spenders` map is `0`.
//// Specified in `spec/kaja.md`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/withdrawal
use kaja/billing.{last_instant}
use kaja/rules.{paid_until}

/// - `wallet` / `wallet_token_name`: the pocket.
/// - `safe_hash` / `safe_token_name`: the shop's safe (its script hash, which
///   is also its NFT's policy, and the NFT's name).
/// - `subscription_hash`: the safe's `subscription` rule, whose entry in the
///   safe's datum holds "paid until".
/// - `grace`: how long (ms) managers can still pay after "paid until".
/// - `owner`: whose approval lifts the gate.
validator subscription_gate(
  wallet: Credential,
  wallet_token_name: AssetName,
  safe_hash: PolicyId,
  safe_token_name: AssetName,
  subscription_hash: PolicyId,
  grace: Int,
  owner: Credential,
) {
  /// Registration validates the grace period and the `0` marker.
  /// Unregistration only when the rule leaves the pocket.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) { grace >= 0 && withdrawal.stateless_data_valid(data) },
    )
  }

  /// The marker stays `0`; the owner passes; anyone else needs the
  /// transaction to end by "paid until" plus the grace period.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(tx) {
        authorization.is_authorized(owner, tx.extra_signatories, tx.withdrawals) || {
          let state = paid_until(
            tx,
            safe_hash,
            safe_token_name,
            subscription_hash,
          )
          last_instant(tx.validity_range) <= state.paid_until + grace
        }
      },
    )
  }

  else(_) {
    fail
  }
}
