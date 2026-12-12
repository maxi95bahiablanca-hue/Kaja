//// Kaja's subscription, `subscription`: a rule on the shop's safe.
////
//// The safe keeps "paid until" and the stablecoin it has loaded into pockets
//// in the current volume period. On every spend of the safe the rule counts
//// what the transaction loads into pockets (any script other than the safe),
//// and the spend must pay the protocol, at its fixed address, exactly the
//// lots that loading completes, plus the base for any periods it extends
//// "paid until" by. Prices come from the protocol's Settings, never above the
//// ceilings fixed here. The owner's approval does not lift it: the owner is
//// the one who pays. Pockets check "paid until" with `subscription_gate`.
////
//// Stateful: the rule's entry in the safe's `spenders` map is a `SubState`.
//// Specified in `spec/kaja.md`.

use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/smart_wallet/withdrawal
use kaja/billing.{
  Prices, SubState, first_instant, net_into_other_scripts, paid_for,
  period_end_of, safe_outflow,
}

/// - `wallet` / `wallet_token_name`: the safe.
/// - `asset_policy` / `asset_name`: the stablecoin, in which the shop pays.
/// - `price_settings_policy` / `price_settings_token_name`: the NFT of the
///   protocol's Settings instance whose value is `Prices`.
/// - `max_base`, `max_lot_price`: the highest prices the rule accepts.
///   `min_lot_size`: the smallest lot it accepts (smaller lots cost more).
/// - `period_length` / `period_offset`: the length of a paid period and of a
///   volume period (30 days), and where volume periods start.
/// - `protocol`: where the subscription is paid.
validator subscription(
  wallet: Credential,
  wallet_token_name: AssetName,
  asset_policy: PolicyId,
  asset_name: AssetName,
  price_settings_policy: PolicyId,
  price_settings_token_name: AssetName,
  max_base: Int,
  max_lot_price: Int,
  min_lot_size: Int,
  period_length: Int,
  period_offset: Int,
  protocol: Address,
) {
  /// Registration validates the parameters and the initial state: the first
  /// period is free (paid until at most one period after the transaction's
  /// start), and nothing is counted yet. Only when the safe is created (its
  /// token is minted in the same transaction): a rule removed and added back
  /// later would otherwise start another free period with nothing counted.
  /// Unregistration only when the rule leaves.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) {
        expect state: SubState = data
        expect Script(safe_hash) = wallet
        and {
          (assets.quantity_of(self.mint, safe_hash, wallet_token_name) == 1)?,
          (max_base >= 0)?,
          (max_lot_price >= 0)?,
          (min_lot_size > 0)?,
          (period_offset >= 0)?,
          (period_offset < period_length)?,
          (state.paid_until <= first_instant(self.validity_range) + period_length)?,
          (state.period_end == 0)?,
          (state.loaded == 0)?,
          (state.lots_paid == 0)?,
        }
      },
    )
  }

  /// Every spend of the safe: count the loading, charge the completed lots,
  /// and the base for every period "paid until" moves forward by.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    // What a payment to the protocol names to count for this safe: its script hash.
    expect Script(safe_hash) = wallet
    let safe_tag: Data = safe_hash
    expect current: SubState = withdrawal.own_withdrawal_data_in(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect next: SubState = withdrawal.own_withdrawal_data(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect prices: Prices = get_settings_datum(
      self,
      price_settings_policy,
      price_settings_token_name,
    ).current
    let period_end = period_end_of(
      self.validity_range,
      period_length,
      period_offset,
    )
    let now = first_instant(self.validity_range)
    let (loaded, lots_paid) = if period_end == current.period_end {
      (current.loaded, current.lots_paid)
    } else {
      (0, 0)
    }
    let counted = {
      let out = safe_outflow(
        self,
        wallet,
        wallet_token_name,
        asset_policy,
        asset_name,
      )
      let into = net_into_other_scripts(self, wallet, asset_policy, asset_name)
      if into < out {
        if into > 0 {
          into
        } else {
          0
        }
      } else {
        out
      }
    }
    let loaded = loaded + counted
    let lots = loaded / prices.lot_size
    let new_lots = if lots > lots_paid {
      lots - lots_paid
    } else {
      0
    }
    let start = if current.paid_until > now {
      current.paid_until
    } else {
      now
    }
    let periods = if next.paid_until == current.paid_until {
      0
    } else {
      expect next.paid_until > start
      expect ( next.paid_until - start ) % period_length == 0
      ( next.paid_until - start ) / period_length
    }
    and {
      (prices.base >= 0)?,
      (prices.base <= max_base)?,
      (prices.lot_price >= 0)?,
      (prices.lot_price <= max_lot_price)?,
      (prices.lot_size >= min_lot_size)?,
      (period_end >= current.period_end)?,
      // Only what is paid naming this safe counts (see `paid_for`).
      (paid_for(self, protocol, safe_tag, asset_policy, asset_name) == periods * prices.base + new_lots * prices.lot_price)?,
      (next == SubState {
        paid_until: next.paid_until,
        period_end,
        loaded,
        lots_paid: lots_paid + new_lots,
      })?,
    }
  }

  else(_) {
    fail
  }
}
