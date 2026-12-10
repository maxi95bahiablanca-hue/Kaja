//// Tests for `script_store` (spec/kaja.md, the script store).

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential, Script, VerificationKey}
use cardano/transaction.{Transaction, placeholder}
use kaja/fixtures.{output_reference, owner_key, owner_script, stranger_key}
use kaja/script_store

fn spend(owner: Option<Credential>, tx: Transaction) -> Bool {
  script_store.script_store.spend(owner, Void, output_reference(0), tx)
}

fn signed_by(key: VerificationKeyHash) -> Transaction {
  Transaction { ..placeholder, extra_signatories: [key] }
}

test spend_accepts_the_owner_signature() {
  spend(Some(VerificationKey(owner_key)), signed_by(owner_key))
}

// Stopped because only the owner named in the datum may take the output.
test spend_rejects_another_signature() fail {
  spend(Some(VerificationKey(owner_key)), signed_by(stranger_key))
}

// Stopped because an output without a datum names no owner.
test spend_rejects_an_output_without_a_datum() fail {
  spend(None, signed_by(owner_key))
}

test spend_accepts_a_script_owner_that_was_invoked() {
  spend(
    Some(Script(owner_script)),
    Transaction { ..placeholder, withdrawals: [Pair(Script(owner_script), 0)] },
  )
}

// Stopped because a script owner approves only by being invoked.
test spend_rejects_a_script_owner_that_was_not_invoked() fail {
  spend(Some(Script(owner_script)), signed_by(owner_key))
}
