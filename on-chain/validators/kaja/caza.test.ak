//// Caceria de errores on-chain (12-dic). Tests de ataque.
//// `test x()`        -> el ataque PASA (hallazgo o comportamiento documentado)
//// `test x() fail`   -> el ataque es RECHAZADO (defensa confirmada)

use aiken/collection/list as aiken_list
use aiken/crypto.{ScriptHash}
use aiken/fuzz
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{
  Address, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{AssetName}
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, Publish, Transaction, placeholder,
}
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types.{WalletDatum}
use giftcard
use helpers
use kaja/billing.{SubState}
use kaja/daily_cap_token.{CapState}
use kaja/deposit_from_safe
use kaja/fixtures.{
  key_output, manager_key, output_reference, owner_key, pause_settings_input,
  pocket_hash, pocket_token_name, stranger_key, supplier_key, tusd, tusd_name,
  tusd_policy, wallet_output,
}
use kaja/legacy/scheduled_payment_v0
use kaja/pocket_rules.{PocketState}
use kaja/scheduled_payment.{Execute, Schedule}
use kaja/subscription

// ================================================================ comunes

const safe_hash: ScriptHash =
  #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

const safe_token_name: AssetName = "safe"

const sub_hash: ScriptHash =
  #"d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6d6"

const fee_cap_hash: ScriptHash =
  #"d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7"

const price_policy = #"c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7"

const protocol_key = #"a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5"

const day = 86_400_000

const hour = 3_600_000

const minute = 60_000

const period = 30 * day

const base = 10_000_000

const lot_size = 6_000_000_000

const lot_price = 5_000_000

fn window(from: Int, until: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(from), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: Finite(until),
      is_inclusive: False,
    },
  }
}

fn zero() -> Data {
  let d: Data = 0
  d
}

fn sub_data(s: SubState) -> Data {
  let d: Data = s
  d
}

fn safe_with(spenders: Pairs<ScriptHash, Data>, tusd_q: Int) -> Output {
  wallet_output(
    safe_hash,
    safe_token_name,
    assets.merge(assets.from_lovelace(100_000_000), tusd(tusd_q)),
    spenders,
  )
}

fn publish_sub(cert, tx: Transaction) -> Bool {
  subscription.subscription.publish(
    Script(safe_hash),
    safe_token_name,
    tusd_policy,
    tusd_name,
    price_policy,
    "settings",
    base,
    lot_price,
    lot_size,
    period,
    0,
    from_verification_key(protocol_key),
    Void,
    cert,
    tx,
  )
}

// ================================================================ H1
// SUSCRIPCION: el duenio saca la regla `subscription` de la caja
// (UpdatePermissions) y la vuelve a poner en otra tx: `publish` acepta un
// estado nuevo con "pagado hasta" = ahora + 30 dias, sin cobrar nada, y sin
// que se este creando la caja. Repetible todos los meses: el mes gratis
// inicial se vuelve infinito, y ademas el contador de volumen (loaded) vuelve
// a cero en medio del periodo.

const now = 1_000 * period + 20 * day

/// Lo que tenia la caja: suscripcion vencida hace 5 dias, 5.999 tUSD cargados
/// en el periodo (a un paso del siguiente lote).
fn lapsed() -> SubState {
  SubState {
    paid_until: now - 5 * day,
    period_end: 1_001 * period,
    loaded: 5_999_000_000,
    lots_paid: 0,
  }
}

fn fresh() -> SubState {
  SubState {
    paid_until: now + 5 * minute - 1 + period,
    period_end: 0,
    loaded: 0,
    lots_paid: 0,
  }
}

/// tx1: el duenio quita la regla (des-registro de su credencial).
fn tx_remove() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: safe_with(
          [Pair(fee_cap_hash, zero()), Pair(sub_hash, sub_data(lapsed()))],
          1_000_000_000,
        ),
      },
    ],
    outputs: [safe_with([Pair(fee_cap_hash, zero())], 1_000_000_000)],
    certificates: [
      UnregisterCredential { credential: Script(sub_hash), refund: Never },
    ],
    extra_signatories: [owner_key],
    validity_range: window(now - minute, now),
  }
}

/// tx2: el duenio la vuelve a agregar, con estado "inicial".
fn tx_readd() -> Transaction {
  let cert = RegisterCredential { credential: Script(sub_hash), deposit: Never }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: safe_with([Pair(fee_cap_hash, zero())], 1_000_000_000),
      },
    ],
    outputs: [
      safe_with(
        [Pair(fee_cap_hash, zero()), Pair(sub_hash, sub_data(fresh()))],
        1_000_000_000,
      ),
    ],
    certificates: [cert],
    redeemers: [Pair(Publish { at: 0, certificate: cert }, zero())],
    extra_signatories: [owner_key],
    validity_range: window(now, now + 5 * minute),
  }
}

// ARREGLADO: el registro exige la creacion de la caja (mint de su token).
/// CONFIRMADO: las dos `publish` de la regla aceptan, y las condiciones de
/// UpdatePermissions de la billetera de la libreria tambien.
test h1_suscripcion_se_reinicia_con_mes_gratis_rechazado() fail {
  let old1: Pairs<ScriptHash, Data> = [
    Pair(fee_cap_hash, zero()),
    Pair(sub_hash, sub_data(lapsed())),
  ]
  let new1: Pairs<ScriptHash, Data> = [Pair(fee_cap_hash, zero())]
  let old2 = new1
  let new2: Pairs<ScriptHash, Data> = [
    Pair(fee_cap_hash, zero()),
    Pair(sub_hash, sub_data(fresh())),
  ]
  and {
    // tx1
    publish_sub(
      UnregisterCredential { credential: Script(sub_hash), refund: Never },
      tx_remove(),
    ),
    checks.withdrawals_removed_unregistered(old1, new1, tx_remove()),
    checks.withdrawals_kept_unchanged(old1, new1),
    checks.withdrawals_stay_registered(new1, tx_remove()),
    // tx2
    publish_sub(
      RegisterCredential { credential: Script(sub_hash), deposit: Never },
      tx_readd(),
    ),
    checks.withdrawals_added_published(old2, new2, tx_readd()),
    checks.withdrawals_kept_unchanged(old2, new2),
    checks.withdrawals_stay_registered(new2, tx_readd()),
    // y el resultado: pagado hasta dentro de 30 dias, sin pagar.
    fresh().paid_until > now + period - minute,
  }
}

// ARREGLADO: el mes gratis cuenta desde el inicio del rango.
/// CONFIRMADO (bajo): el mes gratis se calcula desde la cota SUPERIOR del
/// rango de validez, que el que arma la tx elige a futuro (el ledger acepta
/// hasta el horizonte, ~36 h): mes gratis + 1,5 dias.
test h1b_mes_gratis_estirado_con_cota_superior_lejana_rechazado() fail {
  let tx = Transaction {
    ..placeholder,
    outputs: [
      safe_with(
        [
          Pair(
            sub_hash,
            sub_data(
              SubState {
                paid_until: now + 36 * hour - 1 + period,
                period_end: 0,
                loaded: 0,
                lots_paid: 0,
              },
            ),
          ),
        ],
        0,
      ),
    ],
    validity_range: window(now, now + 36 * hour),
  }
  publish_sub(
    RegisterCredential { credential: Script(sub_hash), deposit: Never },
    tx,
  )
}

// ================================================================ H2
// AGENDA (scheduled_payment): doble satisfaccion entre DOS VERSIONES del
// script (la vieja, sin `ada_each`, sigue en preprod con agendas vivas) o con
// cualquier otro contrato que pague "a una direccion". `own_inputs == 1`
// solo cuenta las entradas de SU credencial; el pago al beneficiario no esta
// atado a la agenda. Un ejecutor cualquiera paga UNA cuota y se queda la otra.

const v1_script: ScriptHash =
  #"5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c"

const v0_script: ScriptHash =
  #"5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b"

const unit = 1_000_000

const rent = 1_200 * unit

const due = 1_000 * day

fn landlord() -> Address {
  from_verification_key(supplier_key)
}

fn owner() -> Address {
  from_verification_key(owner_key)
}

fn thief() -> Address {
  from_verification_key(stranger_key)
}

fn val(tokens: Int, lovelace: Int) {
  assets.merge(assets.from_lovelace(lovelace), tusd(tokens))
}

fn s1(remaining: Int) -> Schedule {
  Schedule {
    owner: owner(),
    beneficiary: landlord(),
    asset_policy: tusd_policy,
    asset_name: tusd_name,
    amount: rent,
    due,
    every: 30 * day,
    remaining,
    ada_each: 0,
  }
}

fn s0(remaining: Int) -> scheduled_payment_v0.Schedule {
  scheduled_payment_v0.Schedule {
    owner: owner(),
    beneficiary: landlord(),
    asset_policy: tusd_policy,
    asset_name: tusd_name,
    amount: rent,
    due,
    every: 30 * day,
    remaining,
  }
}

fn out(address: Address, v, d) -> Output {
  Output { address, value: v, datum: d, reference_script: None }
}

fn double_sat_tx() -> Transaction {
  let d1: Data = s1(3)
  let d0: Data = s0(3)
  let n1: Data = Schedule { ..s1(3), due: due + 30 * day, remaining: 2 }
  let n0: Data = scheduled_payment_v0.Schedule {
    ..s0(3),
    due: due + 30 * day,
    remaining: 2,
  }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: out(
          from_script(v1_script),
          val(3 * rent, 3_000_000),
          InlineDatum(d1),
        ),
      },
      Input {
        output_reference: output_reference(1),
        output: out(
          from_script(v0_script),
          val(3 * rent, 3_000_000),
          InlineDatum(d0),
        ),
      },
    ],
    outputs: [
      // UNA sola cuota al locador...
      out(landlord(), tusd(rent), NoDatum),
      out(from_script(v1_script), val(2 * rent, 3_000_000), InlineDatum(n1)),
      out(from_script(v0_script), val(2 * rent, 3_000_000), InlineDatum(n0)),
      // ...y la otra cuota se la lleva el ejecutor.
      out(thief(), tusd(rent), NoDatum),
    ],
    validity_range: window(due, due + 600_000),
    extra_signatories: [stranger_key],
  }
}

// ARREGLADO en la version nueva: el pago tiene que nombrar su propia salida.
// La vieja (v0) sigue aceptando: el ejecutor no la ejecuta y la app la ofrece cancelar.
/// CONFIRMADO: los dos validadores aceptan la misma tx; el locador cobra una
/// cuota, las dos agendas avanzan, el ejecutor se lleva 1.200 tUSD.
test h2_agenda_doble_satisfaccion_entre_versiones_rechazado() fail {
  let tx = double_sat_tx()
  let d1 = s1(3)
  let d0 = s0(3)
  and {
    scheduled_payment.scheduled_payment.spend(
      Some(d1),
      Execute,
      output_reference(0),
      tx,
    ),
    scheduled_payment_v0.scheduled_payment_v0.spend(
      Some(d0),
      scheduled_payment_v0.Execute,
      output_reference(1),
      tx,
    ),
  }
}

// ARREGLADO: lo que vuelve al duenio tambien nombra su propia salida.
/// Lo mismo en la ULTIMA cuota: una sola salida al duenio "devuelve" el resto
/// de las dos agendas; el ejecutor se queda con el resto de una.
test h2b_agenda_doble_satisfaccion_en_la_devolucion_rechazado() fail {
  let d1: Data = s1(1)
  let d0: Data = s0(1)
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: out(
          from_script(v1_script),
          val(2 * rent, 3_000_000),
          InlineDatum(d1),
        ),
      },
      Input {
        output_reference: output_reference(1),
        output: out(
          from_script(v0_script),
          val(2 * rent, 3_000_000),
          InlineDatum(d0),
        ),
      },
    ],
    outputs: [
      out(landlord(), tusd(rent), NoDatum),
      // el duenio recibe el resto de UNA agenda (1.200 tUSD + 3 ADA)
      out(owner(), val(rent, 3_000_000), NoDatum),
      // el ejecutor: la otra cuota y el otro resto
      out(thief(), val(2 * rent, 3_000_000), NoDatum),
    ],
    validity_range: window(due, due + 600_000),
  }
  and {
    scheduled_payment.scheduled_payment.spend(
      Some(s1(1)),
      Execute,
      output_reference(0),
      tx,
    ),
    scheduled_payment_v0.scheduled_payment_v0.spend(
      Some(s0(1)),
      scheduled_payment_v0.Execute,
      output_reference(1),
      tx,
    ),
  }
}

/// Defensa confirmada: dos agendas de la MISMA version no se pueden juntar.
test h2c_misma_version_dos_agendas_rechazado() fail {
  let d1: Data = s1(3)
  let n1: Data = Schedule { ..s1(3), due: due + 30 * day, remaining: 2 }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: out(
          from_script(v1_script),
          val(3 * rent, 3_000_000),
          InlineDatum(d1),
        ),
      },
      Input {
        output_reference: output_reference(1),
        output: out(
          from_script(v1_script),
          val(3 * rent, 3_000_000),
          InlineDatum(d1),
        ),
      },
    ],
    outputs: [
      out(landlord(), tusd(rent), NoDatum),
      out(from_script(v1_script), val(2 * rent, 3_000_000), InlineDatum(n1)),
      out(thief(), val(3 * rent, 3_000_000), NoDatum),
    ],
    validity_range: window(due, due + 600_000),
  }
  scheduled_payment.scheduled_payment.spend(
    Some(s1(3)),
    Execute,
    output_reference(0),
    tx,
  )
}

// ARREGLADO: la continuacion conserva todo lo demas.
/// CONFIRMADO (bajo): cualquier token que no sea el activo de la agenda ni ADA
/// (p. ej. tARS que el duenio puso por error, o tokens con valor) se lo lleva
/// el primer ejecutor.
test h2d_agenda_ejecutor_se_lleva_otros_tokens_rechazado() fail {
  let other = assets.from_asset(
    #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1",
    "tARS",
    500 * unit,
  )
  let d1: Data = s1(3)
  let n1: Data = Schedule { ..s1(3), due: due + 30 * day, remaining: 2 }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: out(
          from_script(v1_script),
          assets.merge(val(3 * rent, 3_000_000), other),
          InlineDatum(d1),
        ),
      },
    ],
    outputs: [
      out(landlord(), tusd(rent), NoDatum),
      out(from_script(v1_script), val(2 * rent, 3_000_000), InlineDatum(n1)),
      out(thief(), other, NoDatum),
    ],
    validity_range: window(due, due + 600_000),
  }
  scheduled_payment.scheduled_payment.spend(
    Some(s1(3)),
    Execute,
    output_reference(0),
    tx,
  )
}

// ================================================================ H3
// giftcard (plantilla de ejemplo): `redeem` no mira cuantas entradas propias
// hay; quemar UNA tarjeta libera TODAS las salidas del script en la misma tx.

// ARREGLADO: una quema libera una sola salida (en la plantilla de ejemplo).
/// CONFIRMADO: dos entradas de `redeem`, una sola quema: las dos aceptan.
test h3_giftcard_una_quema_libera_dos_utxos_rechazado() fail {
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(helpers.test_policy_id, helpers.test_token_name, -1),
  }
    |> helpers.with_settings(False)
  let run = fn(i) {
    giftcard.redeem.spend(
      helpers.test_token_name,
      helpers.test_policy_id,
      helpers.test_settings_policy,
      helpers.test_settings_token_name,
      None,
      "",
      output_reference(i),
      tx,
    )
  }
  run(0) && run(1)
}

// ================================================================ defensas
// Ataques que el codigo RECHAZA (fail = rechazado).

const rules_hash: ScriptHash =
  #"d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9d9"

const offset = 3 * hour

const today = 20_834 * day + offset

const tomorrow = today + day

const noon = today + 12 * hour

const cap = 50_000_000

fn pstate(spent: Int, period_end: Int) -> Data {
  let s: Data = PocketState {
    cap: CapState { period_end, spent },
    suppliers: [from_verification_key(supplier_key)],
  }
  s
}

fn safe_ref() -> Input {
  Input {
    output_reference: output_reference(7),
    output: safe_with(
      [
        Pair(
          sub_hash,
          sub_data(
            SubState {
              paid_until: tomorrow + day,
              period_end: 0,
              loaded: 0,
              lots_paid: 0,
            },
          ),
        ),
      ],
      0,
    ),
  }
}

fn pocket(tusd_q: Int, lovelace: Int, st: Data) -> Output {
  wallet_output(
    pocket_hash,
    pocket_token_name,
    val(tusd_q, lovelace),
    [Pair(rules_hash, st)],
  )
}

fn rules(tx: Transaction) -> Bool {
  pocket_rules.pocket_rules.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    tusd_policy,
    tusd_name,
    cap,
    day,
    offset,
    fixtures.pause_settings_policy,
    fixtures.pause_settings_token_name,
    hour,
    safe_hash,
    safe_token_name,
    sub_hash,
    7 * day,
    5_000_000,
    VerificationKey(owner_key),
    Void,
    Script(rules_hash),
    tx,
  )
}

fn manager_tx(inputs, outputs, mint, range) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    reference_inputs: [safe_ref(), pause_settings_input(False, None)],
    outputs,
    mint,
    fee: 400_000,
    withdrawals: [Pair(Script(rules_hash), 0)],
    validity_range: range,
    extra_signatories: [manager_key],
  }
}

fn pocket_in(st: Data) -> Input {
  Input {
    output_reference: output_reference(0),
    output: pocket(1_000_000_000, 100_000_000, st),
  }
}

/// Documentado (K3 al pie de la letra): el encargado "cambia" plata suya por
/// plata del bolsillo: paga al proveedor con su tUSD y se lleva el del
/// bolsillo. Economicamente igual (mismo activo, cuenta en el tope), pasa.
test d1_encargado_canjea_su_plata_por_la_del_bolsillo() {
  let tx = manager_tx(
    [
      pocket_in(pstate(0, 0)),
      Input {
        output_reference: output_reference(3),
        output: key_output(manager_key, val(30_000_000, 5_000_000)),
      },
    ],
    [
      pocket(970_000_000, 99_600_000, pstate(30_000_000, tomorrow)),
      key_output(supplier_key, tusd(30_000_000)),
      key_output(manager_key, val(30_000_000, 5_000_000)),
    ],
    assets.zero,
    window(noon, noon + 5 * minute),
  )
  rules(tx)
}

/// Rechazado: quemar tUSD del bolsillo "tapado" con plata propia.
test d2_quemar_del_bolsillo_tapado_con_plata_propia() fail {
  let tx = manager_tx(
    [
      pocket_in(pstate(0, 0)),
      Input {
        output_reference: output_reference(3),
        output: key_output(manager_key, val(30_000_000, 5_000_000)),
      },
    ],
    [
      pocket(970_000_000, 99_600_000, pstate(30_000_000, tomorrow)),
      key_output(manager_key, val(30_000_000, 5_000_000)),
    ],
    tusd(-30_000_000),
    window(noon, noon + 5 * minute),
  )
  rules(tx)
}

/// Rechazado: rango que cruza la medianoche (cobrar al dia siguiente).
test d3_rango_que_cruza_medianoche() fail {
  let tx = manager_tx(
    [pocket_in(pstate(50_000_000, tomorrow))],
    [
      pocket(970_000_000, 99_600_000, pstate(30_000_000, tomorrow + day)),
      key_output(supplier_key, tusd(30_000_000)),
    ],
    assets.zero,
    window(tomorrow - minute, tomorrow + minute),
  )
  rules(tx)
}

/// Rechazado: rango abierto hacia arriba.
test d4_rango_abierto() fail {
  let tx = Transaction {
    ..manager_tx(
      [pocket_in(pstate(0, 0))],
      [
        pocket(970_000_000, 99_600_000, pstate(30_000_000, tomorrow)),
        key_output(supplier_key, tusd(30_000_000)),
      ],
      assets.zero,
      window(noon, noon + minute),
    ),
    validity_range: interval.after(noon),
  }
  rules(tx)
}

/// Rechazado: volver a un periodo viejo para recuperar cupo.
test d5_volver_a_un_periodo_viejo() fail {
  let tx = manager_tx(
    [pocket_in(pstate(50_000_000, tomorrow + day))],
    [
      pocket(970_000_000, 99_600_000, pstate(30_000_000, tomorrow)),
      key_output(supplier_key, tusd(30_000_000)),
    ],
    assets.zero,
    window(noon, noon + minute),
  )
  rules(tx)
}

/// Rechazado: el ADA del bolsillo a un no-proveedor (por ADA no hay tope).
test d6_ada_del_bolsillo_a_un_tercero() fail {
  let tx = manager_tx(
    [pocket_in(pstate(0, 0))],
    [
      pocket(1_000_000_000, 50_000_000, pstate(0, tomorrow)),
      key_output(manager_key, assets.from_lovelace(49_600_000)),
    ],
    assets.zero,
    window(noon, noon + minute),
  )
  rules(tx)
}

/// Rechazado: deposito en dos bolsillos, uno con plata de afuera.
test d7_deposito_desde_afuera_junto_con_uno_legitimo() fail {
  let other_pocket: ScriptHash = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"
  let p_in = fn(h) {
    Input {
      output_reference: output_reference(5),
      output: wallet_output(h, pocket_token_name, val(0, 5_000_000), []),
    }
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: safe_with([], 1_000_000_000),
      },
      p_in(pocket_hash),
      p_in(other_pocket),
      Input {
        output_reference: output_reference(3),
        output: key_output(owner_key, val(500_000_000, 5_000_000)),
      },
    ],
    outputs: [
      safe_with([], 900_000_000),
      wallet_output(
        pocket_hash,
        pocket_token_name,
        val(100_000_000, 5_000_000),
        [],
      ),
      wallet_output(
        other_pocket,
        pocket_token_name,
        val(500_000_000, 5_000_000),
        [],
      ),
    ],
  }
  // depositors stateless "0" en ambos lados
  let with_dep = fn(o: Output, h) {
    Output {
      ..o,
      datum: InlineDatum(
        WalletDatum { spenders: [], depositors: [Pair(h, zero())] },
      ),
    }
  }
  let dep_hash: ScriptHash = #"dededededededededededededededededededededededededededede"
  let tx2 = Transaction {
    ..tx,
    inputs: [
      tx.inputs |> list_at(0),
      Input {
        ..p_in(pocket_hash),
        output: with_dep(p_in(pocket_hash).output, dep_hash),
      },
      tx.inputs |> list_at(2),
      tx.inputs |> list_at(3),
    ],
    outputs: [
      tx.outputs |> list_at_o(0),
      with_dep(tx.outputs |> list_at_o(1), dep_hash),
      tx.outputs |> list_at_o(2),
    ],
  }
  deposit_from_safe.deposit_from_safe.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    safe_hash,
    safe_token_name,
    tusd_policy,
    tusd_name,
    Void,
    Script(dep_hash),
    tx2,
  )
}

fn list_at(xs: List<Input>, i: Int) -> Input {
  expect Some(x) = aiken_list.at(xs, i)
  x
}

fn list_at_o(xs: List<Output>, i: Int) -> Output {
  expect Some(x) = aiken_list.at(xs, i)
  x
}

/// Rechazado: el registro de la suscripcion con lo cargado distinto de 0.
test d8_suscripcion_registro_con_volumen() fail {
  let tx = Transaction {
    ..placeholder,
    outputs: [
      safe_with(
        [
          Pair(
            sub_hash,
            sub_data(
              SubState {
                paid_until: now,
                period_end: 0,
                loaded: 1,
                lots_paid: 0,
              },
            ),
          ),
        ],
        0,
      ),
    ],
    validity_range: window(now, now + minute),
  }
  publish_sub(
    RegisterCredential { credential: Script(sub_hash), deposit: Never },
    tx,
  )
}

/// Control positivo de d7: el mismo deposito sin plata de afuera pasa.
test d7_control_deposito_solo_desde_la_caja() {
  let dep_hash: ScriptHash = #"dededededededededededededededededededededededededededede"
  let dep_datum = InlineDatum(
    WalletDatum { spenders: [], depositors: [Pair(dep_hash, zero())] },
  )
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: safe_with([], 1_000_000_000),
      },
      Input {
        output_reference: output_reference(5),
        output: Output {
          ..wallet_output(pocket_hash, pocket_token_name, val(0, 5_000_000), []),
          datum: dep_datum,
        },
      },
    ],
    outputs: [
      safe_with([], 900_000_000),
      Output {
        ..wallet_output(
          pocket_hash,
          pocket_token_name,
          val(100_000_000, 5_000_000),
          [],
        ),
        datum: dep_datum,
      },
    ],
  }
  deposit_from_safe.deposit_from_safe.withdraw(
    Script(pocket_hash),
    pocket_token_name,
    safe_hash,
    safe_token_name,
    tusd_policy,
    tusd_name,
    Void,
    Script(dep_hash),
    tx,
  )
}

// ================================================================ propiedades

/// Escenario: lo ya gastado, el periodo guardado (ayer/hoy/maniana), el monto,
/// el comienzo y el largo del rango, y que estado escribe el atacante.
fn cap_scenario() -> Fuzzer<(Int, Int, Int, Int, Int, Int)> {
  fuzz.tuple6(
    fuzz.int_between(0, 60_000_000),
    fuzz.int_between(-1, 1),
    fuzz.int_between(0, 60_000_000),
    fuzz.int_between(-36, 36),
    fuzz.int_between(1, 48),
    fuzz.int_between(0, 3),
  )
}

fn cap_tx(sc: (Int, Int, Int, Int, Int, Int)) -> (Transaction, Bool) {
  let (before, which, amount, start_h, len_h, choice) = sc
  let stored_end = tomorrow + which * day
  let from = noon + start_h * hour
  let until = from + len_h * hour
  let day_end = ( ( from - offset ) / day + 1 ) * day + offset
  let honest = if day_end == stored_end {
    before + amount
  } else {
    amount
  }
  let written = when choice is {
    0 -> pstate(honest, day_end)
    1 -> pstate(amount, day_end)
    2 -> pstate(0, day_end)
    _ -> pstate(honest, stored_end)
  }
  let tx = manager_tx(
    [pocket_in(pstate(before, stored_end))],
    [
      pocket(1_000_000_000 - amount, 99_600_000, written),
      key_output(supplier_key, tusd(amount)),
    ],
    assets.zero,
    window(from, until),
  )
  let legit = and {
    until - 1 < day_end,
    day_end >= stored_end,
    honest <= cap,
    written == pstate(honest, day_end),
  }
  (tx, legit)
}

fn is_bad(sc) -> Bool {
  !cap_tx(sc).2nd
}

fn legit_scenario() {
  fuzz.and_then(
    fuzz.tuple4(
      fuzz.int_between(0, 50_000_000),
      fuzz.int_between(-1, 0),
      fuzz.int_between(-12, 11),
      fuzz.int_between(0, 50_000_000),
    ),
    fn(t) {
      let (before, which, start_h, amount_raw) = t
      let amount = if which == 0 {
        amount_raw % ( cap - before + 1 )
      } else {
        amount_raw
      }
      fuzz.map(
        fuzz.int_between(1, 12 - start_h),
        fn(len_h) { (before, which, amount, start_h, len_h, 0) },
      )
    },
  )
}

fn bad_scenario() {
  fuzz.such_that(cap_scenario(), is_bad)
}

/// K2/K6 en pocket_rules: todo escenario que cumple (rango en un solo dia,
/// sin volver atras, dentro del tope, contador exacto) se acepta...
test prop_pocket_rules_legitimo_se_acepta(sc via legit_scenario()) {
  let (tx, legit) = cap_tx(sc)
  legit && rules(tx)
}

/// ...y TODO escenario que viola algo (rango que cruza el dia, periodo viejo,
/// pasarse del tope, contador falso) se rechaza.
test prop_pocket_rules_violacion_se_rechaza(sc via bad_scenario()) fail {
  rules(cap_tx(sc).1st)
}

/// K13: una cuota se acepta sii el beneficiario recibe al menos el monto.
test prop_agenda_acepta_sii_paga_la_cuota(
  p via fuzz.int_between(0, 2_400_000_000),
) {
  // El pago nombra la salida de la agenda (output_reference(0)).
  let own_tag: Data = output_reference(0)
  let d1: Data = s1(3)
  let n1: Data = Schedule { ..s1(3), due: due + 30 * day, remaining: 2 }
  let kept = if p < rent {
    rent - p
  } else {
    0
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: output_reference(0),
        output: out(
          from_script(v1_script),
          val(3 * rent, 3_000_000),
          InlineDatum(d1),
        ),
      },
    ],
    outputs: [
      out(landlord(), tusd(p), InlineDatum(own_tag)),
      out(from_script(v1_script), val(2 * rent, 3_000_000), InlineDatum(n1)),
      out(thief(), tusd(kept), NoDatum),
    ],
    validity_range: window(due, due + 600_000),
  }
  let ok = scheduled_payment.scheduled_payment.spend(
    Some(s1(3)),
    Execute,
    output_reference(0),
    tx,
  )
  ok == ( p >= rent )
}
