# Kaja

**Castellano** · [English](#english)

## El problema

El dueño de un negocio que trabaja en dólares tiene encargados que pagan a
proveedores: la distribuidora, el alquiler, el que trae el pan. Cuando no
está en el local, tiene dos opciones. Hacer él cada pago, y el proveedor
espera. O darle a alguien la clave del banco o la plata en mano, y ahí el
único límite es la confianza. Cuando algo sale mal, se entera tarde.

## La solución

Kaja es la caja del negocio en la red de Cardano. El dueño tiene su **caja**
y a cada encargado le da un **bolsillo** con reglas que no dependen de la
confianza: las cumple la red.

- **Tope por día**: el encargado no puede sacar más de lo que el dueño fijó.
- **Sólo a proveedores aprobados**: a cualquier otro, no.
- **Freno**: un toque y ningún encargado puede pagar nada.
- **Pedido de aprobación**: lo que se pasa del tope, el encargado lo pide y el
  dueño lo aprueba o lo rechaza desde el celular.
- **Pagos programados**: alquiler, sueldos y proveedores fijos se pagan solos
  en su fecha, y la plata sólo puede ir a quien eligió el dueño.
- **Pagar por link**: a cualquiera, aunque no tenga cuenta; lo recibe con un
  toque y, si nadie lo cobra, el dueño recupera la plata.

La plata nunca sale del control del dueño: Kaja no la custodia. El dueño
puede cerrar un bolsillo y llevarse todo en una sola operación, siempre.

## La demo, en 5 pasos (red de prueba, desde el celular)

1. **Entrar.** Sin cuenta: la caja queda abierta en segundos con 1.000 dólares
   de prueba, contactos de prueba y una agenda de ejemplo.
2. **Pagar.** Elegís «Distribuidora Sur», ves su ficha, pagás 25 USD con una
   descripción. El movimiento muestra quién lo hizo y la comisión de red.
3. **Sumar un encargado** (de prueba). Ves su código de 4 dígitos, tocás
   «Coincide» y le das un bolsillo con tope diario. Paga dentro del tope y
   después te pide aprobar algo que se pasa: lo aprobás desde el panel.
4. **Freno.** Un toque y el encargado ya no puede pagar.
5. **Agenda y link.** Un pago semanal vence a los pocos minutos y se paga
   solo. Y a quien sólo tiene alias de banco, le mandás un link por WhatsApp.

## Quién paga y cuánto

El cliente es el dueño. Kaja cobra una **suscripción por caja**, y nada más:
ninguna comisión sobre los pagos.

- **10 USD por período de 30 días** (períodos fijos, no meses del
  calendario), el **primer período gratis**.
- **+5 USD por cada 6.000 USD** del dólar digital que salen de la caja hacia
  otros contratos en el período: bolsillos, pagos programados y pagos por
  link (cada contrato se cuenta por separado, sólo donde recibe).
- **Se cobra solo** desde la caja, sin tarjeta ni plan que elegir.
- **7 días de gracia**: pasado el período pago, los encargados siguen 7 días;
  después se frenan hasta que el dueño paga. El dueño nunca queda bloqueado.
- **Aviso de 30 días** antes de cualquier cambio de precio, con **techos fijos**
  en cada caja que ningún cambio puede superar.

Los precios viven en la red (un Settings de ContractsLibrary), así que
cualquier cambio queda a la vista 30 días antes de valer.

## Números medidos

Comisiones de red de cada operación, en ADA, medidas en preprod o en la red
local con los parámetros de preprod:

| Operación | Comisión de red |
|---|---|
| Pago del encargado desde su bolsillo (todas las reglas en un solo script) | 0,50–0,51 ADA |
| Pago del dueño desde la caja | 0,50 ADA |
| Mandar por link | 0,51 ADA |
| Cobrar un link (la paga el link, no quien lo recibe) | 0,18 ADA |
| Recuperar un link a la caja | 0,41 ADA |

Unir las cinco reglas del bolsillo en un solo script bajó el pago del
encargado de 0,75–0,78 ADA a 0,50–0,51 ADA, un tercio menos.

Abrir la caja: el panel aparece al instante y la caja se prepara de fondo,
en cuatro transacciones en vez de ocho una detrás de otra.

## Seguridad

- Cada regla tiene tests de lo que debe pasar y de lo que debe fallar, con
  propiedades y casos de ataque; corren con `just test`, junto con las pruebas
  de punta a punta en una red local.
- Cada test está comprobado por **mutación**: se rompe cada condición del
  contrato, de a una, y el test que la cuida tiene que fallar. Todas las
  mutaciones se detectan.
- **Tres revisiones con ojos de atacante** (11 y 12 de diciembre): los
  hallazgos reales (entre ellos, un bolsillo que podía nacer con plata sin
  pasar por la caja, una forma de gastarle ADA a quien ejecuta los pagos
  programados y una forma de esconder carga a la suscripción) quedaron
  corregidos, cada uno con su test y sus mutaciones (spec, §10).
- Modelo de amenazas y especificación completa en `spec/kaja.md`.

## Por qué ahora

La auditoría DeFi de AlphaGrowth citada en el inicio del concurso pone a
Cardano en 51,3/100, con «Multisig & treasury» en 43,8 y «Wallets» en 50,0,
entre sus categorías más flojas, y propone justamente «cuentas inteligentes
para negocios» y «tesorería y sueldos de un equipo». El dólar digital que
hace falta ya está: USDCx funciona en la red principal de Cardano desde el
27 de febrero de 2026.

## Camino a la red principal

1. Cambiar el dólar de prueba por uno real (USDCx): la moneda de la caja ya es
   un parámetro, no hay que tocar las reglas.
2. Un proveedor de acceso a la red con su clave en nuestro servidor, como hoy.
3. Fondear al que ejecuta los pagos programados: cada cuota ya trae su ADA.
4. Una auditoría externa de los contratos antes de mover plata real.
5. Publicar los precios en un Settings operado por el protocolo, con el
   mismo aviso de 30 días.

---

<a id="english"></a>

# Kaja (English)

## The problem

The owner of a business that runs on dollars has managers who pay
suppliers: the distributor, the rent, the bakery. When the owner is away,
there are two options. Make every payment personally, and suppliers wait. Or
hand someone the bank login or the cash, and trust is the only limit. When
something goes wrong, the owner finds out late.

## The solution

Kaja is the business's safe on Cardano. The owner has a **safe** and gives each
manager a **pocket** with rules the network enforces, not trust:

- **A daily cap**: a manager cannot take out more than the owner set.
- **Approved suppliers only**: nobody else.
- **A brake**: one tap and no manager can pay anything.
- **Approval requests**: anything over the cap, the manager asks for, and the
  owner approves or rejects from the phone.
- **Scheduled payments**: rent, wages and regular suppliers pay themselves on
  their date, and the money can only reach whoever the owner chose.
- **Pay by link**: anyone, even without an account, receives it with one tap;
  if nobody does, the owner takes the money back.

The money never leaves the owner's control: Kaja does not hold it. The owner
can always close a pocket and take everything in one operation.

## The demo, in 5 steps (test network, from a phone)

1. **Enter.** No account: the safe opens in seconds with 1,000 test dollars,
   test contacts and a sample schedule.
2. **Pay.** Pick "Distribuidora Sur", see their card, pay 25 USD with a note.
   The movement shows who made it and the network fee.
3. **Add a manager** (a test one). See their 4-digit code, tap "It matches" and
   give them a pocket with a daily cap. They pay within it, then ask you to
   approve one that goes over: you approve it from the panel.
4. **Brake.** One tap and the manager cannot pay.
5. **Schedule and link.** A weekly payment comes due within minutes and pays
   itself. And someone with only a bank alias gets a link over WhatsApp.

## Who pays, and how much

The customer is the owner. Kaja charges a **subscription per safe**, and
nothing else: no share of payments.

- **10 USD per 30-day period** (fixed periods, not calendar months), the
  **first period free**.
- **+5 USD for every 6,000 USD** of the stablecoin that leaves the safe into
  other scripts in the period: pockets, scheduled payments and payment links
  (each script counted on its own, only where it gains).
- **Collected automatically** from the safe: no card, no plan to choose.
- **7 days of grace**: after the paid period, managers keep paying for 7 days;
  then they stop until the owner pays. The owner is never stopped.
- **30 days' notice** before any price change, under **fixed ceilings** in each
  safe that no change can exceed.

The prices live on chain (a ContractsLibrary Settings instance), so any change
is visible for 30 days before it applies.

## Measured numbers

Network fees per operation, in ADA, measured on preprod or on a local devnet
with preprod's fee parameters:

| Operation | Network fee |
|---|---|
| A manager's payment from their pocket (all its rules in one script) | 0.50–0.51 ADA |
| The owner's payment from the safe | 0.50 ADA |
| Sending by link | 0.51 ADA |
| Receiving a link (paid by the link, not by whoever receives it) | 0.18 ADA |
| Taking a link back into the safe | 0.41 ADA |

Joining a pocket's five rules into one script took a manager's payment from
0.75–0.78 ADA to 0.50–0.51 ADA, a third less.

Opening the safe: the panel shows at once and the safe is prepared in the
background, in four transactions instead of eight one after another.

## Security

- Every rule has tests of what must pass and what must fail, with properties
  and attack cases; they run with `just test`, with the end-to-end tests on a
  local devnet.
- Every test is checked by **mutation**: each condition of the contract is
  broken in turn, and the test that guards it must fail. Every mutant is
  caught.
- **Three attacker's reviews** (11 and 12 December): the real findings
  (among them, a pocket that could be created with money that never went
  through the safe, a way to spend the ADA of whoever executes scheduled
  payments, and a way to hide a load from the subscription) are fixed, each
  with its test and mutants (spec, §10).
- Threat model and full specification in `spec/kaja.md`.

## Why now

AlphaGrowth's DeFi audit, cited at the competition's kickoff, scores Cardano
51.3/100, with "Multisig & treasury" at 43.8 and "Wallets" at 50.0 among its
weakest categories, and suggests "business smart accounts" and "team treasury
and payroll". The digital dollar is there: USDCx has been live on Cardano
mainnet since 27 February 2026.

## Path to mainnet

1. Replace the test dollar with a real one (USDCx): a safe's currency is
   already a parameter; the rules do not change.
2. A chain provider with its key on our server, as today.
3. Fund the executor of scheduled payments: each installment already carries
   its ADA.
4. An external audit of the contracts before real money moves.
5. Publish the prices in a Settings instance the protocol operates, with the
   same 30 days' notice.
