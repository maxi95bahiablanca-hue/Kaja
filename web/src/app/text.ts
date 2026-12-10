// The app's words, in Spanish (Argentina) and English. Same keys in both.
export type Lang = "es" | "en";

const es = {
  entry: {
    title: "La caja de tu negocio, en dólares",
    lede: "Tus encargados pagan solos, con un presupuesto por día. Vos ves todo y frenás cuando quieras.",
    google: "Entrar con Google",
    enter: "Entrar",
    wallet: "Entrar con una billetera",
    walletPick: "Elegí tu billetera",
    noWallet: "No encontramos una billetera en este navegador. Podés entrar sin billetera.",
    browser: "Sin billetera, en este navegador",
    testnet: "Red de prueba: el saldo es de prueba y no vale nada.",
    custody: "Kaja nunca guarda tu plata ni tus claves.",
    entering: "Entrando…",
  },
  onboarding: {
    title: "Abrí la caja de tu negocio",
    lede: "Le ponés nombre y listo. Tarda unos minutos: la caja queda en la red, sólo vos la movés.",
    name: "Nombre del negocio",
    namePh: "Café Central",
    open: "Abrir la caja",
    working: "Abriendo tu caja…",
    workingText: "Son varias operaciones en la red. Podés dejar esta pantalla abierta; si se corta, sigue donde quedó.",
    funding: "Cargando fondos de prueba…",
  },
  testnet: "Red de prueba · el saldo es de prueba",
  home: {
    balance: "Saldo de la caja",
    inPockets: (v: string) => `+ ${v} en bolsillos de encargados`,
    actions: { load: "Cargar", pay: "Pagar", agenda: "Agenda", team: "Equipo" },
    managers: "Tus encargados",
    seeAll: "Ver todos",
    leftToday: (cap: string) => `le quedan hoy de ${cap}`,
    noManagers: "Todavía no tenés encargados.",
    addManager: "Agregar encargado",
    movements: "Últimos movimientos",
    noMovements: "Acá vas a ver cada pago y cada carga.",
    brake: "Freno",
    brakeText: { off: "Frena todos los pagos de los encargados", on: "Frenado: los encargados no pueden pagar", starting: "Frenando…", releasing: "Soltando el freno…" },
    closed: "cerrado",
  },
  tabs: { home: "Inicio", movements: "Movimientos", agenda: "Agenda", more: "Más" },
  load: {
    title: "Cargar la caja",
    lede: "En la red de prueba cargás dólares de prueba (tUSD): no valen nada.",
    button: (v: string) => `Cargar ${v}`,
  },
  pay: {
    title: "Pagar",
    to: "A quién",
    toPh: "Nombre (opcional)",
    address: "Dirección",
    addressPh: "addr_test1…",
    from: "Desde",
    fromSafe: "La caja",
    fromPocket: (n: string) => `Bolsillo de ${n}`,
    note: "Descripción (opcional)",
    notePh: "Alquiler de diciembre",
    left: (v: string) => `te quedan ${v}`,
    button: (v: string) => `Pagar ${v}`,
    save: "Guardar como contacto",
    badAddress: "Esa no es una dirección de la red de prueba (empieza con addr_test1).",
    contacts: "Contactos",
  },
  team: {
    title: "Equipo",
    add: "Agregar encargado",
    name: "Nombre",
    namePh: "Lucía",
    address: "Dirección de su billetera",
    addressPh: "addr_test1…",
    demo: "Crear un encargado de prueba en este navegador",
    cap: "Presupuesto por día",
    supplier: "Un proveedor habilitado",
    supplierName: "Nombre del proveedor",
    supplierAddress: "Dirección del proveedor",
    create: "Dar bolsillo",
    working: "Creando el bolsillo…",
    perDay: (v: string) => `${v} por día`,
    move: "Pasar plata al bolsillo",
    moveButton: (v: string) => `Pasar ${v}`,
    suppliers: "Proveedores habilitados",
    addSupplier: "Agregar proveedor",
    remove: "Quitar",
    close: "Cerrar el bolsillo",
    closeText: "Lo que tenga vuelve a tu billetera.",
    balance: "En el bolsillo",
  },
  more: {
    title: "Más",
    subscription: "Suscripción",
    paidUntil: (d: string) => `Al día hasta el ${d}`,
    lapsed: "Vencida: se paga sola en tu próxima carga a un bolsillo",
    loaded: (v: string) => `Cargado a bolsillos este mes: ${v}`,
    nextLot: (v: string) => `Próximo escalón (+5 USD) al llegar a ${v}`,
    price: "10 USD por mes, el primero gratis; +5 USD por cada 6.000 USD que muevan tus encargados en el mes.",
    payAhead: "Pagar un mes adelantado",
    wallet: "Tu billetera",
    download: "Descargar el archivo de tu caja",
    open: "Abrir un archivo de caja",
    signOut: "Salir",
    inside: "Cómo funciona por dentro",
    lang: "English",
  },
  agenda: {
    title: "Agenda",
    soon: "Pagos que se hacen solos en fecha: alquiler, sueldos, proveedores fijos. Muy pronto.",
  },
  movements: { title: "Movimientos" },
  kinds: {
    open: "Caja abierta",
    load: "Carga",
    pay: "Pago",
    topup: "A un bolsillo",
    manager: "Nuevo encargado",
    brake: "Freno",
    subscription: "Suscripción",
    close: "Bolsillo cerrado",
    suppliers: "Proveedores",
    faucet: "Fondos de prueba",
  } as Record<string, string>,
  status: { signing: "firmando…", waiting: "confirmando…", done: "", failed: "no salió" },
  you: "Vos",
  seeTx: "Ver en la red",
  cancel: "Cancelar",
  done: "Listo",
  errors: {
    wrongNetwork: "Pasá tu billetera a la red de prueba (preprod) y entrá de nuevo.",
    cancelled: "Cancelaste la firma en tu billetera.",
    funds: "A tu billetera le falta ADA de prueba para esto.",
    faucetWait: "Ya recibiste fondos de prueba hace un rato. Probá de nuevo en unos minutos.",
    faucetEmpty: "Los fondos de prueba se agotaron por ahora. Probá más tarde.",
    faucetDown: "No pudimos traer fondos de prueba. Probá de nuevo en un minuto.",
    network: "No pudimos conectarnos con la red. Probá de nuevo en un momento.",
    refused: (why: string) => `La red no lo dejó pasar: ${why}.`,
    rules: {
      dailyCap: "se pasa del presupuesto del día",
      suppliers: "no es un proveedor habilitado",
      brake: "el freno está puesto",
      gate: "la suscripción venció",
      feeCap: "el costo de red es demasiado alto",
    } as Record<string, string>,
    generic: "Algo no salió. Probá de nuevo.",
  },
};

type Text = typeof es;

const en: Text = {
  entry: {
    title: "Your business's safe, in dollars",
    lede: "Your managers pay on their own, within a daily budget. You see everything and stop it whenever you want.",
    google: "Continue with Google",
    enter: "Enter",
    wallet: "Enter with a wallet",
    walletPick: "Choose your wallet",
    noWallet: "No wallet found in this browser. You can enter without one.",
    browser: "No wallet, in this browser",
    testnet: "Test network: the balance is test money worth nothing.",
    custody: "Kaja never holds your money or your keys.",
    entering: "Entering…",
  },
  onboarding: {
    title: "Open your business's safe",
    lede: "Give it a name and that's it. It takes a few minutes: the safe lives on the network, and only you move it.",
    name: "Business name",
    namePh: "Central Café",
    open: "Open the safe",
    working: "Opening your safe…",
    workingText: "These are several operations on the network. Keep this screen open; if it stops, it continues where it left off.",
    funding: "Loading test funds…",
  },
  testnet: "Test network · the balance is test money",
  home: {
    balance: "Safe balance",
    inPockets: (v: string) => `+ ${v} in managers' pockets`,
    actions: { load: "Load", pay: "Pay", agenda: "Schedule", team: "Team" },
    managers: "Your managers",
    seeAll: "See all",
    leftToday: (cap: string) => `left today of ${cap}`,
    noManagers: "You have no managers yet.",
    addManager: "Add a manager",
    movements: "Latest activity",
    noMovements: "Every payment and load shows up here.",
    brake: "Brake",
    brakeText: { off: "Stops every manager payment", on: "On: managers cannot pay", starting: "Pulling the brake…", releasing: "Releasing the brake…" },
    closed: "closed",
  },
  tabs: { home: "Home", movements: "Activity", agenda: "Schedule", more: "More" },
  load: {
    title: "Load the safe",
    lede: "On the test network you load test dollars (tUSD): they are worth nothing.",
    button: (v: string) => `Load ${v}`,
  },
  pay: {
    title: "Pay",
    to: "To whom",
    toPh: "Name (optional)",
    address: "Address",
    addressPh: "addr_test1…",
    from: "From",
    fromSafe: "The safe",
    fromPocket: (n: string) => `${n}'s pocket`,
    note: "Description (optional)",
    notePh: "December rent",
    left: (v: string) => `${v} left`,
    button: (v: string) => `Pay ${v}`,
    save: "Save as a contact",
    badAddress: "That is not a test-network address (it starts with addr_test1).",
    contacts: "Contacts",
  },
  team: {
    title: "Team",
    add: "Add a manager",
    name: "Name",
    namePh: "Lucy",
    address: "Their wallet's address",
    addressPh: "addr_test1…",
    demo: "Create a test manager in this browser",
    cap: "Daily budget",
    supplier: "One approved supplier",
    supplierName: "Supplier's name",
    supplierAddress: "Supplier's address",
    create: "Give a pocket",
    working: "Creating the pocket…",
    perDay: (v: string) => `${v} a day`,
    move: "Move money into the pocket",
    moveButton: (v: string) => `Move ${v}`,
    suppliers: "Approved suppliers",
    addSupplier: "Add a supplier",
    remove: "Remove",
    close: "Close the pocket",
    closeText: "Whatever is in it comes back to your wallet.",
    balance: "In the pocket",
  },
  more: {
    title: "More",
    subscription: "Subscription",
    paidUntil: (d: string) => `Paid until ${d}`,
    lapsed: "Lapsed: it pays itself on your next load into a pocket",
    loaded: (v: string) => `Loaded into pockets this month: ${v}`,
    nextLot: (v: string) => `Next step (+5 USD) at ${v}`,
    price: "10 USD a month, the first one free; +5 USD for every 6,000 USD your managers move in the month.",
    payAhead: "Pay a month ahead",
    wallet: "Your wallet",
    download: "Download your safe's file",
    open: "Open a safe file",
    signOut: "Sign out",
    inside: "How it works inside",
    lang: "Español",
  },
  agenda: {
    title: "Schedule",
    soon: "Payments that make themselves on their date: rent, wages, regular suppliers. Coming very soon.",
  },
  movements: { title: "Activity" },
  kinds: {
    open: "Safe opened",
    load: "Load",
    pay: "Payment",
    topup: "To a pocket",
    manager: "New manager",
    brake: "Brake",
    subscription: "Subscription",
    close: "Pocket closed",
    suppliers: "Suppliers",
    faucet: "Test funds",
  },
  status: { signing: "signing…", waiting: "confirming…", done: "", failed: "did not go through" },
  you: "You",
  seeTx: "See on the network",
  cancel: "Cancel",
  done: "Done",
  errors: {
    wrongNetwork: "Switch your wallet to the test network (preprod) and enter again.",
    cancelled: "You cancelled the signature in your wallet.",
    funds: "Your wallet lacks test ADA for this.",
    faucetWait: "You got test funds a moment ago. Try again in a few minutes.",
    faucetEmpty: "Test funds ran out for now. Try later.",
    faucetDown: "We could not bring test funds. Try again in a minute.",
    network: "We could not reach the network. Try again in a moment.",
    refused: (why: string) => `The network refused it: ${why}.`,
    rules: {
      dailyCap: "it goes over the day's budget",
      suppliers: "it is not an approved supplier",
      brake: "the brake is on",
      gate: "the subscription lapsed",
      feeCap: "the network cost is too high",
    },
    generic: "Something did not go through. Try again.",
  },
};

export const TEXT: Record<Lang, Text> = { es, en };

/** Amounts in the currency's smallest unit (6 decimals) as "1.234,50 USD". */
export function money(units: bigint | string, lang: Lang, opts: { sign?: boolean; currency?: string } = {}): string {
  const value = Number(typeof units === "string" ? BigInt(units) : units) / 1_000_000;
  const text = Math.abs(value).toLocaleString(lang === "es" ? "es-AR" : "en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const sign = opts.sign && value < 0 ? "−" : opts.sign && value > 0 ? "+" : "";
  return `${sign}${text} ${opts.currency ?? "USD"}`;
}

/** The whole and decimal parts of a balance, for the big number. */
export function splitMoney(units: bigint, lang: Lang): [string, string] {
  const value = Number(units) / 1_000_000;
  const [whole, dec] = value.toLocaleString(lang === "es" ? "es-AR" : "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).split(lang === "es" ? "," : ".");
  return [whole, `${lang === "es" ? "," : "."}${dec}`];
}

/** Dates and times with a 24-hour clock. */
export const when = (ms: number, lang: Lang) => {
  const d = new Date(ms);
  const today = new Date();
  const time = d.toLocaleTimeString(lang === "es" ? "es-AR" : "en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (d.toDateString() === today.toDateString()) return `${lang === "es" ? "Hoy" : "Today"} ${time}`;
  return `${d.toLocaleDateString(lang === "es" ? "es-AR" : "en-GB", { day: "numeric", month: "short" })} ${time}`;
};

export const day = (ms: number, lang: Lang) =>
  new Date(ms).toLocaleDateString(lang === "es" ? "es-AR" : "en-GB", { day: "numeric", month: "long", year: "numeric" });

/** A decimal string the user typed ("1.234,5" or "1234.5") in smallest units, or null. */
export function parseMoney(text: string, lang: Lang): bigint | null {
  let t = text.trim().replace(/\s|USD/gi, "");
  if (!t) return null;
  if (lang === "es") t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/,/g, "");
  if (!/^\d+(\.\d{0,6})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return BigInt(w) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
}
