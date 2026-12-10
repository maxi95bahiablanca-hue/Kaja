//// Kaja rule R2, `suppliers_only`: what leaves a pocket goes to a listed
//// supplier.
////
//// A pocket is a contracts-library smart wallet. This is one of its delegated
//// withdraw-0 spender scripts: it runs on every `Spend` of the pocket.
////
//// The library's recipient allow-lists require every output outside the
//// wallet to be listed, including the change of whoever pays the fee, so the
//// manager's own address would have to be listed, and then the manager could
//// pay the pocket's funds to it. This rule counts value instead of outputs:
//// for every asset, what goes to unlisted addresses (or is burned) must have
//// been brought in by key-locked inputs. The manager can pay the fee from a
//// personal UTxO and take the change back; the pocket's own value can only
//// reach a listed supplier, the pocket itself, or the fee.
////
//// Stateful: the rule's entry in the pocket's `spenders` map is the list of
//// supplier addresses, which the owner rewrites with one transaction.
//// Specified in `spec/kaja.md`.

use aiken/collection/list
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets}
use cardano/certificate.{Certificate}
use cardano/transaction.{Output, Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/withdrawal
use contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic.{
  no_hidden_outflows,
}

/// The most suppliers a pocket lists. The list is copied into every pocket
/// UTxO and walked on every spend, so it stays short.
pub const max_suppliers = 20

/// - `wallet` / `wallet_token_name`: the pocket this instance guards (its
///   payment credential and the asset name of its NFT).
/// - `owner`: the credential whose approval lifts the restriction and may
///   rewrite the list. A key approves by signing; a script approves by being
///   invoked as a withdrawal.
validator suppliers_only(
  wallet: Credential,
  wallet_token_name: AssetName,
  owner: Credential,
) {
  /// Registration validates the initial list: well formed and not too long.
  /// Unregistration is accepted only when the rule is leaving the pocket.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(data) {
        expect suppliers: List<Address> = data
        (list.length(suppliers) <= max_suppliers)?
      },
    )
  }

  /// Both lists are read first, so a malformed list fails whoever signs. With
  /// the owner's approval the new list only has to be well formed and short
  /// enough, and nothing is counted. Without it, the list must not change, no
  /// value may leave outside the outputs, and every asset going to unlisted
  /// addresses or burned must be covered by key-locked inputs.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    expect current: List<Address> = withdrawal.own_withdrawal_data_in(
      self,
      wallet,
      wallet_token_name,
      own_hash,
    )
    expect next: List<Address> = withdrawal.own_withdrawal_data(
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
      (list.length(next) <= max_suppliers)?
    } else {
      and {
        (next == current)?,
        no_hidden_outflows(self)?,
        only_outside_funds_leave_unlisted(
          self,
          wallet,
          wallet_token_name,
          current,
        )?,
      }
    }
  }

  else(_) {
    fail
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
