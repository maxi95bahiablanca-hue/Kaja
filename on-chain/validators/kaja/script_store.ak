//// `script_store`: where a shop keeps the reference scripts its wallets run.
////
//// A pocket's spend runs the library's smart wallet and every rule in one
//// transaction, and their scripts together are larger than a transaction may
//// be. So each script is published once in an output here, and transactions
//// refer to it instead of carrying it. The ADA such an output holds belongs to
//// the shop: the datum names the owner, and only the owner's approval spends
//// it, for example to take the ADA back after closing a pocket.
////
//// Nothing reads these outputs' datums or values; the ledger checks that a
//// reference script hashes to the script it stands for. Specified in
//// `spec/kaja.md`.

use cardano/address.{Credential}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/authorization

validator script_store {
  /// The output's datum is its owner's credential: a key approves by signing,
  /// a script by being invoked as a withdrawal.
  spend(
    owner: Option<Credential>,
    _redeemer: Data,
    _own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(owner) = owner
    authorization.is_authorized(owner, self.extra_signatories, self.withdrawals)
  }

  else(_) {
    fail
  }
}
