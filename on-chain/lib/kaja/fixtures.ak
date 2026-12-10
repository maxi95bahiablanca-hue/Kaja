//// Test fixtures shared by the Kaja rule tests. No validator imports this
//// module, so nothing in it reaches the blueprint.
////
//// The fixtures model one pocket: a contracts-library smart wallet UTxO,
//// identified by its NFT, whose `spenders` map lists the rule under test, plus
//// the pause Settings UTxO that the `brake` rule reads as a reference input.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{from_script, from_verification_key}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, OutputReference}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/smart_wallet/types.{WalletDatum}
use protocol_settings.{ProtocolSettings}

/// The pocket's script hash: its payment credential and the policy of its NFT.
pub const pocket_hash: ScriptHash =
  #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

pub const pocket_token_name: AssetName = "pocket"

pub const owner_key: VerificationKeyHash =
  #"a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0"

/// A script standing in for the owner (for example a partners' multisig).
pub const owner_script: ScriptHash =
  #"d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4"

pub const manager_key: VerificationKeyHash =
  #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const stranger_key: VerificationKeyHash =
  #"a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2"

pub const supplier_key: VerificationKeyHash =
  #"a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3"

/// The stablecoin the shop pays with.
pub const tusd_policy: PolicyId =
  #"e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0"

pub const tusd_name: AssetName = "tUSD"

/// The NFT of the Settings instance that holds the pause flag.
pub const pause_settings_policy: PolicyId =
  #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"

pub const pause_settings_token_name: AssetName = "settings"

/// When a pending proposal in these fixtures becomes applicable: the Settings
/// datum's `next_apply`, in POSIX milliseconds.
pub const proposal_applicable_at = 1_800_000_000_000

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

pub fn output_reference(index: Int) -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: index }
}

pub fn tusd(quantity: Int) -> Assets {
  assets.from_asset(tusd_policy, tusd_name, quantity)
}

/// A smart wallet UTxO: at the wallet's address, carrying its NFT on top of
/// `value`, with the given `spenders` map.
pub fn wallet_output(
  wallet_hash: ScriptHash,
  wallet_token_name: AssetName,
  value: Assets,
  spenders: Pairs<ScriptHash, Data>,
) -> Output {
  Output {
    address: from_script(wallet_hash),
    value: assets.add(value, wallet_hash, wallet_token_name, 1),
    datum: InlineDatum(WalletDatum { spenders, depositors: [] }),
    reference_script: None,
  }
}

/// The pocket UTxO.
pub fn pocket_output(value: Assets, spenders: Pairs<ScriptHash, Data>) -> Output {
  wallet_output(pocket_hash, pocket_token_name, value, spenders)
}

pub fn pocket_input(value: Assets, spenders: Pairs<ScriptHash, Data>) -> Input {
  Input {
    output_reference: output_reference(0),
    output: pocket_output(value, spenders),
  }
}

/// A plain payment to a verification key.
pub fn key_output(key: VerificationKeyHash, value: Assets) -> Output {
  Output {
    address: from_verification_key(key),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

/// An output at the pocket's address that does not carry its NFT. It is not
/// the pocket, whatever its datum claims.
pub fn decoy_pocket_output(
  value: Assets,
  spenders: Pairs<ScriptHash, Data>,
) -> Output {
  Output {
    address: from_script(pocket_hash),
    value,
    datum: InlineDatum(WalletDatum { spenders, depositors: [] }),
    reference_script: None,
  }
}

/// A Settings datum whose values are `ProtocolSettings { pause_protocol }`:
/// `current` in force, and `pending` proposed but not applied yet (applicable
/// from `proposal_applicable_at`).
pub fn settings_datum(current: Bool, pending: Option<Bool>) -> SettingsDatum {
  let current_value: Data = ProtocolSettings { pause_protocol: current }
  when pending is {
    Some(pause_protocol) -> {
      let next_value: Data = ProtocolSettings { pause_protocol }
      SettingsDatum {
        current: current_value,
        next: Some(next_value),
        next_apply: Some(proposal_applicable_at),
      }
    }
    None ->
      SettingsDatum { current: current_value, next: None, next_apply: None }
  }
}

/// A Settings UTxO: the NFT `policy`.`token_name` and ADA at the Settings
/// script address, with the datum above.
pub fn settings_output(
  policy: PolicyId,
  token_name: AssetName,
  current: Bool,
  pending: Option<Bool>,
) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(2_000_000) |> assets.add(policy, token_name, 1),
    datum: InlineDatum(settings_datum(current, pending)),
    reference_script: None,
  }
}

pub fn settings_input(
  policy: PolicyId,
  token_name: AssetName,
  current: Bool,
  pending: Option<Bool>,
) -> Input {
  Input {
    output_reference: output_reference(9),
    output: settings_output(policy, token_name, current, pending),
  }
}

/// The authentic pause Settings UTxO.
pub fn pause_settings_input(current: Bool, pending: Option<Bool>) -> Input {
  settings_input(
    pause_settings_policy,
    pause_settings_token_name,
    current,
    pending,
  )
}
