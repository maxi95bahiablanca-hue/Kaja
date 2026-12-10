//// Tests for the `suppliers_only` rule (spec/kaja.md: rule R2, invariants K3,
//// K7 and K10). Every property has a transaction that passes and one that is
//// rejected; each `fail` test says what stops the attack.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/fuzz
use aiken/primitive/bytearray
use cardano/address.{
  Address, Credential, Script, VerificationKey, from_verification_key,
  with_delegation_key,
}
use cardano/assets.{Assets}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/governance.{NicePoll, ProposalProcedure}
use cardano/transaction.{Input, Output, Transaction, placeholder}
use kaja/fixtures.{
  decoy_pocket_output, key_output, manager_key, output_reference, owner_key,
  owner_script, pocket_input, pocket_output, pocket_token_name, stranger_key,
  supplier_key, tusd, tusd_name, tusd_policy, wallet_output,
}
use kaja/suppliers_only.{max_suppliers}

// ---------------------------------------------------------------- fixtures

/// Script hash of the `suppliers_only` instance delegated by the pocket.
const rule_hash: ScriptHash =
  #"d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2"

/// Another pocket of the same shop.
const other_pocket_hash: ScriptHash =
  #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

/// A stake key: the same payment key with it is a different address.
const stake_key = #"f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0"

/// What the pocket holds before a spend: 1,000 tUSD and 100 ADA.
const balance = 1_000_000_000

const pocket_lovelace = 100_000_000

/// The manager's own UTxO, which pays the fee: 20 ADA and 5 tUSD.
const manager_lovelace = 20_000_000

const manager_tusd = 5_000_000

const fee = 500_000

fn supplier() -> Address {
  from_verification_key(supplier_key)
}

fn suppliers() -> List<Address> {
  [supplier()]
}

fn pocket_value(tusd_quantity: Int) -> Assets {
  assets.merge(assets.from_lovelace(pocket_lovelace), tusd(tusd_quantity))
}

fn spenders(list: List<Address>) -> Pairs<ScriptHash, Data> {
  let data: Data = list
  [Pair(rule_hash, data)]
}

fn manager_input() -> Input {
  Input {
    output_reference: output_reference(1),
    output: key_output(
      manager_key,
      assets.merge(assets.from_lovelace(manager_lovelace), tusd(manager_tusd)),
    ),
  }
}

fn to(address: Address, value: Assets) -> Output {
  Output { ..key_output(supplier_key, value), address }
}

/// The manager pays `amount` tUSD from the pocket to `payee`. The manager's
/// UTxO pays the fee and the change goes back to the manager; the pocket's
/// ADA does not move.
fn payment_to(payee: Address, amount: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      pocket_input(pocket_value(balance), spenders(suppliers())),
      manager_input(),
    ],
    outputs: [
      pocket_output(pocket_value(balance - amount), spenders(suppliers())),
      to(payee, assets.merge(assets.from_lovelace(1_500_000), tusd(amount))),
      key_output(
        manager_key,
        assets.merge(
          assets.from_lovelace(manager_lovelace - 1_500_000 - fee),
          tusd(manager_tusd),
        ),
      ),
    ],
    fee,
    withdrawals: [Pair(Script(rule_hash), 0)],
    extra_signatories: [manager_key],
  }
}

fn payment(amount: Int) -> Transaction {
  payment_to(supplier(), amount)
}

/// The same transaction with its outputs replaced.
fn with_outputs(tx: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..tx, outputs }
}

fn signed_by_owner(tx: Transaction) -> Transaction {
  Transaction { ..tx, extra_signatories: [owner_key] }
}

fn withdraw_as(owner: Credential, tx: Transaction) -> Bool {
  suppliers_only.suppliers_only.withdraw(
    Script(fixtures.pocket_hash),
    pocket_token_name,
    owner,
    Void,
    Script(rule_hash),
    tx,
  )
}

fn withdraw(tx: Transaction) -> Bool {
  withdraw_as(VerificationKey(owner_key), tx)
}

fn publish(certificate: Certificate, tx: Transaction) -> Bool {
  suppliers_only.suppliers_only.publish(
    Script(fixtures.pocket_hash),
    pocket_token_name,
    VerificationKey(owner_key),
    Void,
    certificate,
    tx,
  )
}

fn register() -> Certificate {
  RegisterCredential { credential: Script(rule_hash), deposit: Never }
}

fn unregister() -> Certificate {
  UnregisterCredential { credential: Script(rule_hash), refund: Never }
}

fn registration(list: List<Address>) -> Transaction {
  Transaction {
    ..placeholder,
    outputs: [pocket_output(pocket_value(balance), spenders(list))],
  }
}

/// `n` distinct supplier addresses: the supplier's key with `n` stake keys.
fn many_suppliers(n: Int) -> List<Address> {
  list.map(
    list.range(1, n),
    fn(i) {
      with_delegation_key(
        supplier(),
        bytearray.push(
          #"f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1",
          i,
        ),
      )
    },
  )
}

// ---------------------------------------------------------------- publish

test publish_accepts_a_list_of_suppliers() {
  publish(register(), registration(suppliers()))
}

test publish_accepts_an_empty_list() {
  publish(register(), registration([]))
}

test publish_accepts_the_longest_list() {
  publish(register(), registration(many_suppliers(max_suppliers)))
}

// K3. Stopped because the list is copied into every pocket UTxO and walked on
// every spend: one supplier too many would make the pocket costlier to spend.
test publish_rejects_a_list_one_supplier_too_long() fail {
  publish(register(), registration(many_suppliers(max_suppliers + 1)))
}

// Stopped because the initial data must decode as a list of addresses.
test publish_rejects_malformed_data() fail {
  let data: Data = 0
  publish(
    register(),
    Transaction {
      ..placeholder,
      outputs: [pocket_output(pocket_value(balance), [Pair(rule_hash, data)])],
    },
  )
}

test publish_accepts_unregistration_when_the_owner_removes_the_rule() {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(suppliers()))],
    outputs: [pocket_output(pocket_value(balance), [])],
  }
  publish(unregister(), tx)
}

// K7. Stopped because the rule is still listed in the pocket's continuation.
test publish_rejects_unregistration_while_still_listed() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [pocket_input(pocket_value(balance), spenders(suppliers()))],
    outputs: [pocket_output(pocket_value(balance), spenders(suppliers()))],
  }
  publish(unregister(), tx)
}

// ------------------------------------------------ withdraw: the manager pays

test withdraw_accepts_a_payment_to_a_listed_supplier() {
  withdraw(payment(30_000_000))
}

test withdraw_accepts_the_whole_pocket_to_a_listed_supplier() {
  withdraw(payment(balance))
}

// K3. Stopped because the payee is not listed and the manager's own UTxO did
// not bring the tUSD paid.
test withdraw_rejects_a_payment_to_an_unlisted_address() fail {
  withdraw(payment_to(from_verification_key(stranger_key), 30_000_000))
}

// K3. Stopped because addresses are matched in full: the supplier's payment
// key with another stake key is another address, which whoever holds that
// stake key does not control, but it is not the address the owner listed.
test withdraw_rejects_the_suppliers_key_with_another_stake_key() fail {
  withdraw(payment_to(with_delegation_key(supplier(), stake_key), 30_000_000))
}

// The manager pays the supplier with tUSD of the manager's own and takes the
// same amount back from the pocket: the pocket still only paid the supplier.
test withdraw_accepts_change_the_manager_brought_in() {
  let tx = payment(30_000_000)
  withdraw(
    with_outputs(
      tx,
      [
        pocket_output(pocket_value(balance - 30_000_000), spenders(suppliers())),
        to(
          supplier(),
          assets.merge(assets.from_lovelace(1_500_000), tusd(30_000_000)),
        ),
        key_output(
          manager_key,
          assets.merge(
            assets.from_lovelace(manager_lovelace - 1_500_000 - fee),
            tusd(manager_tusd),
          ),
        ),
      ],
    ),
  )
}

// K3, disguised change. Stopped because the manager's "change" holds one tUSD
// unit more than the manager's UTxO brought in: that unit is the pocket's.
test withdraw_rejects_change_with_one_unit_of_the_pockets_token() fail {
  let tx = payment(30_000_000)
  withdraw(
    with_outputs(
      tx,
      [
        pocket_output(pocket_value(balance - 30_000_001), spenders(suppliers())),
        to(
          supplier(),
          assets.merge(assets.from_lovelace(1_500_000), tusd(30_000_000)),
        ),
        key_output(
          manager_key,
          assets.merge(
            assets.from_lovelace(manager_lovelace - 1_500_000 - fee),
            tusd(manager_tusd + 1),
          ),
        ),
      ],
    ),
  )
}

// K3, disguised change in ADA. Stopped because the change holds one lovelace
// more than the manager's UTxO brought in, taken from the pocket.
test withdraw_rejects_change_with_one_lovelace_of_the_pocket() fail {
  let tx = payment(30_000_000)
  withdraw(
    with_outputs(
      tx,
      [
        pocket_output(
          assets.merge(
            assets.from_lovelace(pocket_lovelace - manager_lovelace + fee - 1),
            tusd(balance - 30_000_000),
          ),
          spenders(suppliers()),
        ),
        to(supplier(), tusd(30_000_000)),
        key_output(
          manager_key,
          assets.merge(
            assets.from_lovelace(manager_lovelace + 1),
            tusd(manager_tusd),
          ),
        ),
      ],
    ),
  )
}

// The change may hold exactly what the manager brought in.
test withdraw_accepts_change_of_everything_the_manager_brought_in() {
  let tx = payment(30_000_000)
  withdraw(
    with_outputs(
      tx,
      [
        pocket_output(
          assets.merge(
            assets.from_lovelace(pocket_lovelace - manager_lovelace + fee),
            tusd(balance - 30_000_000),
          ),
          spenders(suppliers()),
        ),
        to(
          supplier(),
          assets.merge(
            assets.from_lovelace(manager_lovelace - fee),
            tusd(30_000_000),
          ),
        ),
        key_output(
          manager_key,
          assets.merge(
            assets.from_lovelace(manager_lovelace),
            tusd(manager_tusd),
          ),
        ),
      ],
    ),
  )
}

// K3, K10. Stopped because an output at the pocket's address without its NFT
// is not the pocket: what goes there counts as leaving to an unlisted address.
test withdraw_rejects_an_output_at_the_pockets_address_without_the_nft() fail {
  let tx = payment(0)
  withdraw(
    with_outputs(
      tx,
      [
        pocket_output(pocket_value(balance - 30_000_000), spenders(suppliers())),
        decoy_pocket_output(tusd(30_000_000), spenders(suppliers())),
        key_output(
          manager_key,
          assets.merge(
            assets.from_lovelace(manager_lovelace - fee),
            tusd(manager_tusd),
          ),
        ),
      ],
    ),
  )
}

// K3. Stopped because only key-locked inputs are outside funds: another
// pocket spent in the same transaction cannot vouch for this one's outflow.
test withdraw_does_not_count_a_script_input_as_outside_funds() fail {
  let other = Input {
    output_reference: output_reference(2),
    output: wallet_output(
      other_pocket_hash,
      pocket_token_name,
      tusd(30_000_000),
      [],
    ),
  }
  let tx = payment_to(from_verification_key(stranger_key), 30_000_000)
  withdraw(Transaction { ..tx, inputs: list.push(tx.inputs, other) })
}

// K3. Stopped because burning the pocket's tokens is leaving it too.
test withdraw_rejects_burning_the_pockets_tokens() fail {
  let tx = payment(0)
  withdraw(
    Transaction {
      ..with_outputs(
        tx,
        [
          pocket_output(
            pocket_value(balance - 30_000_000),
            spenders(suppliers()),
          ),
          key_output(
            manager_key,
            assets.merge(
              assets.from_lovelace(manager_lovelace - fee),
              tusd(manager_tusd),
            ),
          ),
        ],
      ),
      mint: assets.from_asset(tusd_policy, tusd_name, -30_000_000),
    },
  )
}

// K3. Stopped because minting is not outside funds: the manager mints 30
// tUSD for the supplier and takes 30 of the pocket's.
test withdraw_does_not_count_minted_tokens_as_outside_funds() fail {
  let tx = payment(0)
  withdraw(
    Transaction {
      ..with_outputs(
        tx,
        [
          pocket_output(
            pocket_value(balance - 30_000_000),
            spenders(suppliers()),
          ),
          to(supplier(), tusd(30_000_000)),
          key_output(
            manager_key,
            assets.merge(
              assets.from_lovelace(manager_lovelace - fee),
              tusd(manager_tusd + 30_000_000),
            ),
          ),
        ],
      ),
      mint: assets.from_asset(tusd_policy, tusd_name, 30_000_000),
    },
  )
}

// The manager may burn tokens the manager brought in.
test withdraw_accepts_burning_the_managers_own_tokens() {
  let tx = payment(0)
  withdraw(
    Transaction {
      ..with_outputs(
        tx,
        [
          pocket_output(pocket_value(balance), spenders(suppliers())),
          key_output(manager_key, assets.from_lovelace(manager_lovelace - fee)),
        ],
      ),
      mint: assets.from_asset(tusd_policy, tusd_name, -manager_tusd),
    },
  )
}

// Hidden outflows. Stopped because a registration certificate takes a
// deposit, refunded later to whoever unregisters that credential.
test withdraw_rejects_a_deposit_taking_certificate() fail {
  let tx = payment(30_000_000)
  withdraw(
    Transaction {
      ..tx,
      certificates: [
        RegisterCredential {
          credential: VerificationKey(manager_key),
          deposit: Never,
        },
      ],
    },
  )
}

// Hidden outflows. Stopped because a treasury donation leaves outside the
// outputs.
test withdraw_rejects_a_treasury_donation() fail {
  let tx = payment(30_000_000)
  withdraw(Transaction { ..tx, treasury_donation: Some(1) })
}

// Hidden outflows. Stopped because a proposal's deposit is refunded to its
// return address, which could be the manager's.
test withdraw_rejects_a_governance_proposal() fail {
  let tx = payment(30_000_000)
  withdraw(
    Transaction {
      ..tx,
      proposal_procedures: [
        ProposalProcedure {
          deposit: 100_000_000_000,
          return_address: VerificationKey(manager_key),
          governance_action: NicePoll,
        },
      ],
    },
  )
}

// ------------------------------------------------ withdraw: the list itself

// K3. Stopped because only the owner rewrites the list: a manager who adds an
// address of the manager's own could then pay the pocket to it.
test withdraw_rejects_a_manager_adding_a_supplier() fail {
  let tx = payment(30_000_000)
  let rewritten = [from_verification_key(manager_key), ..suppliers()]
  withdraw(
    with_outputs(
      tx,
      list.map(
        tx.outputs,
        fn(output) {
          if output.address == fixtures.pocket_output(assets.zero, []).address {
            pocket_output(
              pocket_value(balance - 30_000_000),
              spenders(rewritten),
            )
          } else {
            output
          }
        },
      ),
    ),
  )
}

fn owner_rewrite(list: List<Address>) -> Transaction {
  signed_by_owner(
    Transaction {
      ..placeholder,
      inputs: [pocket_input(pocket_value(balance), spenders(suppliers()))],
      outputs: [pocket_output(pocket_value(balance), spenders(list))],
      withdrawals: [Pair(Script(rule_hash), 0)],
    },
  )
}

test withdraw_accepts_the_owner_adding_a_supplier() {
  withdraw(owner_rewrite([from_verification_key(stranger_key), ..suppliers()]))
}

test withdraw_accepts_the_owner_removing_every_supplier() {
  withdraw(owner_rewrite([]))
}

test withdraw_accepts_the_owner_writing_the_longest_list() {
  withdraw(owner_rewrite(many_suppliers(max_suppliers)))
}

// K3. Stopped because even the owner cannot make the list too long.
test withdraw_rejects_the_owner_writing_a_list_one_too_long() fail {
  withdraw(owner_rewrite(many_suppliers(max_suppliers + 1)))
}

// Stopped because the new list must decode, whoever signs.
test withdraw_rejects_the_owner_writing_malformed_data() fail {
  let data: Data = 0
  let tx = owner_rewrite([])
  withdraw(
    with_outputs(
      tx,
      [pocket_output(pocket_value(balance), [Pair(rule_hash, data)])],
    ),
  )
}

test withdraw_accepts_an_owner_payment_to_anyone() {
  withdraw(
    signed_by_owner(payment_to(from_verification_key(stranger_key), 30_000_000)),
  )
}

test withdraw_accepts_a_script_owner_that_was_invoked() {
  let tx = payment_to(from_verification_key(stranger_key), 30_000_000)
  withdraw_as(
    Script(owner_script),
    Transaction {
      ..tx,
      withdrawals: [Pair(Script(rule_hash), 0), Pair(Script(owner_script), 0)],
    },
  )
}

// Stopped because a script owner approves only by being invoked.
test withdraw_rejects_a_script_owner_that_was_not_invoked() fail {
  withdraw_as(
    Script(owner_script),
    signed_by_owner(payment_to(from_verification_key(stranger_key), 30_000_000)),
  )
}

// K10. Stopped because the rule reads its list from the pocket input: without
// it there is nothing to check against.
test withdraw_rejects_a_transaction_that_does_not_spend_the_pocket() fail {
  let tx = payment(30_000_000)
  withdraw(Transaction { ..tx, inputs: [manager_input()] })
}

// ---------------------------------------------------------------- properties

/// A manager's payment of `paid` pocket tUSD to the supplier and `stolen`
/// pocket tUSD to the manager, with the manager's UTxO bringing `brought`.
fn split() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    fuzz.int_between(0, 100),
    fuzz.either(fuzz.constant(0), fuzz.int_between(1, 100)),
    fuzz.int_between(0, 100),
  )
}

test prop_the_pockets_tokens_reach_only_listed_suppliers(scenario via split()) {
  let (paid, stolen, brought) = scenario
  let manager_in = Input {
    output_reference: output_reference(1),
    output: key_output(
      manager_key,
      assets.merge(assets.from_lovelace(manager_lovelace), tusd(brought)),
    ),
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      pocket_input(pocket_value(balance), spenders(suppliers())),
      manager_in,
    ],
    outputs: [
      pocket_output(
        pocket_value(balance - paid - stolen),
        spenders(suppliers()),
      ),
      to(supplier(), tusd(paid)),
      key_output(
        manager_key,
        assets.merge(
          assets.from_lovelace(manager_lovelace - fee),
          tusd(brought + stolen),
        ),
      ),
    ],
    fee,
    withdrawals: [Pair(Script(rule_hash), 0)],
    extra_signatories: [manager_key],
  }
  fuzz.label(
    if stolen == 0 {
      @"nothing taken"
    } else {
      @"something taken"
    },
  )
  withdraw(tx) == ( stolen == 0 )
}
