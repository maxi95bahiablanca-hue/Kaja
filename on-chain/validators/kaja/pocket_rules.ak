//// `pocket_rules`: every rule of a pocket in one delegated spender script.
////
//// It checks, in one run, what the pocket's five separate rules check:
//// the library's `fee_cap`, `daily_cap_token` (R1), `suppliers_only` (R2),
//// `brake` (R3) and `subscription_gate`. One script instead of five: the
//// pocket's datum is read once, and a payment carries one reference script,
//// one withdrawal and one redeemer instead of five.
////
//// Its state in the pocket's `spenders` map is a `PocketState`: the day's
//// count (R1) and the supplier list (R2).
////
//// The owner's approval (their key, or their script's withdrawal) releases
//// R1, R2, R3 and the gate exactly as it releases each separate rule: the
//// count does not change and is not charged, the list may change (up to
//// `max_suppliers` addresses), and the brake and the subscription do not
//// apply. The fee bound applies whoever signs, as `fee_cap` does.
////
//// Parameters, as in the separate rules:
//// - `wallet` / `wallet_token_name`: the pocket.
//// - `asset_policy` / `asset_name`, `cap`, `period_length`, `period_offset`: R1.
//// - `pause_settings_policy` / `pause_settings_token_name`,
////   `pending_pause_ttl`: R3.
//// - `safe_hash` / `safe_token_name`, `subscription_hash`, `grace`: the gate.
//// - `max_fee`: the fee bound, in lovelace.
//// - `owner`: who approves.
////
//// Specified in `spec/kaja.md`.

use aiken/collection/list
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal
use contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic.{
  no_hidden_outflows,
}
use kaja/billing.{last_instant}
use kaja/daily_cap_token.{CapState}
use kaja/rules.{
  net_outflow, only_outside_funds_leave_unlisted, paid_until, paused,
  period_end_of,
}
use kaja/suppliers_only.{max_suppliers}

/// The pocket's mutable state: R1's count and R2's supplier list.
pub type PocketState {
  cap: CapState,
  suppliers: List<Address>,
}

validator pocket_rules(
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
  cap: Int,
  period_length: Int,
  period_offset: Int,
  pause_settings_policy: PolicyId,
  pause_settings_token_name: AssetName,
  pending_pause_ttl: Int,
  safe_hash: PolicyId,
  safe_token_name: AssetName,
  subscription_hash: PolicyId,
  grace: Int,
  max_fee: Int,
  owner: Credential,
) {
  /// Registration validates every parameter and the initial state: nothing
  /// counted yet, and a list not too long. It also requires the pocket to hold
  /// none of the asset when the script is registered (the pocket is created
  /// empty): money reaches a pocket only by a deposit, which
  /// `deposit_from_safe` limits to the safe, where the subscription counts it.
  /// Unregistration only when the rule is leaving the pocket.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) {
        expect state: PocketState = data
        and {
          (cap >= 0)?,
          (period_offset >= 0)?,
          (period_offset < period_length)?,
          (pending_pause_ttl > 0)?,
          (grace >= 0)?,
          (max_fee > 0)?,
          (state.cap == CapState { period_end: 0, spent: 0 })?,
          (list.length(state.suppliers) <= max_suppliers)?,
          (assets.quantity_of(
            sum_at_credential(self.outputs, wallet, wallet_token_name),
            asset_policy,
            asset_name,
          ) == 0)?,
        }
      },
    )
  }

  /// Both states are read first, so they are checked whoever signs. The fee
  /// bound always applies. With the owner's approval, the count stays as it
  /// is and the list only has to be short enough. Without it: the list does
  /// not change, the pocket's value reaches only listed suppliers (or the
  /// fee), the brake is not on, the subscription is paid (plus grace), and the
  /// spend is charged to the period the transaction runs in, within the cap.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    expect current: PocketState = withdrawal.own_withdrawal_data_in(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect next: PocketState = withdrawal.own_withdrawal_data(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    and {
      (self.fee <= max_fee)?,
      if authorization.is_authorized(
        owner,
        self.extra_signatories,
        self.withdrawals,
      ) {
        and {
          (next.cap == current.cap)?,
          (list.length(next.suppliers) <= max_suppliers)?,
        }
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
        let spent = if period_end == current.cap.period_end {
          current.cap.spent + leaving
        } else {
          leaving
        }
        and {
          // R2
          (next.suppliers == current.suppliers)?,
          no_hidden_outflows(self)?,
          only_outside_funds_leave_unlisted(
            self,
            wallet,
            wallet_token_name,
            current.suppliers,
          )?,
          // R3
          !paused(
            self,
            pause_settings_policy,
            pause_settings_token_name,
            pending_pause_ttl,
          )?,
          // The gate
          (last_instant(self.validity_range) <= paid_until(
            self,
            safe_hash,
            safe_token_name,
            subscription_hash,
          ).paid_until + grace)?,
          // R1
          (period_end >= current.cap.period_end)?,
          (leaving >= 0)?,
          (spent <= cap)?,
          (next.cap == CapState { period_end, spent })?,
        }
      },
    }
  }

  else(_) {
    fail
  }
}
