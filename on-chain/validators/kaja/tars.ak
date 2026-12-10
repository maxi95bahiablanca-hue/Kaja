//// `tars`: a TEST Argentine-peso token for devnet and preprod. It has no value.
////
//// A faucet, so that anyone can try Kaja with nothing but test ADA: whoever
//// builds the transaction may mint up to `max_mint` tARS in it, and may burn
//// any amount. It is not part of the product. The Kaja rules take the asset
//// they work with as a parameter and never ask who minted it; on mainnet a
//// shop configures an existing peso stablecoin instead. Specified in
//// `spec/kaja.md`.

use aiken/collection/dict
use cardano/assets.{PolicyId}
use cardano/transaction.{Transaction}

pub const token_name = "tARS"

/// The most one transaction may mint: 20,000,000 tARS, at 6 decimals.
pub const max_mint = 20_000_000_000_000

validator tars {
  /// The transaction mints or burns this one asset name and nothing else under
  /// the policy; a mint is at most `max_mint`.
  mint(_redeemer: Data, policy_id: PolicyId, self: Transaction) {
    expect [Pair(name, quantity)] = self.mint
      |> assets.tokens(policy_id)
      |> dict.to_pairs()
    and {
      (name == token_name)?,
      (quantity <= max_mint)?,
    }
  }

  else(_) {
    fail
  }
}
