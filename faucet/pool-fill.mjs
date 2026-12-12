// Prepares one business for the pool (pool.mjs), the way a visitor would: it
// opens the app in a headless browser, lets it prepare a safe, and gives it a
// little history (a payment with a description, a payment link received, a
// test manager with a pocket and a request waiting for the owner). Then it
// writes what the app keeps in the browser for that business to POOL_OUT.
//
// Run by the service, one at a time (server.mjs): POOL_APP_URL is the app's
// page, POOL_SECRET marks its own requests to the service (so they do not use
// up a visitor's limits; it is sent to the service only), POOL_CHROME is the
// browser. It prints its steps, never a key.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import puppeteer from "puppeteer-core";

import { redact } from "./pool.mjs";

const APP = process.env.POOL_APP_URL;
const SECRET = process.env.POOL_SECRET ?? "";
const OUT = process.env.POOL_OUT;
const CHROME = process.env.POOL_CHROME || "/usr/bin/google-chrome";
if (!APP || !OUT) throw new Error("POOL_APP_URL and POOL_OUT are needed");
const origin = new URL(APP).origin;
const service = `${origin}/grifo`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (text) => console.log(`pool-fill ${((Date.now() - t0) / 1000).toFixed(0)}s ${text}`);

// The service makes the profile (and removes it, whatever happens here).
const profile = process.env.POOL_PROFILE || mkdtempSync(join(tmpdir(), "kaja-pool-"));
// Over a pipe, not a port: when this process dies (even killed), the browser
// loses its pipe and exits with it. (It runs in its own process group: the
// service also finds it by its profile.)
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, protocolTimeout: 30 * 60_000, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"], userDataDir: profile });

/** A page whose requests to the service (only those) carry the pool's mark. */
async function page(context = browser) {
  const p = await context.newPage();
  await p.setViewport({ width: 390, height: 844 });
  p.setDefaultTimeout(15 * 60_000);
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    if (SECRET && r.url().startsWith(service)) r.continue({ headers: { ...r.headers(), "x-kaja-pool": SECRET } });
    else r.continue();
  });
  await p.evaluateOnNewDocument(`if (!localStorage.getItem("kaja.lang.v1")) localStorage.setItem("kaja.lang.v1", "es")`);
  // The app's own warnings, to see where a preparation stops (no address in them: a link's holds its key).
  p.on("console", (m) => {
    if (m.type() === "warn" && m.text().startsWith("kaja:")) log(redact(m.text()).slice(0, 200));
  });
  return p;
}

const on = (p) => ({
  click: async (text, sel = "button") => {
    await p.waitForFunction((t, s) => [...document.querySelectorAll(s)].some((b) => b.textContent.trim().startsWith(t) && !b.disabled), {}, text, sel);
    await p.evaluate((t, s) => [...document.querySelectorAll(s)].find((x) => x.textContent.trim().startsWith(t) && !x.disabled).click(), text, sel);
    await wait(800);
  },
  clickIn: async (text, sel) => {
    await p.waitForFunction((t, s) => [...document.querySelectorAll(s)].some((b) => b.textContent.includes(t)), {}, text, sel);
    await p.evaluate((t, s) => [...document.querySelectorAll(s)].find((b) => b.textContent.includes(t)).click(), text, sel);
    await wait(800);
  },
  type: (label, value) =>
    p.evaluate((l, v) => {
      const f = [...document.querySelectorAll("label.field")].find((x) => x.querySelector(".k")?.textContent.trim().startsWith(l));
      const el = f.querySelector("input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, label, value),
  amount: (v) =>
    p.evaluate((v) => {
      const el = document.querySelector(".sheet input.amount");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, v),
  close: () => p.evaluate(() => document.querySelector(".sheet button[aria-label]")?.click()).then(() => wait(500)),
  idle: async () => {
    for (;;) {
      await wait(3000);
      if (!(await p.evaluate(() => !!document.querySelector(".row .spin")))) break;
    }
  },
  has: (text) => p.evaluate((t) => document.body.textContent.includes(t), text),
});

// What the app keeps in this browser for the business (the language aside).
const dump = (p) =>
  p.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("kaja.") && k !== "kaja.lang.v1") out[k] = localStorage.getItem(k);
    }
    return out;
  });

let owner = null;
let done = false;
try {
  owner = await page();
  const o = on(owner);
  // #fresh: prepare a new business (the app would otherwise take one from this pool).
  await owner.goto(`${APP}#fresh`, { waitUntil: "domcontentloaded" });
  // Its words, kept for the service as soon as the app made them (before the
  // faucet funds them): whatever happens next, even a restart, its ADA can come back.
  await owner.waitForFunction(() => !!localStorage.getItem("kaja.demo-owner.v1"), { timeout: 120_000 });
  writeFileSync(`${OUT}.failed`, JSON.stringify(await dump(owner)), { mode: 0o600 });
  await owner.waitForFunction(() => document.body.textContent.includes("Saldo de la caja"));
  await o.type("Nombre del negocio", "Café Central").catch(() => {});
  await owner.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Guardar" && !b.disabled)?.click());
  for (;;) {
    if (await owner.evaluate(() => !!document.querySelector(".prep.failed"))) throw new Error("the safe could not be prepared");
    if (await owner.evaluate(() => /\d/.test(document.querySelector(".big")?.textContent ?? "") && !document.querySelector(".prep"))) break;
    await wait(3000);
  }
  log("safe ready");

  // A payment to a contact, with what it was for.
  await o.click("Pagar", "button.action");
  await o.clickIn("Distribuidora Sur", ".sheet button.row");
  await o.amount("25");
  await o.type("Descripción", "Bebidas de la semana");
  await o.click("Pagar 25");
  await o.idle();
  log("paid a contact");

  // A payment link, received by someone without a wallet.
  // A bank alias typed where a handle goes leads to sending a link.
  await o.click("Pagar", "button.action");
  await o.click("Alias", ".sheet button");
  await o.type("Alias", "chefboss.ar");
  await owner.evaluate(() => [...document.querySelectorAll(".sheet button.btn.sm")].find((b) => b.querySelector("svg") && !b.textContent.trim())?.click());
  await wait(800);
  await owner.waitForFunction(() => [...document.querySelectorAll(".sheet .card button")].some((b) => b.textContent.includes("Mandar por link")));
  await owner.evaluate(() => [...document.querySelectorAll(".sheet .card button")].find((b) => b.textContent.includes("Mandar por link")).click());
  await wait(800);
  await o.type("A quién", "Juan, el plomero");
  await o.amount("7");
  await o.type("Descripción", "Arreglo del baño");
  await o.click("Crear link de 7");
  await owner.waitForFunction(() => document.body.textContent.includes("Link listo"));
  const link = await owner.evaluate(() => document.querySelector("button[data-link]")?.getAttribute("data-link"));
  if (!link) throw new Error("the payment link was not shown");
  await o.close();
  const other = await browser.createBrowserContext();
  const rec = await page(other);
  await rec.goto(link, { waitUntil: "domcontentloaded" });
  await on(rec).click("Recibir");
  await rec.waitForFunction(() => document.body.textContent.includes("Ya tenés"));
  await other.close();
  log("payment link received");

  // A test manager, with its pocket and a request waiting for the owner.
  await o.click("Equipo", "button.action");
  await o.click("Sumar un encargado de prueba", ".sheet button");
  await owner.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim().startsWith("Coincide") && !b.disabled), { timeout: 600_000 });
  await o.click("Coincide");
  await o.idle();
  // Giving the pocket failed (the panel says so): no use waiting for the test manager.
  const failedGive = await owner.evaluate(() => [...document.querySelectorAll(".row")].some((r) => r.textContent.includes("Encargado de prueba") && r.querySelector(".ic.warn")));
  if (failedGive) throw new Error("giving the test manager its pocket failed");
  for (let i = 0; i < 120 && !(await o.has("pide aprobar")); i++) await wait(5000);
  if (!(await o.has("pide aprobar"))) throw new Error("the test manager did not ask for approval");
  await o.idle();
  await wait(5000);
  log("test manager asked for approval");

  writeFileSync(OUT, JSON.stringify(await dump(owner)), { mode: 0o600 });
  rmSync(`${OUT}.failed`, { force: true });
  done = true;
  log("ready");
} catch (error) {
  // Where it stopped, for the service's owner only.
  if (owner && process.env.POOL_SHOT) await owner.screenshot({ path: process.env.POOL_SHOT }).then(() => chmodSync(process.env.POOL_SHOT, 0o600)).catch(() => {});
  // Said without any link or address in it (a link's holds its key).
  console.error(`pool-fill failed: ${redact(String(error?.message ?? error)).slice(0, 300)}`);
  process.exitCode = 1;
} finally {
  // Failed after the wallet was funded: its words are kept (POOL_OUT.failed) so the service takes its ADA back.
  if (!done && owner) {
    const kept = await dump(owner).catch(() => null);
    if (kept?.["kaja.demo-owner.v1"]) writeFileSync(`${OUT}.failed`, JSON.stringify(kept), { mode: 0o600 });
  }
  await browser.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
}
