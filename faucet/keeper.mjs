// What the executor of scheduled payments will execute: only what the script
// would accept, in the test dollar, carrying the ADA its installments need.
// Anyone can put a schedule at the script; the executor pays the network fee
// of each installment it executes, so it checks first.

/** Whether a schedule is one the executor runs, and if not, why. Mirrors `scheduled_payment`'s Execute. */
export function soundSchedule({ schedule: s, utxo }, { now, scriptAddress, unit, minAdaEach }) {
  const held = BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
  const assetUnit = s.asset.policyId + s.asset.assetName;
  if (assetUnit !== unit) return "not the test dollar";
  if (!(s.amount > 0n)) return "no amount";
  if (s.adaEach < minAdaEach) return "too little ADA for its installments";
  if (!(s.remaining >= 1)) return "no installment left";
  if (s.remaining > 1 && !(s.every > 0)) return "no period";
  if (s.beneficiary === s.owner) return "pays its owner";
  if (s.beneficiary === scriptAddress) return "pays the script";
  if (held < s.amount) return "holds less than an installment";
  if (s.due > now) return "not due";
  return null;
}

/**
 * Whether an execution costs the executor nothing: its fee and the
 * beneficiary's output ADA come out of the installment's `ada_each`.
 */
export function paysForItself(built, schedule) {
  const toBeneficiary = (built.outputs ?? [])
    .filter((o) => o.address === schedule.beneficiary)
    .reduce((t, o) => t + BigInt(o.value?.lovelace ?? o.amount?.find?.((a) => a.unit === "lovelace")?.quantity ?? 0), 0n);
  return BigInt(built.fee) + toBeneficiary <= schedule.adaEach;
}
