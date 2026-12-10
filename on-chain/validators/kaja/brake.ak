//// Kaja rule R3, `brake`: the owner's panic brake for a pocket.
////
//// A pocket is a contracts-library smart wallet. This is one of its delegated
//// withdraw-0 spender scripts: it runs on every `Spend` of the pocket and
//// refuses the spend while the shop is paused, unless the owner approves the
//// transaction. The pause flag lives in a contracts-library Settings UTxO that
//// only its administrator can change, read here as a reference input.
////
//// Stateless: the rule's own entry in the pocket's `spenders` map is the
//// canonical marker `0` and must stay `0`. Specified in `spec/kaja.md`.

use aiken/interval
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/smart_wallet/withdrawal
use protocol_settings.{ProtocolSettings}

/// - `wallet` / `wallet_token_name`: the pocket this instance guards (its
///   payment credential and the asset name of its NFT).
/// - `pause_settings_policy` / `pause_settings_token_name`: the NFT of the
///   Settings instance that holds the pause flag.
/// - `pending_pause_ttl`: how long (ms) a proposed pause keeps holding the
///   pocket past the time it became applicable, if nobody applies it.
/// - `owner`: the credential whose approval lifts the brake. A key approves by
///   signing; a script approves by being invoked as a withdrawal.
validator brake(
  wallet: Credential,
  wallet_token_name: AssetName,
  pause_settings_policy: PolicyId,
  pause_settings_token_name: AssetName,
  pending_pause_ttl: Int,
  owner: Credential,
) {
  /// Registration validates the parameters and the initial `0` marker.
  /// Unregistration is accepted only when the rule is leaving the pocket, so
  /// nobody can deregister it out of band and freeze the pocket for good.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) {
        pending_pause_ttl > 0 && withdrawal.stateless_data_valid(data)
      },
    )
  }

  /// The marker stays `0` on both pocket legs whoever signs. The owner's
  /// approval is checked first, so the owner never depends on the Settings
  /// UTxO being available; anyone else needs it present and not paused.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(tx) {
        authorization.is_authorized(owner, tx.extra_signatories, tx.withdrawals) || !paused(
          tx,
          pause_settings_policy,
          pause_settings_token_name,
          pending_pause_ttl,
        )
      },
    )
  }

  else(_) {
    fail
  }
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
fn paused(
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
