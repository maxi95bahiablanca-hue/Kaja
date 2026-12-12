use aiken/collection/dict
use aiken/collection/list
use cardano/address
use cardano/assets.{AssetName, PolicyId, from_asset}
use cardano/transaction.{Input, OutputReference, Transaction, placeholder}
use helpers.{
  mock_input, mock_output_reference, test_policy_id, test_settings_policy,
  test_settings_token_name, test_token_name, with_settings,
}
use protocol_settings

// The gift-card minting policy and the redeem spending validator, gated by the
// contracts-library Settings protocol (beta).
// Creating a gift card mints a single token and locks the gift assets at the
// `redeem` script address. Redeeming burns that token and releases the assets
// to whoever spends the UTxO, unless the protocol is paused: the Settings UTxO
// (read as a reference input) holds `pause_protocol`, and while it is `True`
// no gift card can be redeemed.

// --------------------------- MINT POLICY --------------------------------------
// ------------------------------------------------------------------------------

/// Redeemer for the gift-card minting policy.
pub type Action {
  Mint
  Burn
}

/// One-shot minting policy: parameterised by the token name and a specific
/// UTxO that must be spent when minting. Spending that UTxO can only happen
/// once, which guarantees the gift-card token is unique.
validator gift_card(token_name: ByteArray, utxo_ref: OutputReference) {
  mint(rdmr: Action, policy_id: PolicyId, tx: Transaction) {
    // Extract inputs and minted values from the transaction
    let Transaction { inputs, mint, .. } = tx
    // Get all tokens of this policy minted/burned in this transaction and
    // ensure it's only one.
    expect [Pair(asset_name, amount)] = mint
      |> assets.tokens(policy_id)
      |> dict.to_pairs()
    when rdmr is {
      Mint -> {
        // Check that we're spending the parameterised UTxO.
        expect Some(_input) = list.find(
          inputs,
          fn(input) { input.output_reference == utxo_ref },
        )
        // Check that we're minting only one token of name `token_name`.
        amount == 1 && asset_name == token_name
      }
      // Check that we're burning only one token of name `token_name`.
      Burn -> amount == -1 && asset_name == token_name
    }
  }

  else(_) {
    fail
  }
}

// ------------------------ REDEEM (SPEND) VALIDATOR ----------------------------
// ------------------------------------------------------------------------------

/// Spending validator guarding the locked gift assets. It only allows the UTxO
/// to be spent when the protocol is not paused and the matching gift-card token
/// is being burned in the same transaction. The Settings instance is fixed by
/// the `settings_policy` / `settings_token_name` parameters.
validator redeem(
  token_name: ByteArray,
  policy_id: ByteArray,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    // One gift card per transaction: one burn releases one locked output, not
    // every output of this script spent alongside it.
    expect Some(own) = transaction.find_input(tx.inputs, own_ref)
    let own_inputs = list.count(
      tx.inputs,
      fn(i) {
        i.output.address.payment_credential == own.output.address.payment_credential
      },
    )
    let settings = protocol_settings.read(
      tx,
      settings_policy,
      settings_token_name,
    )
    // Extract minted values from the transaction
    let Transaction { mint, .. } = tx
    // Get all tokens of this policy minted/burned in this transaction and
    // ensure it's only one.
    expect [Pair(asset_name, amount)] = mint
      |> assets.tokens(policy_id)
      |> dict.to_pairs()
    // Check the protocol is live and we're burning only one token of name
    // `token_name`.
    !settings.pause_protocol && amount == -1 && asset_name == token_name && own_inputs == 1
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

/// The locked gift at this script, spent from mock_output_reference(index).
fn locked_gift(index: Int) -> Input {
  let i = mock_input(mock_output_reference(index))
  Input {
    ..i,
    output: transaction.Output {
      ..i.output,
      address: address.from_script(
        #"22222222222222222222222222222222222222222222222222222222",
      ),
    },
  }
}

fn redeem_tx(burn: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [locked_gift(0)],
    mint: from_asset(test_policy_id, test_token_name, burn),
  }
}

fn run_redeem(tx: Transaction) -> Bool {
  redeem.spend(
    test_token_name,
    test_policy_id,
    test_settings_policy,
    test_settings_token_name,
    None,
    "",
    mock_output_reference(0),
    tx,
  )
}

test success_mint() {
  let utxo_ref = mock_output_reference(0)
  let tx = Transaction {
    ..placeholder,
    inputs: [mock_input(utxo_ref)],
    mint: from_asset(test_policy_id, test_token_name, 1),
  }
  gift_card.mint(test_token_name, utxo_ref, Mint, test_policy_id, tx)
}

test fail_mint_with_wrong_amount() fail {
  let utxo_ref = mock_output_reference(0)
  let tx = Transaction {
    ..placeholder,
    inputs: [mock_input(utxo_ref)],
    mint: from_asset(test_policy_id, test_token_name, 2),
  }
  gift_card.mint(test_token_name, utxo_ref, Mint, test_policy_id, tx)
}

test fail_mint_without_param_utxo() fail {
  let utxo_ref = mock_output_reference(0)
  let tx = Transaction {
    ..placeholder,
    inputs: [mock_input(mock_output_reference(1))],
    mint: from_asset(test_policy_id, test_token_name, 1),
  }
  gift_card.mint(test_token_name, utxo_ref, Mint, test_policy_id, tx)
}

test success_burn_and_redeem_when_live() {
  let tx = redeem_tx(-1) |> with_settings(False)
  gift_card.mint(
    test_token_name,
    mock_output_reference(0),
    Burn,
    test_policy_id,
    tx,
  ) && run_redeem(tx)
}

test fail_redeem_when_paused() fail {
  run_redeem(redeem_tx(-1) |> with_settings(True))
}

test fail_redeem_without_settings_reference() fail {
  run_redeem(redeem_tx(-1))
}

test fail_redeem_with_wrong_amount() fail {
  run_redeem(redeem_tx(-2) |> with_settings(False))
}

// Stopped because one burn releases one gift card: a second locked output
// spent in the same transaction is not released with it.
test fail_redeem_two_gifts_with_one_burn() fail {
  let tx = redeem_tx(-1) |> with_settings(False)
  run_redeem(Transaction { ..tx, inputs: [locked_gift(0), locked_gift(1)] })
}
