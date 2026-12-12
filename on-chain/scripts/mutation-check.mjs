// Mutation check for the Kaja rules.
//
// A test suite that stays green whatever the validator does proves nothing.
// This script breaks one condition of a rule at a time (a "mutant") and runs
// the rule's tests against the broken copy. Every mutant must turn red the
// tests named next to it; a mutant that survives means a condition nobody
// tests.
//
//   node scripts/mutation-check.mjs            # every rule
//   node scripts/mutation-check.mjs brake      # one rule
//   MUTATION_JOBS=4 node scripts/mutation-check.mjs   # mutants in parallel (default 2)
//
// The sources are never touched: each mutant is applied to a scratch copy of
// this component. A mutant is a literal text replacement, so it stops
// applying when the code it targets is edited. That is reported as an error:
// the list below has to follow the validators.
//
// Standalone by design (Node built-ins only), like the devnet test driver.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const componentDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Helpers that some mutants append to the file they break.
const RULE_ONLY = `
fn rule_only(
  self: Transaction,
  _wallet: Credential,
  _wallet_token_name: AssetName,
  _own_hash: ByteArray,
  _role: withdrawal.ReferenceRole,
  rule: fn(Transaction) -> Bool,
) -> Bool {
  rule(self)
}
`;

const APPROVE_ALL = `
fn approve_all(
  _certificate: Certificate,
  _self: Transaction,
  _wallet: Credential,
  _wallet_token_name: AssetName,
  _role: withdrawal.ReferenceRole,
  _register_check: fn(Data) -> Bool,
) -> Bool {
  True
}
`;

const NAMED = `
fn named(value: assets.Assets, name: AssetName) -> Int {
  assets.reduce(
    value,
    0,
    fn(_policy, asset_name, quantity, total) {
      if asset_name == name {
        total + quantity
      } else {
        total
      }
    },
  )
}
`;

const OWNER_APPROVES =
  "if authorization.is_authorized(\n      owner,\n      self.extra_signatories,\n      self.withdrawals,\n    ) {";

// Each rule: the validator file, the test module to run, and its mutants.
// A mutant is { name, find, replace, append?, file?, killedBy }: `find` must
// occur exactly once in the file (the rule's, or `file` when given, for code
// the rules share in a library module) and is replaced by `replace`; `append`, if given, is
// added at the end of the file (a helper the replacement calls); `killedBy`
// lists tests that must fail under the mutant.
const RULES = {
  brake: {
    file: "validators/kaja/brake.ak",
    tests: "kaja/brake",
    mutants: [
      {
        name: "registration accepts a zero hold window",
        find: "pending_pause_ttl > 0 && withdrawal.stateless_data_valid(data)",
        replace: "withdrawal.stateless_data_valid(data)",
        killedBy: ["publish_rejects_registration_without_a_hold_window"],
      },
      {
        name: "registration accepts any marker",
        find: "pending_pause_ttl > 0 && withdrawal.stateless_data_valid(data)",
        replace: "pending_pause_ttl > 0",
        killedBy: ["publish_rejects_registration_with_another_marker"],
      },
      {
        name: "the owner's approval does not lift the brake",
        find: "authorization.is_authorized(owner, tx.extra_signatories, tx.withdrawals) || !paused(",
        replace: "!paused(",
        killedBy: [
          "withdraw_accepts_an_owner_spend_while_paused",
          "withdraw_accepts_an_owner_spend_without_the_pause_settings",
          "withdraw_accepts_a_script_owner_that_was_invoked",
        ],
      },
      {
        name: "anyone's spend passes while paused",
        find: "authorization.is_authorized(owner, tx.extra_signatories, tx.withdrawals) || !paused(",
        replace: "True || !paused(",
        killedBy: [
          "withdraw_rejects_a_manager_spend_while_paused",
          "withdraw_rejects_a_stranger_signature_while_paused",
          "withdraw_rejects_a_script_owner_that_was_not_invoked",
        ],
      },
      {
        name: "the pause flag is read backwards",
        find: "tx.withdrawals) || !paused(",
        replace: "tx.withdrawals) || paused(",
        killedBy: [
          "withdraw_accepts_a_manager_spend_while_not_paused",
          "withdraw_rejects_a_manager_spend_while_paused",
        ],
      },
      {
        name: "a pause in force does not hold",
        file: "lib/kaja/rules.ak",
        find: "current.pause_protocol || when settings.next is {",
        replace: "when settings.next is {",
        killedBy: [
          "withdraw_rejects_a_manager_spend_while_paused",
          "withdraw_rejects_a_manager_spend_while_paused_however_late",
          "withdraw_rejects_a_manager_spend_while_a_release_is_only_proposed",
        ],
      },
      {
        name: "a proposed pause does not hold",
        file: "lib/kaja/rules.ak",
        find: "if next.pause_protocol {",
        replace: "if False {",
        killedBy: [
          "withdraw_rejects_a_manager_spend_once_a_pause_is_proposed",
          "withdraw_rejects_a_manager_spend_at_the_hold_deadline",
        ],
      },
      {
        name: "a proposed release counts as a pause",
        file: "lib/kaja/rules.ak",
        find: "if next.pause_protocol {",
        replace: "if !next.pause_protocol {",
        killedBy: ["withdraw_rejects_a_manager_spend_once_a_pause_is_proposed"],
      },
      {
        name: "a proposed pause never lapses",
        file: "lib/kaja/rules.ak",
        find: "!interval.is_entirely_after(\n          self.validity_range,\n          next_apply + pending_pause_ttl,\n        )",
        replace: "True",
        killedBy: ["withdraw_accepts_a_manager_spend_after_an_unapplied_pause_lapsed"],
      },
      {
        name: "the hold ends without the hold window",
        file: "lib/kaja/rules.ak",
        find: "next_apply + pending_pause_ttl,",
        replace: "next_apply,",
        killedBy: ["withdraw_rejects_a_manager_spend_at_the_hold_deadline"],
      },
      {
        name: "the hold ends one millisecond early",
        file: "lib/kaja/rules.ak",
        find: "next_apply + pending_pause_ttl,",
        replace: "next_apply + pending_pause_ttl - 1,",
        killedBy: ["withdraw_rejects_a_manager_spend_at_the_hold_deadline"],
      },
      {
        name: "the hold ends one millisecond late",
        file: "lib/kaja/rules.ak",
        find: "next_apply + pending_pause_ttl,",
        replace: "next_apply + pending_pause_ttl + 1,",
        killedBy: ["withdraw_accepts_a_manager_spend_after_an_unapplied_pause_lapsed"],
      },
      {
        name: "a spend does not check the rule's marker",
        find: "withdrawal.reference_withdraw(",
        replace: "rule_only(",
        append: RULE_ONLY,
        killedBy: [
          "withdraw_rejects_a_rewritten_marker",
          "withdraw_rejects_a_rewritten_marker_even_when_the_owner_signs",
          "withdraw_ignores_a_decoy_pocket_output",
          "withdraw_rejects_a_transaction_that_does_not_spend_the_pocket",
        ],
      },
      {
        name: "publish approves every certificate",
        find: "withdrawal.reference_publish(",
        replace: "approve_all(",
        append: APPROVE_ALL,
        killedBy: [
          "publish_rejects_registration_with_another_marker",
          "publish_rejects_unregistration_while_still_listed",
          "publish_rejects_out_of_band_unregistration",
          "publish_rejects_unregistration_justified_by_a_decoy",
          "publish_rejects_any_other_certificate",
        ],
      },
    ],
  },

  daily_cap_token: {
    file: "validators/kaja/daily_cap_token.ak",
    tests: "kaja/daily_cap_token",
    mutants: [
      {
        name: "registration accepts a negative cap",
        find: "(cap >= 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_negative_cap"],
      },
      {
        name: "registration accepts a negative period offset",
        find: "(period_offset >= 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_negative_period_offset"],
      },
      {
        name: "registration accepts an offset outside the period",
        find: "(period_offset < period_length)?,",
        replace: "True,",
        killedBy: [
          "publish_rejects_a_period_offset_as_long_as_the_period",
          "publish_rejects_a_period_without_length",
        ],
      },
      {
        name: "registration accepts any initial state",
        find: "(state == CapState { period_end: 0, spent: 0 })?,",
        replace: "True,",
        killedBy: [
          "publish_rejects_registration_with_a_count",
          "publish_rejects_registration_with_a_negative_count",
          "publish_rejects_registration_with_a_period",
        ],
      },
      {
        name: "publish approves every certificate",
        find: "withdrawal.reference_publish(",
        replace: "approve_all(",
        append: APPROVE_ALL,
        killedBy: [
          "publish_rejects_registration_with_a_count",
          "publish_rejects_unregistration_while_still_listed",
          "publish_rejects_out_of_band_unregistration",
        ],
      },
      {
        name: "the owner's approval does not lift the cap",
        find: OWNER_APPROVES,
        replace: "if False {",
        killedBy: [
          "withdraw_accepts_an_owner_spend_above_the_cap",
          "withdraw_needs_no_validity_bounds_when_the_owner_approves",
          "withdraw_accepts_a_script_owner_that_was_invoked",
        ],
      },
      {
        name: "every spend is treated as approved by the owner",
        find: OWNER_APPROVES,
        replace: "if True {",
        killedBy: [
          "withdraw_accepts_a_first_spend_within_the_cap",
          "withdraw_rejects_a_script_owner_that_was_not_invoked",
        ],
      },
      {
        name: "an approved spend may rewrite the state",
        find: "(next == current)?",
        replace: "True",
        killedBy: [
          "withdraw_rejects_an_approved_spend_that_resets_the_count",
          "withdraw_rejects_an_approved_spend_that_advances_the_count",
        ],
      },
      {
        name: "the stored period may move back",
        find: "(period_end >= current.period_end)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_spend_charged_to_an_earlier_period"],
      },
      {
        name: "adding the asset lowers the count",
        find: "(leaving >= 0)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_transaction_that_adds_the_asset"],
      },
      {
        name: "the cap is not enforced",
        find: "(spent <= cap)?,",
        replace: "True,",
        killedBy: [
          "withdraw_rejects_a_spend_one_unit_above_the_cap",
          "withdraw_rejects_spends_that_together_exceed_the_cap_by_one_unit",
          "withdraw_rejects_two_payments_in_one_transaction_that_together_exceed_the_cap",
          "withdraw_rejects_a_burn_above_the_cap",
          "withdraw_counts_tokens_parked_without_the_nft_as_leaving",
          "withdraw_counts_a_transfer_to_another_pocket_as_leaving",
        ],
      },
      {
        name: "the cap is one unit too tight",
        find: "(spent <= cap)?,",
        replace: "(spent < cap)?,",
        killedBy: ["withdraw_accepts_spends_that_add_up_to_exactly_the_cap"],
      },
      {
        name: "the cap is one unit too loose",
        find: "(spent <= cap)?,",
        replace: "(spent <= cap + 1)?,",
        killedBy: [
          "withdraw_rejects_a_spend_one_unit_above_the_cap",
          "withdraw_rejects_spends_that_together_exceed_the_cap_by_one_unit",
          "withdraw_rejects_two_payments_in_one_transaction_that_together_exceed_the_cap",
        ],
      },
      {
        name: "the new state is not checked",
        find: "(next == CapState { period_end, spent })?,",
        replace: "True,",
        killedBy: [
          "withdraw_rejects_an_understated_count",
          "withdraw_rejects_keeping_the_old_state",
          "withdraw_rejects_a_count_filed_under_another_period",
          "withdraw_rejects_a_burn_that_is_not_counted",
          "withdraw_ignores_a_decoy_pocket_output",
        ],
      },
      {
        name: "earlier spends of the day are forgotten",
        find: "current.spent + leaving",
        replace: "leaving",
        killedBy: [
          "withdraw_rejects_a_count_that_forgets_earlier_spends",
          "withdraw_accepts_spends_that_add_up_to_exactly_the_cap",
          "prop_spends_approved_in_one_day_never_exceed_the_cap",
        ],
      },
      {
        name: "the count never restarts on a new day",
        find: "if period_end == current.period_end {",
        replace: "if True {",
        killedBy: [
          "withdraw_starts_a_new_count_the_next_day",
          "withdraw_starts_a_new_count_at_the_first_instant_of_the_next_day",
        ],
      },
      {
        name: "the period ignores the shop's offset",
        file: "lib/kaja/rules.ak",
        find: "( ( time - period_offset ) / period_length + 1 ) * period_length + period_offset",
        replace: "( time / period_length + 1 ) * period_length",
        killedBy: ["period_is_cut_at_the_shops_midnight"],
      },
      {
        name: "an exclusive lower bound is read as inclusive",
        file: "lib/kaja/rules.ak",
        find: "lower + 1",
        replace: "lower",
        killedBy: ["withdraw_reads_an_exclusive_lower_bound_as_the_next_instant"],
      },
      {
        name: "an exclusive upper bound is read as inclusive",
        file: "lib/kaja/rules.ak",
        find: "upper - 1",
        replace: "upper",
        killedBy: ["withdraw_accepts_a_range_that_ends_with_the_day"],
      },
      {
        name: "the range may reach the first instant of the next day",
        file: "lib/kaja/rules.ak",
        find: "expect last < period_end",
        replace: "expect last <= period_end",
        killedBy: ["withdraw_rejects_an_inclusive_upper_bound_at_midnight"],
      },
      {
        name: "the range may cross midnight",
        file: "lib/kaja/rules.ak",
        find: "expect last < period_end",
        replace: "expect last < period_end + period_length",
        killedBy: [
          "withdraw_rejects_a_range_that_crosses_midnight",
          "withdraw_rejects_a_backdated_lower_bound",
        ],
      },
      {
        name: "the cap counts lovelace instead of the token",
        file: "lib/kaja/rules.ak",
        find: "assets.quantity_of(before, asset_policy, asset_name) - assets.quantity_of(\n    after,\n    asset_policy,\n    asset_name,\n  )",
        replace: "assets.lovelace_of(before) - assets.lovelace_of(after)",
        killedBy: [
          "cap_counts_the_token_not_only_ada",
          "cap_does_not_count_ada_or_other_tokens",
        ],
      },
      {
        name: "tokens minted in the transaction offset what left the pocket",
        file: "lib/kaja/rules.ak",
        find: "asset_policy,\n    asset_name,\n  )\n}",
        replace:
          "asset_policy,\n    asset_name,\n  ) - assets.quantity_of(self.mint, asset_policy, asset_name)\n}",
        killedBy: ["cap_is_not_offset_by_tokens_minted_in_the_same_transaction"],
      },
      {
        name: "the asset is identified by name only",
        file: "lib/kaja/rules.ak",
        find: "assets.quantity_of(before, asset_policy, asset_name) - assets.quantity_of(\n    after,\n    asset_policy,\n    asset_name,\n  )",
        replace: "named(before, asset_name) - named(after, asset_name)",
        append: NAMED,
        killedBy: [
          "cap_is_not_offset_by_a_look_alike_token_coming_in",
          "cap_does_not_count_a_look_alike_token_going_out",
        ],
      },
    ],
  },

  tusd: {
    file: "validators/kaja/tusd.ak",
    tests: "kaja/tusd",
    mutants: [
      {
        name: "any asset name may be minted",
        find: "(name == token_name)?,",
        replace: "True,",
        killedBy: ["mint_rejects_another_asset_name"],
      },
      {
        name: "any amount may be minted",
        find: "(quantity <= max_mint)?,",
        replace: "True,",
        killedBy: [
          "mint_rejects_one_unit_above_the_maximum",
          "prop_mint_is_approved_iff_within_the_maximum",
        ],
      },
      {
        name: "the maximum is one unit too tight",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity < max_mint)?,",
        killedBy: ["mint_accepts_exactly_the_maximum"],
      },
      {
        name: "the maximum is one unit too loose",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity <= max_mint + 1)?,",
        killedBy: ["mint_rejects_one_unit_above_the_maximum"],
      },
      {
        name: "burning is refused",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity > 0 && quantity <= max_mint)?,",
        killedBy: ["mint_accepts_a_burn_of_any_size"],
      },
    ],
  },  tars: {
    file: "validators/kaja/tars.ak",
    tests: "kaja/tars",
    mutants: [
      {
        name: "any asset name may be minted",
        find: "(name == token_name)?,",
        replace: "True,",
        killedBy: ["mint_rejects_another_asset_name"],
      },
      {
        name: "any amount may be minted",
        find: "(quantity <= max_mint)?,",
        replace: "True,",
        killedBy: [
          "mint_rejects_one_unit_above_the_maximum",
          "prop_mint_is_approved_iff_within_the_maximum",
        ],
      },
      {
        name: "the maximum is one unit too tight",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity < max_mint)?,",
        killedBy: ["mint_accepts_exactly_the_maximum"],
      },
      {
        name: "the maximum is one unit too loose",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity <= max_mint + 1)?,",
        killedBy: ["mint_rejects_one_unit_above_the_maximum"],
      },
      {
        name: "burning is refused",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity > 0 && quantity <= max_mint)?,",
        killedBy: ["mint_accepts_a_burn_of_any_size"],
      },
    ],
  },
  tars: {
    file: "validators/kaja/tars.ak",
    tests: "kaja/tars",
    mutants: [
      {
        name: "any asset name may be minted",
        find: "(name == token_name)?,",
        replace: "True,",
        killedBy: ["mint_rejects_another_asset_name"],
      },
      {
        name: "any amount may be minted",
        find: "(quantity <= max_mint)?,",
        replace: "True,",
        killedBy: [
          "mint_rejects_one_unit_above_the_maximum",
          "prop_mint_is_approved_iff_within_the_maximum",
        ],
      },
      {
        name: "the maximum is one unit too tight",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity < max_mint)?,",
        killedBy: ["mint_accepts_exactly_the_maximum"],
      },
      {
        name: "the maximum is one unit too loose",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity <= max_mint + 1)?,",
        killedBy: ["mint_rejects_one_unit_above_the_maximum"],
      },
      {
        name: "burning is refused",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity > 0 && quantity <= max_mint)?,",
        killedBy: ["mint_accepts_a_burn_of_any_size"],
      },
    ],
  },  tars: {
    file: "validators/kaja/tars.ak",
    tests: "kaja/tars",
    mutants: [
      {
        name: "any asset name may be minted",
        find: "(name == token_name)?,",
        replace: "True,",
        killedBy: ["mint_rejects_another_asset_name"],
      },
      {
        name: "any amount may be minted",
        find: "(quantity <= max_mint)?,",
        replace: "True,",
        killedBy: [
          "mint_rejects_one_unit_above_the_maximum",
          "prop_mint_is_approved_iff_within_the_maximum",
        ],
      },
      {
        name: "the maximum is one unit too tight",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity < max_mint)?,",
        killedBy: ["mint_accepts_exactly_the_maximum"],
      },
      {
        name: "the maximum is one unit too loose",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity <= max_mint + 1)?,",
        killedBy: ["mint_rejects_one_unit_above_the_maximum"],
      },
      {
        name: "burning is refused",
        find: "(quantity <= max_mint)?,",
        replace: "(quantity > 0 && quantity <= max_mint)?,",
        killedBy: ["mint_accepts_a_burn_of_any_size"],
      },
    ],
  },
  suppliers_only: {
    file: "validators/kaja/suppliers_only.ak",
    tests: "kaja/suppliers_only",
    mutants: [
      {
        name: "registration accepts any length",
        find: "(list.length(suppliers) <= max_suppliers)?",
        replace: "True",
        killedBy: ["publish_rejects_a_list_one_supplier_too_long"],
      },
      {
        name: "registration is one supplier too tight",
        find: "(list.length(suppliers) <= max_suppliers)?",
        replace: "(list.length(suppliers) < max_suppliers)?",
        killedBy: ["publish_accepts_the_longest_list"],
      },
      {
        name: "the owner may write any length",
        find: "(list.length(next) <= max_suppliers)?",
        replace: "True",
        killedBy: ["withdraw_rejects_the_owner_writing_a_list_one_too_long"],
      },
      {
        name: "the owner's list is one supplier too tight",
        find: "(list.length(next) <= max_suppliers)?",
        replace: "(list.length(next) < max_suppliers)?",
        killedBy: ["withdraw_accepts_the_owner_writing_the_longest_list"],
      },
      {
        name: "nobody is the owner",
        find: "if authorization.is_authorized(\n      owner,\n      self.extra_signatories,\n      self.withdrawals,\n    ) {",
        replace: "if False {",
        killedBy: [
          "withdraw_accepts_the_owner_adding_a_supplier",
          "withdraw_accepts_an_owner_payment_to_anyone",
        ],
      },
      {
        name: "everyone is the owner",
        find: "if authorization.is_authorized(\n      owner,\n      self.extra_signatories,\n      self.withdrawals,\n    ) {",
        replace: "if True {",
        killedBy: [
          "withdraw_rejects_a_payment_to_an_unlisted_address",
          "withdraw_rejects_a_manager_adding_a_supplier",
        ],
      },
      {
        name: "a script owner cannot approve",
        find: "      self.extra_signatories,\n      self.withdrawals,\n    ) {",
        replace: "      self.extra_signatories,\n      [],\n    ) {",
        killedBy: ["withdraw_accepts_a_script_owner_that_was_invoked"],
      },
      {
        name: "the manager may rewrite the list",
        find: "(next == current)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_manager_adding_a_supplier"],
      },
      {
        name: "value may leave outside the outputs",
        find: "no_hidden_outflows(self)?,",
        replace: "True,",
        killedBy: [
          "withdraw_rejects_a_deposit_taking_certificate",
          "withdraw_rejects_a_treasury_donation",
          "withdraw_rejects_a_governance_proposal",
        ],
      },
      {
        name: "outflows are not counted",
        find: "only_outside_funds_leave_unlisted(\n          self,\n          wallet,\n          wallet_token_name,\n          current,\n        )?,",
        replace: "True,",
        killedBy: [
          "withdraw_rejects_a_payment_to_an_unlisted_address",
          "withdraw_rejects_change_with_one_unit_of_the_pockets_token",
          "prop_the_pockets_tokens_reach_only_listed_suppliers",
        ],
      },
      {
        name: "any output at the pocket's address is the pocket",
        file: "lib/kaja/rules.ak",
        find: "assets.has_nft(output.value, wallet_hash, wallet_token_name),",
        replace: "True,",
        killedBy: ["withdraw_rejects_an_output_at_the_pockets_address_without_the_nft"],
      },
      {
        name: "suppliers are matched by payment key only",
        file: "lib/kaja/rules.ak",
        find: "list.has(suppliers, output.address),",
        replace:
          "list.any(\n          suppliers,\n          fn(a) { a.payment_credential == output.address.payment_credential },\n        ),",
        killedBy: ["withdraw_rejects_the_suppliers_key_with_another_stake_key"],
      },
      {
        name: "script inputs count as outside funds",
        file: "lib/kaja/rules.ak",
        find: "Script(_) -> total",
        replace: "Script(_) -> assets.merge(total, input.output.value)",
        killedBy: ["withdraw_does_not_count_a_script_input_as_outside_funds"],
      },
      {
        name: "burns are not counted",
        file: "lib/kaja/rules.ak",
        find: "if quantity < 0 {",
        replace: "if False {",
        killedBy: ["withdraw_rejects_burning_the_pockets_tokens"],
      },
      {
        name: "minting counts as outside funds",
        file: "lib/kaja/rules.ak",
        find: "      } else {\n        total\n      }\n    },\n  )\n  let outside",
        replace:
          "      } else {\n        assets.add(total, policy, name, -quantity)\n      }\n    },\n  )\n  let outside",
        killedBy: ["withdraw_does_not_count_minted_tokens_as_outside_funds"],
      },
      {
        name: "one unit of the pocket may leave unlisted",
        file: "lib/kaja/rules.ak",
        find: "quantity <= assets.quantity_of(outside, policy, name)",
        replace: "quantity <= assets.quantity_of(outside, policy, name) + 1",
        killedBy: [
          "withdraw_rejects_change_with_one_unit_of_the_pockets_token",
          "withdraw_rejects_change_with_one_lovelace_of_the_pocket",
        ],
      },
      {
        name: "the manager's own funds are one unit short",
        file: "lib/kaja/rules.ak",
        find: "quantity <= assets.quantity_of(outside, policy, name)",
        replace: "quantity < assets.quantity_of(outside, policy, name)",
        killedBy: ["withdraw_accepts_change_of_everything_the_manager_brought_in"],
      },
    ],
  },
  subscription: {
    file: "validators/kaja/subscription.ak",
    tests: "kaja/subscription",
    mutants: [
      { name: "payments are named after the rule, not the safe", find: "let safe_tag: Data = safe_hash", replace: "let safe_tag: Data = own_hash", killedBy: ["withdraw_accepts_the_payment_naming_this_safe", "withdraw_charges_a_crossed_lot"] },
      { name: "a longer free first period", find: "(state.paid_until <= first_instant(self.validity_range) + period_length)?,", replace: "(state.paid_until <= first_instant(self.validity_range) + period_length + 1)?,", killedBy: ["publish_rejects_a_first_period_one_ms_longer"] },
      { name: "registered without creating the safe", find: "(assets.quantity_of(self.mint, safe_hash, wallet_token_name) == 1)?,", replace: "True,", killedBy: ["publish_rejects_registering_outside_the_safes_creation"] },
      { name: "the free period from the range's end", find: "(state.paid_until <= first_instant(self.validity_range) + period_length)?,", replace: "(state.paid_until <= billing.last_instant(self.validity_range) + period_length)?,", killedBy: ["publish_rejects_a_free_period_stretched_by_the_range_end"] },
      { name: "a new safe may start with a count", find: "(state.loaded == 0)?,", replace: "True,", killedBy: ["publish_rejects_an_initial_load"] },
      { name: "a new safe may start with lots", find: "(state.lots_paid == 0)?,", replace: "True,", killedBy: ["publish_rejects_initial_lots"] },
      { name: "a new safe may start in a period", find: "(state.period_end == 0)?,", replace: "True,", killedBy: ["publish_rejects_an_initial_period"] },
      { name: "an empty lot is allowed", find: "(min_lot_size > 0)?,", replace: "(min_lot_size >= 0)?,", killedBy: ["publish_rejects_a_minimum_lot_of_zero"] },
      { name: "the offset may be a whole period", find: "(period_offset < period_length)?,", replace: "(period_offset <= period_length)?,", killedBy: ["publish_rejects_an_offset_as_long_as_the_period"] },
      { name: "the count does not carry over", find: "(current.loaded, current.lots_paid)", replace: "(0, current.lots_paid)", killedBy: ["withdraw_adds_to_the_period_count"] },
      { name: "the count never resets", find: "  } else {\n      (0, 0)\n    }", replace: "  } else {\n      (current.loaded, current.lots_paid)\n    }", killedBy: ["withdraw_starts_a_new_period_from_zero"] },
      { name: "nothing is counted", find: "let loaded = loaded + counted", replace: "let loaded = loaded + 0 * counted", killedBy: ["withdraw_counts_a_load_below_a_lot", "withdraw_charges_a_crossed_lot"] },
      { name: "what the safe gives is counted, wherever it goes", find: "      if into < out {", replace: "      if False {", killedBy: ["withdraw_does_not_count_a_payment_to_a_key"] },
      { name: "what enters scripts is counted, whoever gives it", find: "      } else {\n        out\n      }", replace: "      } else {\n        into\n      }", killedBy: ["withdraw_counts_only_what_the_safe_gave"] },
      { name: "lots are charged one short", find: "lots - lots_paid\n", replace: "lots - lots_paid - 1\n", killedBy: ["withdraw_charges_a_crossed_lot", "prop_lots_are_paid_exactly"] },
      { name: "a lapsed subscription extends from when it lapsed", find: "let start = if current.paid_until > now {", replace: "let start = if True {", killedBy: ["withdraw_restarts_a_lapsed_subscription_from_now"] },
      { name: "paid until may move back", find: "expect next.paid_until > start\n", replace: "expect next.paid_until > start - 2 * period_length\n", killedBy: ["withdraw_rejects_moving_paid_until_back_by_a_period"] },
      { name: "part of a period is enough", find: "expect ( next.paid_until - start ) % period_length == 0\n", replace: "", killedBy: ["withdraw_rejects_extending_by_part_of_a_period", "withdraw_rejects_a_free_partial_extension"] },
      { name: "a negative base", find: "(prices.base >= 0)?,", replace: "True,", killedBy: ["withdraw_rejects_a_negative_base"] },
      { name: "no base ceiling", find: "(prices.base <= max_base)?,", replace: "True,", killedBy: ["withdraw_rejects_a_base_above_the_ceiling"] },
      { name: "a negative lot price", find: "(prices.lot_price >= 0)?,", replace: "True,", killedBy: ["withdraw_rejects_a_negative_lot_price"] },
      { name: "no lot price ceiling", find: "(prices.lot_price <= max_lot_price)?,", replace: "True,", killedBy: ["withdraw_rejects_a_lot_price_above_the_ceiling"] },
      { name: "no minimum lot", find: "(prices.lot_size >= min_lot_size)?,", replace: "True,", killedBy: ["withdraw_rejects_a_lot_smaller_than_the_minimum"] },
      { name: "the period may move back", find: "(period_end >= current.period_end)?,", replace: "True,", killedBy: ["withdraw_rejects_a_load_in_an_earlier_period"] },
      { name: "payment is not checked", find: "(paid_for(self, protocol, safe_tag, asset_policy, asset_name) == periods * prices.base + new_lots * prices.lot_price)?,", replace: "True,", killedBy: ["withdraw_rejects_crossing_a_lot_without_paying", "withdraw_rejects_extending_without_paying"] },
      { name: "overpaying is fine", find: "(paid_for(self, protocol, safe_tag, asset_policy, asset_name) == periods * prices.base + new_lots * prices.lot_price)?,", replace: "(paid_for(self, protocol, safe_tag, asset_policy, asset_name) >= periods * prices.base + new_lots * prices.lot_price)?,", killedBy: ["withdraw_rejects_an_overpayment"] },
      { name: "the base is not charged", find: "== periods * prices.base + new_lots", replace: "== 0 * periods * prices.base + new_lots", killedBy: ["withdraw_rejects_extending_without_paying"] },
      { name: "the next state is not checked", find: "      (next == SubState {\n        paid_until: next.paid_until,\n        period_end,\n        loaded,\n        lots_paid: lots_paid + new_lots,\n      })?,", replace: "", killedBy: ["withdraw_rejects_an_understated_count", "withdraw_rejects_a_lot_not_recorded"] },
    ],
  },
  billing: {
    file: "lib/kaja/billing.ak",
    tests: "kaja/subscription",
    mutants: [
      { name: "the safe's outflow may be negative", find: "  if flow > 0 {\n    flow\n  } else {\n    0\n  }", replace: "  flow", killedBy: ["withdraw_does_not_count_a_deposit_into_the_safe"] },
      { name: "script inputs are not netted", find: "let net = quantity(self.outputs, at, policy, name) - quantity(\n", replace: "let net = quantity(self.outputs, at, policy, name) - 0 * quantity(\n", killedBy: ["withdraw_counts_only_the_load_when_the_safe_also_pays_a_key"] },
      { name: "a script losing the asset offsets one gaining it", find: "      if net > 0 {\n        total + net\n      } else {\n        total\n      }", replace: "      total + net", killedBy: ["withdraw_rejects_hiding_a_load_behind_another_script"] },
      { name: "a script with two outputs counts twice", find: "if credential == safe || list.has(seen, credential) {", replace: "if credential == safe {", killedBy: ["withdraw_counts_a_script_once_whatever_its_outputs"] },
      { name: "a payment counts at any address with the same key", find: "output.address == address && output.datum == InlineDatum(safe)", replace: "output.address.payment_credential == address.payment_credential && output.datum == InlineDatum(safe)", killedBy: ["withdraw_rejects_a_lot_paid_to_another_address"] },
      { name: "a payment counts whatever safe it names", find: "output.address == address && output.datum == InlineDatum(safe)", replace: "output.address == address", killedBy: ["withdraw_rejects_a_payment_naming_another_safe", "withdraw_rejects_a_payment_naming_no_safe"] },
      { name: "a range may straddle two periods", find: "  expect last < period_end\n", replace: "", killedBy: ["withdraw_rejects_a_range_across_two_periods"] },
      { name: "the last instant is one earlier", find: "    upper - 1\n  }\n}", replace: "    upper - 2\n  }\n}", killedBy: ["gate_stops_a_manager_one_ms_after_grace"] },
    ],
  },
  subscription_gate: {
    file: "validators/kaja/subscription_gate.ak",
    tests: "kaja/subscription_gate",
    mutants: [
      { name: "a negative grace", find: "fn(data) { grace >= 0 && withdrawal.stateless_data_valid(data) }", replace: "withdrawal.stateless_data_valid", killedBy: ["gate_publish_rejects_a_negative_grace"] },
      { name: "no grace check", find: "last_instant(tx.validity_range) <= state.paid_until + grace", replace: "state.paid_until == state.paid_until", killedBy: ["gate_stops_a_manager_one_ms_after_grace"] },
      { name: "a day more of grace", find: "<= state.paid_until + grace", replace: "<= state.paid_until + grace + 1", killedBy: ["gate_stops_a_manager_one_ms_after_grace"] },
      { name: "the owner is gated too", find: "authorization.is_authorized(owner, tx.extra_signatories, tx.withdrawals) || {", replace: "False || {", killedBy: ["gate_lets_the_owner_pay_when_lapsed", "gate_lets_a_script_owner_that_was_invoked_pay_when_lapsed"] },
      { name: "a script owner cannot lift it", find: "authorization.is_authorized(owner, tx.extra_signatories, tx.withdrawals) || {", replace: "authorization.is_authorized(owner, tx.extra_signatories, []) || {", killedBy: ["gate_lets_a_script_owner_that_was_invoked_pay_when_lapsed"] },
      { file: "lib/kaja/rules.ak", name: "any reference input with the NFT", find: "input.output.address.payment_credential == Script(safe_hash) && assets.has_nft(", replace: "True && assets.has_nft(", killedBy: ["gate_ignores_the_nft_at_another_address"] },
      { file: "lib/kaja/rules.ak", name: "any reference input at the safe's address", find: "== Script(safe_hash) && assets.has_nft(\n        input.output.value,\n        safe_hash,\n        safe_token_name,\n      )", replace: "== Script(safe_hash)", killedBy: ["gate_ignores_a_decoy_safe_without_the_nft"] },
      { name: "the marker is not checked", find: "    withdrawal.reference_withdraw(\n      self,", replace: "    rule_only(\n      self,", append: RULE_ONLY, killedBy: ["gate_rejects_a_rewritten_marker"] },
    ],
  },
  pocket_rules: {
    file: "validators/kaja/pocket_rules.ak",
    tests: "kaja/pocket_rules",
    mutants: [
      {
        name: "a pocket may be created with the asset in it",
        find: "(assets.quantity_of(\n            sum_at_credential(self.outputs, wallet, wallet_token_name),\n            asset_policy,\n            asset_name,\n          ) == 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_pocket_created_with_the_asset", "publish_rejects_the_asset_under_another_output_of_the_pocket"],
      },
      {
        name: "a little of the asset is let in at creation",
        find: "          ) == 0)?,",
        replace: "          ) <= 1)?,",
        killedBy: ["publish_rejects_a_pocket_created_with_the_asset"],
      },
      {
        name: "the asset is counted in every output, not the pocket's",
        find: "sum_at_credential(self.outputs, wallet, wallet_token_name),\n            asset_policy,",
        replace: "list.foldl(self.outputs, assets.zero, fn(o, t) { assets.merge(t, o.value) }),\n            asset_policy,",
        killedBy: ["publish_accepts_the_asset_elsewhere_in_the_transaction"],
      },
      {
        name: "registration accepts a negative cap",
        find: "(cap >= 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_negative_cap"],
      },
      {
        name: "registration accepts a negative offset",
        find: "(period_offset >= 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_negative_period_offset"],
      },
      {
        name: "registration accepts an offset outside the period",
        find: "(period_offset < period_length)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_period_offset_as_long_as_the_period"],
      },
      {
        name: "registration accepts a pending pause that never holds",
        find: "(pending_pause_ttl > 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_pending_pause_ttl_of_zero"],
      },
      {
        name: "registration accepts a negative grace",
        find: "(grace >= 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_negative_grace"],
      },
      {
        name: "registration accepts a fee bound of zero",
        find: "(max_fee > 0)?,",
        replace: "True,",
        killedBy: ["publish_rejects_a_fee_bound_of_zero"],
      },
      {
        name: "registration accepts any count",
        find: "(state.cap == CapState { period_end: 0, spent: 0 })?,",
        replace: "True,",
        killedBy: ["publish_rejects_registration_with_a_count", "publish_rejects_registration_with_a_period"],
      },
      {
        name: "registration accepts any list",
        find: "(list.length(state.suppliers) <= max_suppliers)?",
        replace: "True",
        killedBy: ["publish_rejects_a_list_one_supplier_too_long"],
      },
      {
        name: "registration reads any data",
        find: "expect state: PocketState = data",
        replace: "let state = PocketState { cap: CapState { period_end: 0, spent: 0 }, suppliers: [] }",
        killedBy: ["publish_rejects_malformed_state", "publish_rejects_registration_with_a_count"],
      },
      {
        name: "the fee is not bounded",
        find: "(self.fee <= max_fee)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_fee_over_the_bound", "owner_rejects_a_fee_over_the_bound"],
      },
      {
        name: "the largest fee is refused",
        find: "(self.fee <= max_fee)?",
        replace: "(self.fee < max_fee)?",
        killedBy: ["withdraw_accepts_the_largest_fee"],
      },
      {
        name: "the owner never releases",
        find: "if authorization.is_authorized(\n        owner,\n        self.extra_signatories,\n        self.withdrawals,\n      ) {",
        replace: "if False {",
        killedBy: ["owner_release_r1_the_owner_passes", "owner_release_r2_the_owner_passes", "owner_release_r3_the_owner_passes", "owner_release_gate_the_owner_passes", "owner_release_all_at_once"],
      },
      {
        name: "a script owner cannot release",
        find: "        self.withdrawals,\n      ) {",
        replace: "        [],\n      ) {",
        killedBy: ["owner_script_that_was_invoked_releases"],
      },
      {
        name: "the owner may rewrite the count",
        find: "(next.cap == current.cap)?,",
        replace: "True,",
        killedBy: ["owner_rejects_a_count_changed_with_the_approval"],
      },
      {
        name: "the owner's list is unbounded",
        find: "(list.length(next.suppliers) <= max_suppliers)?",
        replace: "True",
        killedBy: ["owner_rejects_a_list_one_too_long"],
      },
      {
        name: "the manager may change the list",
        find: "(next.suppliers == current.suppliers)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_manager_adding_a_supplier", "withdraw_rejects_a_manager_removing_a_supplier"],
      },
      {
        name: "hidden outflows are allowed",
        find: "no_hidden_outflows(self)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_deposit_taking_certificate"],
      },
      {
        name: "unlisted payees are allowed",
        find: "only_outside_funds_leave_unlisted(",
        replace: "anything_goes(",
        append: "\nfn anything_goes(_s: Transaction, _w: Credential, _n: AssetName, _l: List<Address>) -> Bool {\n  True\n}\n",
        killedBy: ["withdraw_rejects_a_payment_to_an_unlisted_address", "withdraw_rejects_an_output_at_the_pockets_address_without_the_nft", "owner_release_r2_the_manager_is_stopped"],
      },
      {
        name: "the brake is ignored",
        find: "!paused(",
        replace: "True || paused(",
        killedBy: ["withdraw_rejects_a_payment_while_the_brake_is_on", "withdraw_rejects_a_payment_while_a_pause_is_pending", "owner_release_r3_the_manager_is_stopped"],
      },
      {
        name: "a pending pause never holds",
        find: "pending_pause_ttl,\n          )?",
        replace: "0,\n          )?",
        killedBy: ["withdraw_rejects_a_payment_while_a_pause_is_pending"],
      },
      {
        name: "the subscription is ignored",
        find: "(last_instant(self.validity_range) <= paid_until(",
        replace: "(0 <= paid_until(",
        killedBy: ["withdraw_rejects_a_payment_after_the_grace", "withdraw_rejects_a_payment_one_instant_past_the_grace", "owner_release_gate_the_manager_is_stopped"],
      },
      {
        name: "an instant more of grace",
        find: ".paid_until + grace)?",
        replace: ".paid_until + grace + 1)?",
        killedBy: ["withdraw_rejects_a_payment_one_instant_past_the_grace"],
      },
      {
        name: "no grace",
        find: ".paid_until + grace)?",
        replace: ".paid_until)?",
        killedBy: ["withdraw_accepts_a_payment_ending_on_the_last_instant_of_the_grace"],
      },
      {
        name: "the count may move to an earlier period",
        find: "(period_end >= current.cap.period_end)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_count_from_a_later_period"],
      },
      {
        name: "the asset coming in lowers the count",
        find: "(leaving >= 0)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_a_transaction_that_adds_the_asset"],
      },
      {
        name: "the cap is not enforced",
        find: "(spent <= cap)?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_one_unit_above_the_cap", "withdraw_rejects_going_over_the_cap_with_earlier_spends", "owner_release_r1_the_manager_is_stopped"],
      },
      {
        name: "one unit more than the cap",
        find: "(spent <= cap)?",
        replace: "(spent <= cap + 1)?",
        killedBy: ["withdraw_rejects_one_unit_above_the_cap", "withdraw_rejects_going_over_the_cap_with_earlier_spends"],
      },
      {
        name: "the new count is not checked",
        find: "(next.cap == CapState { period_end, spent })?,",
        replace: "True,",
        killedBy: ["withdraw_rejects_an_understated_count", "withdraw_rejects_keeping_the_old_count"],
      },
      {
        name: "earlier spends are forgotten",
        find: "current.cap.spent + leaving",
        replace: "leaving",
        killedBy: ["withdraw_adds_to_what_was_spent_today"],
      },
      {
        name: "the count never starts over",
        find: "        } else {\n          leaving\n        }",
        replace: "        } else {\n          current.cap.spent + leaving\n        }",
        killedBy: ["withdraw_starts_a_new_count_the_next_day"],
      },
      {
        name: "the current state is read from the output",
        find: "expect current: PocketState = withdrawal.own_withdrawal_data_in(",
        replace: "expect current: PocketState = withdrawal.own_withdrawal_data(",
        killedBy: ["withdraw_accepts_a_payment_to_a_listed_supplier_within_the_cap"],
      },
      {
        name: "publish approves every certificate",
        find: "withdrawal.reference_publish(",
        replace: "approve_all(",
        append: APPROVE_ALL,
        killedBy: ["publish_rejects_unregistration_while_still_listed", "publish_rejects_registration_with_a_count"],
      },
    ],
  },
  deposit_from_safe: {
    file: "validators/kaja/deposit_from_safe.ak",
    tests: "kaja/subscription_gate",
    mutants: [
      { file: "lib/kaja/billing.ak", name: "a script losing the asset offsets the pocket gaining it", find: "      if net > 0 {\n        total + net\n      } else {\n        total\n      }", replace: "      total + net", killedBy: ["deposit_rejects_tusd_moved_in_from_another_script"] },
      { name: "anything may be deposited", find: "added <= 0 || and {", replace: "True || and {", killedBy: ["deposit_rejects_tusd_from_outside_the_safe", "deposit_rejects_a_safe_giving_one_unit_less"] },
      { name: "ADA needs the safe too", find: "added <= 0 || and {", replace: "False || and {", killedBy: ["deposit_accepts_ada_alone_without_the_safe"] },
      { name: "the safe may give less", find: "(safe_outflow(tx, safe, safe_token_name, asset_policy, asset_name) >= net_into_other_scripts(", replace: "(safe_outflow(tx, safe, safe_token_name, asset_policy, asset_name) + 1 >= net_into_other_scripts(", killedBy: ["deposit_rejects_a_safe_giving_one_unit_less"] },
      { name: "the marker is not checked", find: "    withdrawal.reference_withdraw(\n      self,", replace: "    rule_only(\n      self,", append: RULE_ONLY, killedBy: ["deposit_rejects_a_rewritten_marker"] },
    ],
  },
  scheduled_payment: {
    file: "validators/kaja/scheduled_payment.ak",
    tests: "kaja/scheduled_payment",
    mutants: [
      { name: "a negative ada_each", find: "(s.ada_each >= 0)?,", replace: "True,", killedBy: ["execute_rejects_a_negative_ada_each"] },
      { name: "the rest ignores ada_each", find: "assets.lovelace_of(next.value) >= assets.lovelace_of(input.value) - s.ada_each)?,", replace: "assets.lovelace_of(next.value) >= assets.lovelace_of(input.value))?,", killedBy: ["execute_releases_ada_each_for_the_beneficiary_and_the_fee"] },
      { name: "the rest may release more than ada_each", find: "assets.lovelace_of(next.value) >= assets.lovelace_of(input.value) - s.ada_each)?,", replace: "assets.lovelace_of(next.value) >= assets.lovelace_of(input.value) - s.ada_each - 1)?,", killedBy: ["execute_rejects_releasing_more_than_ada_each"] },
      { name: "the last gives back all the ADA", find: "(assets.lovelace_of(back) >= assets.lovelace_of(input.value) - s.ada_each)?,", replace: "(assets.lovelace_of(back) >= assets.lovelace_of(input.value))?,", killedBy: ["execute_gives_back_all_but_ada_each_after_the_last"] },
      { name: "the last may keep more than ada_each", find: "(assets.lovelace_of(back) >= assets.lovelace_of(input.value) - s.ada_each)?,", replace: "(assets.lovelace_of(back) >= assets.lovelace_of(input.value) - s.ada_each - 1)?,", killedBy: ["execute_rejects_keeping_more_than_ada_each_after_the_last"] },
      { name: "anyone cancels", find: "      Cancel ->\n        authorization.is_authorized(\n          s.owner.payment_credential,\n          self.extra_signatories,\n          self.withdrawals,\n        )", replace: "      Cancel -> True", killedBy: ["cancel_rejects_anyone_else"] },
      { name: "a script owner cannot cancel", find: "          self.extra_signatories,\n          self.withdrawals,\n        )", replace: "          self.extra_signatories,\n          [],\n        )", killedBy: ["cancel_by_a_script_owner_that_was_invoked"] },
      { name: "two schedules at once", find: "(own_inputs == 1)?,", replace: "(own_inputs >= 1)?,", killedBy: ["execute_rejects_two_schedules_at_once"] },
      { name: "this script as beneficiary", find: "(s.beneficiary != own_address)?,", replace: "True,", killedBy: ["execute_rejects_this_script_as_beneficiary"] },
      { name: "the owner as beneficiary", find: "(s.beneficiary != s.owner)?,", replace: "True,", killedBy: ["execute_rejects_the_owner_as_beneficiary"] },
      { name: "an amount of zero", find: "(s.amount > 0)?,", replace: "(s.amount >= 0)?,", killedBy: ["execute_rejects_an_amount_of_zero"] },
      { name: "nothing left", find: "(s.remaining >= 1)?,", replace: "True,", killedBy: ["execute_rejects_no_installment_left"] },
      { name: "one millisecond early", find: "(now >= s.due)?,", replace: "(now + 1 >= s.due)?,", killedBy: ["execute_rejects_an_installment_before_it_is_due"] },
      { name: "paying more than is held", find: "(held >= s.amount)?,", replace: "True,", killedBy: ["execute_rejects_paying_more_than_is_held"] },
      { name: "one unit less", find: "(paid >= s.amount)?,", replace: "(paid + 1 >= s.amount)?,", killedBy: ["execute_rejects_paying_one_unit_less"] },
      { name: "any address with the key", find: "if o.address == s.beneficiary && o.datum == InlineDatum(tag) {", replace: "if o.address.payment_credential == s.beneficiary.payment_credential && o.datum == InlineDatum(tag) {", killedBy: ["execute_rejects_paying_another_address"] },
      { name: "a period of zero", find: "(s.every > 0)?,", replace: "True,", killedBy: ["execute_rejects_a_period_of_zero"] },
      { name: "the next schedule is not checked", find: "(after == Schedule { ..s, due: s.due + s.every, remaining: s.remaining - 1 })?,", replace: "True,", killedBy: ["execute_rejects_a_wrong_next_date", "execute_rejects_keeping_the_count", "execute_rejects_a_new_beneficiary"] },
      { name: "the deposit may leave", find: "(assets.lovelace_of(next.value) >= assets.lovelace_of(input.value) - s.ada_each)?,", replace: "(assets.lovelace_of(next.value) + 1 >= assets.lovelace_of(input.value) - s.ada_each)?,", killedBy: ["execute_rejects_taking_ada_from_the_rest"] },
      { name: "part of the rest may leave", find: "    (assets.quantity_of(next.value, s.asset_policy, s.asset_name) >= assets.quantity_of(", replace: "    (assets.quantity_of(next.value, s.asset_policy, s.asset_name) + 1 >= assets.quantity_of(", killedBy: ["execute_rejects_keeping_part_of_the_rest"] },
      { name: "the owner's deposit may stay behind", find: "(assets.lovelace_of(back) >= assets.lovelace_of(input.value) - s.ada_each)?,", replace: "(assets.lovelace_of(back) + 1 >= assets.lovelace_of(input.value) - s.ada_each)?,", killedBy: ["execute_rejects_keeping_the_deposit_after_the_last"] },
      { name: "leftover tokens may stay behind", find: "    (assets.quantity_of(back, s.asset_policy, s.asset_name) >= assets.quantity_of(", replace: "    (assets.quantity_of(back, s.asset_policy, s.asset_name) >= 0 * assets.quantity_of(", killedBy: ["execute_rejects_keeping_leftover_tokens_after_the_last"] },
      { name: "a payment need not name its schedule", find: "if o.address == s.beneficiary && o.datum == InlineDatum(tag) {", replace: "if o.address == s.beneficiary {", killedBy: ["execute_rejects_a_payment_naming_no_schedule", "execute_rejects_a_payment_naming_another_schedule"] },
      { name: "what goes back need not name its schedule", find: "    fn(o) { o.address == owner && o.datum == InlineDatum(tag) },", replace: "    fn(o) { o.address == owner },", killedBy: ["execute_rejects_giving_back_without_naming_the_schedule"] },
      { name: "the rest may lose other tokens", find: "    holds_all(next.value, other_tokens(input, s))?,", replace: "    True,", killedBy: ["execute_rejects_taking_another_token"] },
      { name: "the last may keep other tokens", find: "    holds_all(back, other_tokens(input, s))?,", replace: "    True,", killedBy: ["execute_rejects_keeping_another_token_after_the_last"] },
      { name: "the rest may be split", find: "  expect [next] = list.filter(outputs, fn(o) { o.address == own_address })", replace: "  expect [next, ..] = list.filter(outputs, fn(o) { o.address == own_address })", killedBy: ["execute_rejects_splitting_the_rest"] },
    ],
  },
  script_store: {
    file: "validators/kaja/script_store.ak",
    tests: "kaja/script_store",
    mutants: [
      {
        name: "anyone may spend",
        find: "authorization.is_authorized(owner, self.extra_signatories, self.withdrawals)",
        replace: "True",
        killedBy: [
          "spend_rejects_another_signature",
          "spend_rejects_a_script_owner_that_was_not_invoked",
        ],
      },
      {
        name: "a script owner cannot approve",
        find: "authorization.is_authorized(owner, self.extra_signatories, self.withdrawals)",
        replace: "authorization.is_authorized(owner, self.extra_signatories, [])",
        killedBy: ["spend_accepts_a_script_owner_that_was_invoked"],
      },
      {
        name: "an output without a datum is anyone's",
        find: "expect Some(owner) = owner\n    authorization.is_authorized(owner, self.extra_signatories, self.withdrawals)",
        replace:
          "when owner is {\n      Some(owner) ->\n        authorization.is_authorized(owner, self.extra_signatories, self.withdrawals)\n      None -> True\n    }",
        killedBy: ["spend_rejects_an_output_without_a_datum"],
      },
    ],
  },
};

const jobs = Math.max(1, Number(process.env.MUTATION_JOBS ?? "2") || 2);

/** Run `aiken check` on one module in `dir`; resolve to the names of the failing tests. */
function failingTests(dir, module) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("aiken", ["check", "--seed", "42", "-m", module], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", () => {
      const start = stdout.indexOf("{");
      const end = stdout.lastIndexOf("}");
      if (start === -1 || end === -1) {
        // No test report at all: the code did not compile.
        resolvePromise({ compiled: false, output: stderr.trim() || stdout.trim() });
        return;
      }
      const report = JSON.parse(stdout.slice(start, end + 1));
      const tests = report.modules.flatMap((m) => m.tests);
      resolvePromise({
        compiled: true,
        total: tests.length,
        failing: tests.filter((t) => t.status !== "pass").map((t) => t.title),
      });
    });
  });
}

/** Every scratch copy made, removed on exit: also on Ctrl-C or when killed. */
const scratchDirs = new Set();
const cleanUp = () => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
  scratchDirs.clear();
};
process.on("exit", cleanUp);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(130);
  });
}

/** A scratch copy of this component, including the dependencies already fetched. */
function scratchCopy() {
  const dir = mkdtempSync(join(tmpdir(), "kaja-mutants-"));
  scratchDirs.add(dir);
  cpSync(componentDir, dir, { recursive: true });
  return dir;
}

async function checkRule(ruleName, rule, dirs) {
  // A mutant may break a shared library file instead of the rule's own (`file`).
  const sources = new Map();
  const sourceOf = (file) => {
    if (!sources.has(file)) sources.set(file, readFileSync(join(componentDir, file), "utf-8"));
    return sources.get(file);
  };
  const results = [];

  const baseline = await failingTests(dirs[0], rule.tests);
  if (!baseline.compiled || baseline.failing.length > 0) {
    throw new Error(
      `${ruleName}: the unmodified tests must pass before mutating.\n` +
        (baseline.compiled ? baseline.failing.join("\n") : baseline.output),
    );
  }

  const queue = rule.mutants.map((mutant, index) => ({ mutant, index }));
  await Promise.all(
    dirs.map(async (dir) => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        const { mutant, index } = next;
        const file = mutant.file ?? rule.file;
        const target = join(dir, file);
        const original = sourceOf(file);
        const occurrences = original.split(mutant.find).length - 1;
        if (occurrences !== 1) {
          results[index] = {
            mutant,
            error: `its text occurs ${occurrences} times in ${file}; update the mutant`,
          };
          continue;
        }
        writeFileSync(
          target,
          original.replace(mutant.find, mutant.replace) + (mutant.append ?? ""),
        );
        const outcome = await failingTests(dir, rule.tests);
        writeFileSync(target, original);
        if (!outcome.compiled) {
          results[index] = { mutant, error: `does not compile:\n${outcome.output}` };
          continue;
        }
        const missed = mutant.killedBy.filter((test) => !outcome.failing.includes(test));
        results[index] = { mutant, failing: outcome.failing, missed };
      }
    }),
  );
  return { total: baseline.total, results };
}

async function main() {
  const selected = process.argv.slice(2);
  const unknown = selected.filter((name) => !(name in RULES));
  if (unknown.length > 0) {
    console.error(`Unknown rule(s): ${unknown.join(", ")}. Known: ${Object.keys(RULES).join(", ")}`);
    process.exit(2);
  }
  const names = selected.length > 0 ? selected : Object.keys(RULES);

  const dirs = Array.from({ length: jobs }, scratchCopy);
  let bad = 0;
  try {
    for (const name of names) {
      const rule = RULES[name];
      const { total, results } = await checkRule(name, rule, dirs);
      console.log(`\n${name}: ${rule.mutants.length} mutants against ${total} tests (${rule.file})`);
      for (const { mutant, error, failing, missed } of results) {
        if (error !== undefined) {
          bad++;
          console.log(`  ✗ INVALID   ${mutant.name}: ${error}`);
        } else if (failing.length === 0) {
          bad++;
          console.log(`  ✗ SURVIVED  ${mutant.name}: no test noticed`);
        } else if (missed.length > 0) {
          bad++;
          console.log(`  ✗ MISSED    ${mutant.name}: expected to fail but passed: ${missed.join(", ")}`);
        } else {
          const others = failing.length - mutant.killedBy.length;
          console.log(
            `  ✓ killed    ${mutant.name}\n` +
              `              by ${mutant.killedBy.join(", ")}` +
              (others > 0 ? ` (and ${others} more)` : ""),
          );
        }
      }
    }
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }

  if (bad > 0) {
    console.error(`\n${bad} mutant(s) not killed as declared.`);
    process.exit(1);
  }
  console.log("\nEvery mutant was killed by the tests named for it.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
