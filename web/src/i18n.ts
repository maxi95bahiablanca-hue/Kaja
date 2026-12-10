// Every visible text, in Spanish (Argentina, for the shop owners Kaja is for)
// and English (for everyone else). The language follows the browser, and the
// visitor can switch it; the choice is remembered in this browser.
import { useEffect, useState } from "react";

export type Lang = "es" | "en";

const STORE = "kaja.lang.v1";

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved === "es" || saved === "en") return saved;
  } catch {
    // No storage: follow the browser.
  }
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some((l) => l?.toLowerCase().startsWith("es")) ? "es" : "en";
}

export function useLang(): [Lang, (l: Lang) => void] {
  const [lang, setLang] = useState<Lang>(initialLang);
  useEffect(() => {
    document.documentElement.lang = lang === "es" ? "es-AR" : "en";
    document.title = T[lang].meta.title;
    document.querySelector('meta[name="description"]')?.setAttribute("content", T[lang].meta.description);
  }, [lang]);
  return [
    lang,
    (l: Lang) => {
      try {
        localStorage.setItem(STORE, l);
      } catch {
        // The choice lasts for this visit only.
      }
      setLang(l);
    },
  ];
}

const es = {
  meta: {
    title: "Kaja · La caja de tu negocio",
    description:
      "Tus encargados les pagan a los proveedores sin tu clave del banco: con tope por día, sólo a proveedores habilitados y con un freno que activás desde el celular.",
  },
  nav: { how: "Cómo funciona", price: "Precio", try: "Probala" },
  hero: {
    eyebrow: "Para negocios en dólares, con encargados",
    title: "La caja de tu negocio, con reglas que nadie se puede saltear",
    lede:
      "Tus encargados les pagan a los proveedores sin tu clave del banco: con un tope por día, sólo a proveedores habilitados y con un freno que activás vos desde el celular.",
    cta: "Probala",
    secondary: "Cómo funciona",
    trust: "La plata siempre es del negocio. Kaja no la guarda ni la puede mover.",
    imageAlt: "La caja de Kaja abierta: la caja del dueño, los dólares digitales y un bolsillo por encargado",
  },
  benefits: {
    title: "Pagás sin estar, sin entregar las llaves",
    items: [
      { title: "Vos ponés las reglas", text: "Cuánto puede pagar cada encargado por día y a quién. Ni un dólar más, ni a nadie más." },
      { title: "Un freno en tu bolsillo", text: "Si algo no te cierra, frenás todos los pagos con un toque. Y recuperás todo cuando quieras." },
      { title: "La plata es tuya", text: "Queda en la caja de tu negocio. Ni Kaja ni nadie la puede mover saltándose tus reglas." },
    ],
  },
  how: {
    title: "Cómo funciona",
    lede: "Una caja para vos y un bolsillo para cada encargado. Bajá y mirala abrirse.",
    steps: [
      { title: "Cargás tu caja", text: "La plata del negocio, en dólares digitales. Sólo vos la movés." },
      { title: "Llenás un bolsillo por encargado", text: "Cada uno con su tope por día y sus proveedores." },
      { title: "El encargado paga solo", text: "Las reglas se cumplen solas: lo que se pasa del tope, o va a otro lado, no sale." },
    ],
    captions: ["Tu caja: sólo vos la movés", "Dólares digitales: la plata del negocio", "Un bolsillo por encargado, con su tope del día"],
    imageAlt: "La caja de Kaja se abre en capas: la tapa, la caja del dueño, los dólares digitales y tres bolsillos con su luz de tope",
  },
  price: {
    title: "Cuánto cuesta",
    big: "10 USD",
    lede: "por mes, el primero gratis. +5 USD por cada 6.000 USD que muevan tus encargados en el mes, se cobra solo.",
    items: [
      "Primer mes gratis",
      "Si querés, pagás meses por adelantado",
      "Si te atrasás, tus encargados siguen pagando 7 días más",
      "Techos escritos en el contrato: 10 por mes y 5 por escalón, no pueden subir",
      "Cualquier cambio de precio se avisa con 30 días",
    ],
    pesos: "Hoy Kaja trabaja en dólares digitales. En pesos, cuando exista un peso digital en Cardano.",
  },
  tour: {
    eyebrow: "Probala ahora · unos 15 minutos",
    title: "Manejá una caja de prueba",
    lede:
      "Vos sos el dueño y Kaja hace de encargado. Todo pasa de verdad, en la red de prueba de Cardano y con plata de prueba que no vale nada.",
    connect: {
      title: "Conectá tu billetera",
      text: "Lace o Eternl, en la red de prueba. Si no tenés ADA de prueba, pedí gratis en el grifo (hacen falta unos 450).",
      faucet: "Pedir ADA de prueba",
      none: "No encontramos una billetera en este navegador. Instalá Lace o Eternl y recargá la página.",
      noneFaucet: "¿Desde el celular, o sin billetera? Probala igual: creamos una billetera de prueba sólo en este navegador y le cargamos ADA de prueba.",
      noWallet: "Probar sin billetera",
      noWalletBusy: "Preparando tu billetera de prueba…",
      browserWallet: "Billetera de prueba de este navegador",
      button: (w: string) => `Conectar ${w}`,
      connecting: "Conectando…",
      connected: "Conectada",
    },
    steps: {
      tusd: { title: "Conseguí dólares de prueba", text: "Te damos 1.000 tUSD de prueba. No valen nada: son para jugar.", button: "Conseguir 1.000 tUSD" },
      shop: {
        title: "Abrí tu caja",
        text: "Creamos tu caja y un bolsillo para el encargado, con un tope de 50 por día y un proveedor habilitado. Vas a aprobar unas diez operaciones; casi todo lo que se reserva vuelve en el último paso.",
        button: "Abrir la caja",
        resume: "Seguir abriendo la caja",
      },
      fund: { title: "Llená el bolsillo", text: "Pasás 100 de tu caja al bolsillo del encargado, en una sola operación.", button: "Pasar 100" },
      pay: { title: "El encargado paga", text: "Le paga 30 al proveedor, solo, sin vos. Tu primer mes es gratis: no se cobra nada.", button: "Pagar 30 como encargado" },
      overspend: {
        title: "El encargado quiere gastar de más",
        text: "Intenta pagar 30 más hoy y se pasaría del tope de 50. No lo frena la app: lo frena la cadena.",
        button: "Intentar 30 más",
      },
      brake: { title: "Activá el freno", text: "Con una sola operación frenás todos los pagos del bolsillo.", button: "Activar el freno" },
      braked: { title: "El encargado prueba de nuevo", text: "Ni siquiera 5, aunque esté dentro del tope: el freno manda.", button: "Intentar 5" },
      close: {
        title: "Cerrá el bolsillo",
        text: "Recuperás todo: lo que quedaba en el bolsillo y lo reservado para sus reglas.",
        button: "Cerrar y recuperar todo",
      },
    },
    done: "Listo",
    seeTx: "ver la operación",
    working: "Trabajando",
    details: "Detalles técnicos",
    detailsText:
      "Red: Cardano preprod. La caja y el bolsillo son billeteras inteligentes de ContractsLibrary; el tope, los proveedores y el freno son reglas de Kaja que la cadena ejecuta en cada pago, y la suscripción se cuenta en la caja. El encargado es una clave creada en este navegador.",
  },
  shopCard: {
    title: "Tu caja",
    empty: "Aparece cuando abrís la caja (paso 3).",
    disconnected: "Conectá tu billetera para empezar.",
    safe: "Caja",
    pocket: "Bolsillo del encargado",
    closed: "cerrado",
    left: "Le queda hoy",
    of: (cap: string) => `de ${cap}`,
    paidUntil: "Suscripción paga hasta",
    loaded: "Cargado a bolsillos en el mes",
    brake: "Freno",
    brakeStates: { running: "suelto", proposed: "activado", paused: "activado", "release proposed": "soltándose" } as Record<string, string>,
  },
  activity: { title: "Movimientos", empty: "Cada operación aparece acá, con un link para verla en la red." },
  phases: { approve: "aprobala en tu billetera…", signing: "firmando…", checking: "revisando si salió…", waiting: "esperando la confirmación…", done: "listo" },
  labels: {
    "Get test ADA from the faucet": "ADA de prueba del grifo",
    "Get 1,000 tUSD": "Dólares de prueba",
    "Create the shop's brake": "Crear el freno de la caja",
    "Set aside 40 tADA for the new wallets": "Separar ADA para las billeteras nuevas",
    "Publish the safe's rules": "Publicar las reglas de la caja",
    "Create the safe": "Crear la caja",
    "Publish the pocket's rules": "Publicar las reglas del bolsillo",
    "Create the pocket": "Crear el bolsillo",
    "Put tUSD in the safe": "Cargar la caja",
    "Top up the pocket from the safe": "Pasar de la caja al bolsillo",
    "Give the manager 10 tADA for network fees": "Darle ADA al encargado para los costos de red",
    "Manager pays": "Pago del encargado",
    "Owner pays": "Pago del dueño",
    "Pull the brake": "Activar el freno",
    "Propose the release": "Pedir que se suelte el freno",
    "Apply": "Aplicar",
    "Close the pocket": "Cerrar el bolsillo",
    "Take back the ADA of the pocket's rules": "Recuperar el ADA de las reglas",
  } as Record<string, string>,
  advanced: {
    title: "Opciones avanzadas",
    keyText:
      "Esta página lee la red sin clave. Si preferís, usá tu propia clave de preprod de Blockfrost o Demeter: queda sólo en este navegador.",
    keyPlaceholder: "clave de preprod",
    useKey: "Usar esta clave",
    forgetKey: "Olvidar la clave",
    usingKey: "Usando tu clave.",
    noProxyText:
      "Sin clave, la página le pregunta a Koios, que hoy no les contesta a los navegadores en preprod. Pegá una clave gratis de preprod de Blockfrost o Demeter: queda sólo en este navegador.",
    release: "Pedir que se suelte el freno",
    applyPause: "Aplicar el freno",
    applyRelease: "Soltar el freno",
    applyAfter: (t: string) => `Se puede aplicar después de las ${t}`,
    releaseText: "Soltar el freno lleva dos pasos con unos minutos en el medio: frenar es rápido, volver a pagar es pensado.",
    download: "Descargar el archivo de la caja",
    open: "Abrir un archivo de caja",
    openText: "Un encargado con su propia billetera abre el archivo que le pasa el dueño y paga desde su bolsillo.",
    startOver: "Empezar de nuevo con otra caja",
  },
  errors: {
    cap: (left: string, amount: string) => `Se pasa del tope de hoy: quedan ${left} y esto sería ${amount}.`,
    supplier: "Esa dirección no es un proveedor habilitado. Sólo el dueño la puede agregar.",
    cancelled: "Cancelaste la firma en tu billetera.",
    refused: (rule: string) => `La cadena lo rechazó: ${rule}.`,
    rules: {
      feeCap: "se pasa del límite de costo de red",
      dailyCap: "el encargado ya usó el tope de hoy",
      suppliers: "esa dirección no es un proveedor habilitado",
      brake: "el dueño activó el freno",
      gate: "la suscripción venció y pasaron los 7 días de gracia",
    } as Record<string, string>,
    provider: "El servicio de la red contestó con un error. Esperá un momento y probá de nuevo; si estabas abriendo la caja, sigue donde quedó.",
    unknown: "No pudimos confirmar la operación y no apareció en la red. Probá de nuevo; si estabas abriendo la caja, sigue donde quedó.",
    network: "No pudimos conectarnos con la red. Probá de nuevo en un momento.",
    funds: "A tu billetera le falta ADA de prueba para esto (costos y depósitos). Pedí más en el grifo.",
    wrongNetwork: "Pasá tu billetera a la red de prueba (preprod) y conectala de nuevo.",
    faucetWait: "El grifo ya te dio ADA de prueba hace un rato. Probá de nuevo en unos minutos.",
    faucetEmpty: "El grifo se quedó sin ADA de prueba por ahora. Probá más tarde, o con tu propia billetera.",
    faucetDown: "No pudimos pedirle ADA de prueba al grifo. Probá de nuevo en un minuto.",
    unexpected: "La cadena lo aceptó, y en este paso esperábamos que lo rechazara.",
  },
  footer: {
    text: "Kaja funciona en la red de prueba de Cardano, con plata de prueba. Sus contratos no están auditados.",
    source: "Código en GitHub",
  },
};

type Strings = typeof es;

const en: Strings = {
  meta: {
    title: "Kaja · Your shop's safe",
    description:
      "Your managers pay suppliers without your bank login: a daily limit, approved suppliers only, and a brake you pull from your phone.",
  },
  nav: { how: "How it works", price: "Pricing", try: "Try it" },
  hero: {
    eyebrow: "For businesses that run on dollars, with managers",
    title: "Your shop's safe, with rules nobody can get around",
    lede:
      "Your managers pay suppliers without your bank login: up to a daily limit, only to suppliers you approved, and with a brake you pull from your phone.",
    cta: "Try it",
    secondary: "How it works",
    trust: "The money always belongs to the business. Kaja never holds it and cannot move it.",
    imageAlt: "Kaja's safe, open: the owner's safe, the digital dollars and a pocket for each manager",
  },
  benefits: {
    title: "Pay without being there, without handing over the keys",
    items: [
      { title: "You set the rules", text: "How much each manager can pay per day, and to whom. Not a cent more, not to anyone else." },
      { title: "A brake in your pocket", text: "If something looks wrong, stop every payment with one tap. Take everything back whenever you want." },
      { title: "The money is yours", text: "It stays in your business's safe. Neither Kaja nor anyone else can move it around your rules." },
    ],
  },
  how: {
    title: "How it works",
    lede: "One safe for you and a pocket for each manager. Scroll and watch it open.",
    steps: [
      { title: "You fill your safe", text: "The business's money, in digital dollars. Only you move it." },
      { title: "You fill a pocket per manager", text: "Each with its own daily limit and its own suppliers." },
      { title: "The manager pays on their own", text: "The rules enforce themselves: anything over the limit, or going elsewhere, does not go out." },
    ],
    captions: ["Your safe: only you move it", "Digital dollars: the business's money", "A pocket per manager, with its daily limit"],
    imageAlt: "Kaja's safe opening in layers: the lid, the owner's safe, the digital dollars and three pockets with their limit lights",
  },
  price: {
    title: "Pricing",
    big: "10 USD",
    lede: "a month, the first one free. +5 USD for every 6,000 USD your managers move in the month, charged automatically.",
    items: [
      "First month free",
      "Pay months ahead if you like",
      "If you fall behind, your managers keep paying for 7 more days",
      "Ceilings written into the contract: 10 a month and 5 per step, which can never go up",
      "Any price change is announced 30 days ahead",
    ],
    pesos: "Kaja works in digital dollars today. In pesos, once a digital peso exists on Cardano.",
  },
  tour: {
    eyebrow: "Try it now · about 15 minutes",
    title: "Run a test shop",
    lede: "You are the owner and Kaja plays the manager. Everything really happens, on Cardano's test network, with test money worth nothing.",
    connect: {
      title: "Connect your wallet",
      text: "Lace or Eternl, on the test network. No test ADA? Get some free from the faucet (it takes about 450).",
      faucet: "Get test ADA",
      none: "No wallet found in this browser. Install Lace or Eternl and reload the page.",
      noneFaucet: "On a phone, or no wallet? Try it anyway: we make a test wallet in this browser only and load it with test ADA.",
      noWallet: "Try without a wallet",
      noWalletBusy: "Preparing your test wallet…",
      browserWallet: "This browser's test wallet",
      button: (w: string) => `Connect ${w}`,
      connecting: "Connecting…",
      connected: "Connected",
    },
    steps: {
      tusd: { title: "Get test dollars", text: "We give you 1,000 test tUSD. They are worth nothing: they are for playing.", button: "Get 1,000 tUSD" },
      shop: {
        title: "Open your safe",
        text: "We create your safe and a pocket for the manager, with a limit of 50 a day and one approved supplier. You approve about ten operations; nearly everything set aside comes back in the last step.",
        button: "Open the safe",
        resume: "Continue opening the safe",
      },
      fund: { title: "Fill the pocket", text: "Move 100 from your safe into the manager's pocket, in a single operation.", button: "Move 100" },
      pay: { title: "The manager pays", text: "They pay the supplier 30, on their own, without you. Your first month is free: nothing is charged.", button: "Pay 30 as the manager" },
      overspend: {
        title: "The manager tries to overspend",
        text: "Paying 30 more today would go over the limit of 50. The app does not stop it: the chain does.",
        button: "Try 30 more",
      },
      brake: { title: "Pull the brake", text: "One operation stops every payment from the pocket.", button: "Pull the brake" },
      braked: { title: "The manager tries again", text: "Not even 5, well within the limit: the brake comes first.", button: "Try 5" },
      close: {
        title: "Close the pocket",
        text: "You take everything back: what was left in the pocket and what its rules had set aside.",
        button: "Close and take everything back",
      },
    },
    done: "Done",
    seeTx: "see the operation",
    working: "Working",
    details: "Technical details",
    detailsText:
      "Network: Cardano preprod. The safe and the pocket are ContractsLibrary smart wallets; the limit, the supplier list and the brake are Kaja's rules, which the chain runs on every payment, and the subscription is counted in the safe. The manager is a key made in this browser.",
  },
  shopCard: {
    title: "Your shop",
    empty: "It shows up once you open the safe (step 3).",
    disconnected: "Connect your wallet to start.",
    safe: "Safe",
    pocket: "Manager's pocket",
    closed: "closed",
    left: "Left today",
    of: (cap: string) => `of ${cap}`,
    paidUntil: "Subscription paid until",
    loaded: "Loaded into pockets this month",
    brake: "Brake",
    brakeStates: { running: "off", proposed: "on", paused: "on", "release proposed": "releasing" },
  },
  activity: { title: "Activity", empty: "Each operation shows up here, with a link to see it on the network." },
  phases: { approve: "approve it in your wallet…", signing: "signing…", checking: "checking whether it went through…", waiting: "waiting for confirmation…", done: "done" },
  labels: {
    "Get test ADA from the faucet": "Test ADA from the faucet",
    "Get 1,000 tUSD": "Test dollars",
    "Create the shop's brake": "Create the shop's brake",
    "Set aside 40 tADA for the new wallets": "Set aside ADA for the new wallets",
    "Publish the safe's rules": "Publish the safe's rules",
    "Create the safe": "Create the safe",
    "Publish the pocket's rules": "Publish the pocket's rules",
    "Create the pocket": "Create the pocket",
    "Put tUSD in the safe": "Fill the safe",
    "Top up the pocket from the safe": "Move from the safe to the pocket",
    "Give the manager 10 tADA for network fees": "Give the manager ADA for network costs",
    "Manager pays": "Manager's payment",
    "Owner pays": "Owner's payment",
    "Pull the brake": "Pull the brake",
    "Propose the release": "Ask to release the brake",
    "Apply": "Apply",
    "Close the pocket": "Close the pocket",
    "Take back the ADA of the pocket's rules": "Take back the rules' ADA",
  },
  advanced: {
    title: "Advanced options",
    keyText: "This page reads the network with no key. If you prefer, use your own preprod key from Blockfrost or Demeter: it stays in this browser only.",
    keyPlaceholder: "preprod key",
    useKey: "Use this key",
    forgetKey: "Forget the key",
    usingKey: "Using your key.",
    noProxyText:
      "Without a key the page asks Koios, whose public preprod endpoint does not answer browsers today. Paste a free preprod key from Blockfrost or Demeter: it stays in this browser only.",
    release: "Ask to release the brake",
    applyPause: "Apply the brake",
    applyRelease: "Release the brake",
    applyAfter: (t: string) => `Can be applied after ${t}`,
    releaseText: "Releasing the brake takes two steps a few minutes apart: stopping is quick, resuming is deliberate.",
    download: "Download the shop file",
    open: "Open a shop file",
    openText: "A manager with their own wallet opens the file the owner gives them, and pays from their pocket.",
    startOver: "Start over with a new shop",
  },
  errors: {
    cap: (left: string, amount: string) => `Over today's limit: ${left} left, and this would take ${amount}.`,
    supplier: "That address is not an approved supplier. Only the owner can add it.",
    cancelled: "You cancelled the signature in your wallet.",
    refused: (rule: string) => `Refused on chain: ${rule}.`,
    rules: {
      feeCap: "it goes over the network-cost limit",
      dailyCap: "the manager has used today's limit",
      suppliers: "that address is not an approved supplier",
      brake: "the owner pulled the brake",
      gate: "the subscription lapsed and the 7 days of grace are over",
    },
    provider: "The network service answered with an error. Wait a moment and try again; if you were opening the safe, it continues where it stopped.",
    unknown: "We could not confirm the operation and it did not show up on the network. Try again; if you were opening the safe, it continues where it stopped.",
    network: "We could not reach the network. Try again in a moment.",
    funds: "Your wallet needs more test ADA for this (costs and deposits). Get some from the faucet.",
    wrongNetwork: "Switch your wallet to the test network (preprod) and connect again.",
    faucetWait: "The faucet sent you test ADA a moment ago. Try again in a few minutes.",
    faucetEmpty: "The faucet is out of test ADA for now. Try later, or with your own wallet.",
    faucetDown: "We could not get test ADA from the faucet. Try again in a minute.",
    unexpected: "The chain accepted it, and this step expected a refusal.",
  },
  footer: {
    text: "Kaja runs on Cardano's test network, with test money. Its contracts are not audited.",
    source: "Source on GitHub",
  },
};

export const T: Record<Lang, Strings> = { es, en };
export type { Strings };
