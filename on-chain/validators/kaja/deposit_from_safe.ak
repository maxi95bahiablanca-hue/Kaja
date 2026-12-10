//// Kaja's pocket depositor, `deposit_from_safe`: the stablecoin enters a
//// pocket only out of the shop's safe.
////
//// The subscription's volume is what the safe loads into pockets. So a
//// deposit that adds the stablecoin to a pocket must spend the shop's safe,
//// and the safe must give at least as much as the transaction moves into
//// all scripts other than itself: nobody can fill a pocket from outside, or
//// make the safe pay for part of it and the rest come from elsewhere. A
//// deposit of ADA alone, for minimum UTxO values, is free.
////
//// Stateless: the rule's entry in the pocket's `depositors` map is `0`.
//// Specified in `spec/kaja.md`.

use aiken/collection/list
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal
use kaja/billing.{net_into_other_scripts, safe_outflow}

/// - `wallet` / `wallet_token_name`: the pocket.
/// - `safe_hash` / `safe_token_name`: the shop's safe.
/// - `asset_policy` / `asset_name`: the stablecoin.
validator deposit_from_safe(
  wallet: Credential,
  wallet_token_name: AssetName,
  safe_hash: PolicyId,
  safe_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Depositor,
      withdrawal.stateless_data_valid,
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Depositor,
      fn(tx) {
        let before = sum_at_credential(
          list.map(tx.inputs, fn(i) { i.output }),
          wallet,
          wallet_token_name,
        )
        let after = sum_at_credential(tx.outputs, wallet, wallet_token_name)
        let added = assets.quantity_of(after, asset_policy, asset_name) - assets.quantity_of(
          before,
          asset_policy,
          asset_name,
        )
        let safe = Script(safe_hash)
        added <= 0 || and {
          list.any(
            tx.inputs,
            fn(i) {
              i.output.address.payment_credential == safe && assets.has_nft(
                i.output.value,
                safe_hash,
                safe_token_name,
              )
            },
          )?,
          (safe_outflow(tx, safe, safe_token_name, asset_policy, asset_name) >= net_into_other_scripts(
            tx,
            safe,
            asset_policy,
            asset_name,
          ))?,
        }
      },
    )
  }

  else(_) {
    fail
  }
}
