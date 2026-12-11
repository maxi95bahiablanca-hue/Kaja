//// Kaja rule R1, `daily_cap_token`: a cap per period on one asset leaving a
//// pocket.
////
//// A pocket is a contracts-library smart wallet. This is one of its delegated
//// withdraw-0 spender scripts: it runs on every `Spend` of the pocket, counts
//// how much of one asset the spend takes out, and refuses it once the period's
//// total would exceed the cap, unless the owner approves the transaction.
////
//// The asset is a parameter and can be any native token, or ADA. The library's
//// spending limits count lovelace only; a shop's money is a stablecoin, so this
//// rule counts the token itself.
////
//// Stateful: the rule's entry in the pocket's `spenders` map is a `CapState`.
//// Specified in `spec/kaja.md`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/withdrawal
use kaja/rules.{net_outflow, period_end_of}

/// What the rule remembers between spends.
pub type CapState {
  /// End of the period being counted, in POSIX milliseconds (exclusive). `0`
  /// until the first counted spend.
  period_end: Int,
  /// How much of the asset counted spends have taken out in that period.
  spent: Int,
}

/// - `wallet` / `wallet_token_name`: the pocket this instance guards (its
///   payment credential and the asset name of its NFT).
/// - `asset_policy` / `asset_name`: the asset being capped.
/// - `cap`: the most of it that may leave the pocket in one period.
/// - `period_length` / `period_offset`: periods are the consecutive
///   `period_length`-millisecond windows starting at `period_offset` past the
///   multiples of `period_length` in POSIX time. A day cut at midnight UTC-3
///   is `86_400_000` and `10_800_000`.
/// - `owner`: the credential whose approval lifts the cap. A key approves by
///   signing; a script approves by being invoked as a withdrawal.
validator daily_cap_token(
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
  cap: Int,
  period_length: Int,
  period_offset: Int,
  owner: Credential,
) {
  /// Registration validates the parameters and the initial state: nothing
  /// counted yet. An offset inside the period also makes the period's length
  /// positive. Unregistration is accepted only when the rule is leaving the
  /// pocket, so nobody can deregister it out of band and freeze the pocket.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) {
        expect state: CapState = data
        and {
          (cap >= 0)?,
          (period_offset >= 0)?,
          (period_offset < period_length)?,
          (state == CapState { period_end: 0, spent: 0 })?,
        }
      },
    )
  }

  /// Both states are read before anything else, so the bookkeeping is checked
  /// whoever signs. With the owner's approval the spend is not counted and the
  /// state must not change. Without it, the spend is charged to the period the
  /// transaction runs in and the output state must be exactly the new count.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    expect current: CapState = withdrawal.own_withdrawal_data_in(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect next: CapState = withdrawal.own_withdrawal_data(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    if authorization.is_authorized(
      owner,
      self.extra_signatories,
      self.withdrawals,
    ) {
      (next == current)?
    } else {
      let period_end = period_end_of(
        self.validity_range,
        period_length,
        period_offset,
      )
      let leaving = net_outflow(
        self,
        wallet,
        wallet_token_name,
        asset_policy,
        asset_name,
      )
      let spent = if period_end == current.period_end {
        current.spent + leaving
      } else {
        leaving
      }
      and {
        (period_end >= current.period_end)?,
        (leaving >= 0)?,
        (spent <= cap)?,
        (next == CapState { period_end, spent })?,
      }
    }
  }

  else(_) {
    fail
  }
}

/// The end of the period that contains `time` (kept here for the tests that
/// import it; the logic lives in `kaja/rules`).
pub fn period_end_at(time: Int, period_length: Int, period_offset: Int) -> Int {
  rules.period_end_at(time, period_length, period_offset)
}
