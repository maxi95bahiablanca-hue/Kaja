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
    title: "Kaja · La caja de tu negocio en dólares",
    description: "Tus encargados les pagan a los proveedores solos, con un presupuesto por día. Vos ves todo y frenás cuando quieras.",
  },
  nav: { how: "Cómo se usa", price: "Precio", enter: "Entrar" },
  hero: {
    title: "¿Manejás tu negocio en dólares? Esto es para vos.",
    lede: "No importa qué empresa tengas: si tus encargados les pagan a proveedores, Kaja es para vos.",
    cta: "Entrar",
    secondary: "Mirá cómo se usa",
    trust: "La plata siempre es del negocio. Kaja no la guarda ni la puede mover.",
    shotAlt: "El panel del dueño en Kaja: saldo de la caja, encargados y un pedido para aprobar",
  },
  benefits: {
    title: "Pagás sin estar, sin entregar las llaves",
    items: [
      { title: "Vos ponés las reglas", text: "Cuánto puede pagar cada encargado por día y a quién. Ni un dólar más, ni a nadie más." },
      { title: "Un freno en tu bolsillo", text: "Si algo no te cierra, frenás todos los pagos con un toque. Y recuperás todo cuando quieras." },
      { title: "Todo a la vista", text: "Cada pago, con quién lo hizo y para qué. Lo que se pasa del día, te lo piden y vos aprobás." },
    ],
  },
  how: {
    title: "Cómo se usa",
    steps: [
      { title: "Entrás", text: "Sin cuenta, desde el celular. Tu caja queda lista en un par de minutos." },
      { title: "Les das un presupuesto a tus encargados", text: "Cuánto por día y a qué proveedores. Les llega un link y listo." },
      { title: "Pagan solos", text: "Vos ves todo y frenás cuando quieras." },
    ],
    soon: "Y además: sueldos y alquiler que se pagan solos, en fecha.",
    managerAlt: "El panel del encargado: lo disponible hoy, sus proveedores y sus pedidos",
    payAlt: "Pagar en Kaja: a quién, cuánto y una descripción",
  },
  video: { title: "Mirá cómo se usa" },
  price: {
    title: "Cuánto cuesta",
    big: "10 USD",
    lede: "cada 30 días; los primeros 30 días, gratis. +5 USD por cada 6.000 USD que salgan de la caja en esos 30 días (a bolsillos, agenda o links), se cobra solo.",
    items: ["Primeros 30 días gratis", "Sin permanencia: te vas cuando quieras", "Cualquier cambio de precio se avisa con 30 días"],
  },
  final: { title: "Probala hoy", text: "Entrás, abrís tu caja y le das un presupuesto a tu primer encargado.", cta: "Entrar" },
  footer: { text: "Kaja · Hecho sobre Cardano (red de prueba).", video: "Video (2:17)", pitch: "Presentación", dev: "Para desarrolladores" },
};

type Strings = typeof es;

const en: Strings = {
  meta: {
    title: "Kaja · Your business's safe, in dollars",
    description: "Your managers pay suppliers on their own, within a daily budget. You see everything and stop it whenever you want.",
  },
  nav: { how: "How it works", price: "Pricing", enter: "Enter" },
  hero: {
    title: "Does your business run on dollars? This is for you.",
    lede: "Whatever your company: if your managers pay suppliers, Kaja is for you.",
    cta: "Enter",
    secondary: "See how it works",
    trust: "The money always belongs to the business. Kaja never holds it and cannot move it.",
    shotAlt: "The owner's panel in Kaja: the safe's balance, the managers and a payment to approve",
  },
  benefits: {
    title: "Pay without being there, without handing over the keys",
    items: [
      { title: "You set the rules", text: "How much each manager can pay per day, and to whom. Not a dollar more, not to anyone else." },
      { title: "A brake in your pocket", text: "If something looks wrong, stop every payment with one tap. Take everything back whenever you want." },
      { title: "Everything in sight", text: "Every payment, who made it and what for. Anything beyond the day, they ask and you approve." },
    ],
  },
  how: {
    title: "How it works",
    steps: [
      { title: "You enter", text: "No account needed, from your phone. Your safe is ready in a couple of minutes." },
      { title: "You give your managers a budget", text: "How much a day and which suppliers. They get a link and that's it." },
      { title: "They pay on their own", text: "You see everything and stop it whenever you want." },
    ],
    soon: "And more: wages and rent that pay themselves, on their date.",
    managerAlt: "The manager's panel: what is available today, their suppliers and their requests",
    payAlt: "Paying in Kaja: to whom, how much and a description",
  },
  video: { title: "See how it works" },
  price: {
    title: "Pricing",
    big: "10 USD",
    lede: "every 30 days, the first 30 free. +5 USD for every 6,000 USD that leave the safe in those 30 days (to pockets, the schedule or links), charged automatically.",
    items: ["First 30 days free", "No lock-in: leave whenever you want", "Any price change is announced 30 days ahead"],
  },
  final: { title: "Try it today", text: "Enter, open your safe and give your first manager a budget.", cta: "Enter" },
  footer: { text: "Kaja · Built on Cardano (test network).", video: "Video (2:17)", pitch: "Pitch", dev: "For developers" },
};

export const T: Record<Lang, Strings> = { es, en };
