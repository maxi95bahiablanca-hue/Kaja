// Kaja, the app: enter, open the business's safe, and run it from one panel.
// The chain code (./chain) loads only once the visitor enters.
import { useCallback, useEffect, useRef, useState } from "react";

import { renameOnBoard } from "./board";
import { answerRequest, cancelInvite, createInvite, getInvite, givePocket, hasBoard, inviteLink, joinFromHash, listRequests, pairingCode, type PayRequest, robotStatus, startRobot, testContacts } from "./board";
import type { AppStatus, KajaApp, Step } from "./chain";
import type { PocketPlan } from "kaja-off-chain";
import { ManagerApp } from "./ManagerApp";
import { brakeTarget as tapTarget, clock, nextReleaseEstimate, releaseReadyAt, shownBrake } from "./brake";
import { relabel } from "./relabel";
import { loadingPocket, pocketOf } from "./pocketrows";
import { linkGoneForSure, payingStuck, settle, settledElsewhere, unsettledFor, unsettledLike } from "./pending";
import { contactChanges, contactName, isKeyAddress, shortAddress } from "./address";
import { claimPrepared, firstVisit, leaveUnfinished } from "./pool";
import { prepStuck } from "./prep";
import { GoogleMark, Icon } from "./icons";
import { looksLikeBankAlias, type PayLink, payLinkFromHash, payLinkUrl } from "./paylink";
import {
  type Activity,
  type ActivityKind,
  type AppShop,
  type ManagerEntry,
  loadActivity,
  loadJoin,
  loadSession,
  loadShop,
  managerViewToJson,
  type PendingInvite,
  saveActivity,
  type Contact,
  type SentLink,
  saveJoin,
  dropActivity,
  keptOnEnter,
  saveTake,
  takeOf,
  joinToken,
  forgetAll,
  saveSession,
  saveShop,
  shopFromJson,
  shopToJson,
} from "./store";
import { day, type Lang, money, parseMoney, splitMoney, TEXT, when } from "./text";

const EXPLORER = "https://preprod.cardanoscan.io";
const REPO = "https://github.com/maxi95bahiablanca-hue/Kaja";
const FAUCET_URL = (import.meta.env.VITE_FAUCET_URL ?? "").trim();
const UTXOS_PROJECT_ID = (import.meta.env.VITE_UTXOS_PROJECT_ID ?? "").trim();
/** What a new business needs in test ADA to open its safe and give pockets. */
/** Below this, a new business asks the faucet for test ADA (it gives 260; the whole trial uses about 234). */
const START_ADA = 200_000_000n;
const USD = 1_000_000n;
const LANG_KEY = "kaja.lang.v1";

type Cip30 = { name?: string; icon?: string; enable: () => Promise<never> };
type Sheet =
  | { kind: "load" }
  | { kind: "pay"; to?: string }
  | { kind: "team" }
  | { kind: "addManager" }
  | { kind: "manager"; i: number }
  | { kind: "wallets" }
  | { kind: "inviteLink"; invite: PendingInvite }
  | { kind: "approve"; request: PayRequest; i: number }
  | { kind: "schedule"; to?: string }
  | { kind: "contact"; address: string }
  | { kind: "movement"; id: string }
  | { kind: "link" }
  | { kind: "linkReady"; link: SentLink }
  | null;

export type TrackFn = <R>(
  row: { kind: ActivityKind; title: string; amount?: bigint; note?: string; who?: string; link?: string; to?: string; quiet?: boolean; background?: boolean; requestId?: string; inviteId?: string; onUnsure?: () => void },
  task: (step: Step) => Promise<R>,
) => Promise<R | undefined>;
type Tab = "home" | "movements" | "agenda" | "more";

const installed = (): [string, Cip30][] =>
  Object.entries((window as unknown as { cardano?: Record<string, Cip30> }).cardano ?? {}).filter(([, w]) => typeof w?.enable === "function");

const initialLang = (): Lang => {
  try {
    const kept = localStorage.getItem(LANG_KEY);
    if (kept === "es" || kept === "en") return kept;
  } catch {
    // No storage: follow the browser.
  }
  return navigator.language?.startsWith("es") ? "es" : "en";
};

/** An example note fitting whom the money goes to (by the contact's kind), or a plain hint. */
const notePlaceholder = (t: T, contacts: Contact[], address?: string) => {
  const kind = contacts.find((c) => c.address === address)?.category;
  return (kind && t.pay.notePhs[kind]) || t.pay.notePh;
};

/** An address someone can be paid at on the test network: a key's, with a good checksum (address.ts). */
export const isTestAddress = (a: string) => isKeyAddress(a.trim());
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "K";

export function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const t = TEXT[lang];
  const [kaja, setKaja] = useState<KajaApp | null>(null);
  const [entering, setEntering] = useState(false);
  const [shop, setShopState] = useState<AppShop | null>(null);
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [tab, setTab] = useState<Tab>("home");
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rules = useRef<Record<string, string>>({});
  // A manager's invitation link, kept across reloads.
  const [join] = useState(() => {
    const fromLink = joinFromHash();
    const saved = loadJoin();
    if (fromLink) {
      // The link's secret leaves the address bar (and the history) at once.
      history.replaceState(null, "", window.location.pathname + window.location.search);
      // Opened again after accepting: this phone keeps its own token for that invitation.
      const own = joinToken(fromLink.id);
      if (own) {
        saveJoin({ id: fromLink.id, token: own });
        return { id: fromLink.id, token: own };
      }
      saveJoin(fromLink);
    }
    return fromLink ?? saved;
  });
  const [pendingRequests, setPendingRequests] = useState<{ request: PayRequest; i: number }[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[] | null>(null);
  const brakeTarget = useRef(true);
  /** When the owner asked to release the brake (for the countdown until the chain shows the proposal). */
  const releaseStarted = useRef(0);
  /** What the owner last asked of the brake, shown until the chain shows it (a few minutes at most). */
  const brakeIntent = useRef<{ on: boolean; until: number } | null>(null);
  const [inviteState, setInviteState] = useState<Record<string, { status: string; address?: string; robotCode?: string }>>({});
  // A payment link this page was opened with: the recipient's screen.
  const [claim] = useState(() => (/cobrar=/.test(window.location.hash) ? { link: payLinkFromHash(window.location.hash) } : null));

  useEffect(() => {
    document.documentElement.lang = lang === "es" ? "es-AR" : "en";
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // Not kept: fine.
    }
  }, [lang]);

  // The business as it is now, for work that finishes later.
  const shopRef = useRef<AppShop | null>(null);
  shopRef.current = shop;
  const setShop = useCallback(
    (given: AppShop | null) => {
      // One contact per address, whatever path added it.
      const next = given?.contacts ? { ...given, contacts: given.contacts.filter((c, i, all) => all.findIndex((x) => x.address === c.address) === i) } : given;
      shopRef.current = next;
      setShopState(next);
      if (kaja) saveShop(kaja.keyHash, next);
    },
    [kaja],
  );

  /**
   * Change the business from its latest state. Work that finishes later (a
   * transaction, a poll) must use this: a business captured before it would
   * drop whatever changed in between.
   */
  const updateShop = useCallback(
    (change: (s: AppShop) => AppShop) => {
      setShopState((prev) => {
        if (!prev) return prev;
        const given = change(prev);
        const next = given.contacts ? { ...given, contacts: given.contacts.filter((c, i, all) => all.findIndex((x) => x.address === c.address) === i) } : given;
        shopRef.current = next;
        if (kaja) saveShop(kaja.keyHash, next);
        return next;
      });
    },
    [kaja],
  );

  // The test network's suppliers, at addresses the faucet keeps: a safe can pay someone on its first tap.
  useEffect(() => {
    if (!hasBoard || !shop || shop.seeded) return;
    let live = true;
    void testContacts()
      .then((list) => {
        if (!live) return;
        const known = new Set((shop.contacts ?? []).map((c) => c.address));
        updateShop((shop) => ({ ...shop, seeded: true, contacts: [...(shop.contacts ?? []), ...list.filter((c) => !known.has(c.address)).map((c) => ({ ...c, test: true }))] }));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [shop, setShop]);

  // The test network's sample schedule, once the safe has its first dollars:
  // the rent, a salary and a weekly supplier, the supplier's first one due in
  // a few minutes. Only with the browser's own key, which signs by itself.
  const seeding = useRef(false);
  useEffect(() => {
    if (!hasBoard || !kaja || kaja.kind !== "browser" || !shop?.seeded || shop.agendaSeeded || seeding.current) return;
    if (!status || status.safe < 500n * USD) return;
    const by = (alias: string) => (shop.contacts ?? []).find((c) => c.test && c.alias === alias);
    const bakery = by("donjose");
    const landlord = by("inmonorte");
    const employee = by("luciagomez");
    if (!bakery || !landlord || !employee) return;
    seeding.current = true;
    updateShop((shop) => ({ ...shop, agendaSeeded: true }));
    const at9 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0, 0).getTime();
    const now = new Date();
    const firstOfNext = at9(new Date(now.getFullYear(), now.getMonth() + 1, 1));
    const nextHalf = now.getDate() < 15 ? at9(new Date(now.getFullYear(), now.getMonth(), 15)) : firstOfNext;
    const plans = [
      { c: bakery, amount: 10n * USD, firstDue: () => Date.now() + 3 * 60_000, every: 7 * DAY, count: 4, note: "Pedido semanal" },
      { c: landlord, amount: 80n * USD, firstDue: () => firstOfNext, every: 30 * DAY, count: 3, note: "Alquiler del local" },
      { c: employee, amount: 50n * USD, firstDue: () => nextHalf, every: 15 * DAY, count: 4, note: "Sueldo quincenal" },
    ];
    void (async () => {
      for (const x of plans) {
        await track({ kind: "schedule", title: x.c.name, amount: -(x.amount * BigInt(x.count)), note: x.note, to: x.c.address, who: t.you, quiet: true }, async (step) => {
          // Set up in the background: a refusal (a coin the indexer still listed) is tried again.
          for (let attempt = 1; ; attempt++) {
            try {
              return await kaja.schedulePayment(shop, { beneficiary: x.c.address, amount: x.amount, firstDue: x.firstDue(), every: x.every, count: x.count, note: x.note }, step);
            } catch (error) {
              if (attempt >= 3) throw error;
              await new Promise((r) => setTimeout(r, 15_000));
            }
          }
        });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kaja, shop, status]);

  /** Get the pocket of an invitation ready in the background, so accepting it takes one transaction. */
  const preparing = useRef<Record<string, Promise<PocketPlan | undefined>>>({});
  const prepare = useCallback(
    (inv: PendingInvite) => {
      if (!kaja || !shop) return;
      preparing.current[inv.id] = kaja
        .preparePocket(shop, { cap: inv.cap, suppliers: inv.supplier ? [inv.supplier.address] : [] })
        .then((plan) => {
          updateShop((s) => ({ ...s, invites: (s.invites ?? []).map((x) => (x.id === inv.id ? { ...x, prepared: plan } : x)) }));
          return plan;
        })
        .catch((e) => {
          console.warn("kaja: prepare", String((e as Error)?.message ?? e).slice(0, 200));
          return undefined;
        });
    },
    [kaja, shop, updateShop],
  );

  /** Turn an error into a sentence the visitor can act on. */
  const explain = useCallback(
    (error: unknown): string => {
      const e = error as { kajaCode?: string; status?: number; message?: string; info?: string };
      // A message already written for the person: shown as it is.
      if (e?.kajaCode === "text" && e.message) return e.message;
      if (e?.kajaCode === "wrongNetwork") return t.errors.wrongNetwork;
      // An invitation link that expired, was used, or never was: said as such.
      if (e?.kajaCode === "board" && e.status === 409 && /being paid|already answered/.test(e.message ?? "")) return t.errors.alreadyAnswered;
      if (e?.kajaCode === "board" && e.status === 429) return t.errors.boardBusy;
      if (e?.kajaCode === "board" && [403, 404, 409, 410].includes(e.status ?? 0)) return t.errors.inviteGone;
      if (e?.kajaCode === "faucet" && /daily limit/.test(e.message ?? "")) return t.errors.faucetDaily;
      if (e?.kajaCode === "faucet") return e.status === 429 ? t.errors.faucetWait : e.status === 503 ? t.errors.faucetEmpty : t.errors.faucetDown;
      const text = typeof error === "string" ? error : String(e?.info ?? e?.message ?? error);
      if (/declin|reject|cancel/i.test(text) && /user|sign/i.test(text)) return t.errors.cancelled;
      for (const [hash, rule] of Object.entries(rules.current)) if (text.includes(hash)) return t.errors.refused(t.errors.rules[rule] ?? rule);
      if (/protocol's own address/.test(text)) return t.errors.protocolAddress;
      if (/Nothing waits at this link/.test(text)) return t.link.gone;
      if (/ERR_NETWORK|Network Error|Failed to fetch/i.test(text)) return t.errors.network;
      if (/insufficient|not enough|are missing|no ADA-only UTxO/i.test(text)) return t.errors.funds;
      // The pocket's own refusals, said plainly.
      const cap = /Over today's cap: (\d+) left/.exec(text);
      if (cap) return t.errors.overCap(money(BigInt(cap[1]!), lang));
      const safeHolds = /The safe holds (\d+)/.exec(text);
      if (safeHolds) return t.errors.safeHolds(money(BigInt(safeHolds[1]!), lang));
      const holds = /The pocket holds (\d+)/.exec(text);
      if (holds) return t.errors.pocketHolds(money(BigInt(holds[1]!), lang));
      if (/is not one of the pocket's suppliers/.test(text)) return t.errors.notSupplier;
      if (/subscription lapsed/.test(text)) return t.errors.lapsed;
      if (/The wallet was not found on chain|The safe or the brake could not be read/i.test(text)) return t.errors.safeMissing;
      const cause = (error as { cause?: unknown })?.cause;
      console.warn("kaja: error", text.slice(0, 400), cause ? `| cause: ${String((cause as Error)?.message ?? cause).slice(0, 600)}` : "");
      return t.errors.generic;
    },
    [t],
  );

  // ------------------------------------------------------------ entering

  const enter = useCallback(
    async (how: { kind: "browser" } | { kind: "wallet"; wallet: string; cip30: Cip30 }) => {
      setEntering(true);
      try {
        const { KajaApp } = await import("./chain");
        const k = how.kind === "browser" ? await KajaApp.connectBrowser() : await KajaApp.connectWallet(how.cip30);
        // A wallet made in this browser tops itself up when an operation needs test ADA.
        k.faucetUrl = FAUCET_URL;
        // The subscription an operation paid on the way: its own row, so the safe's money adds up.
        k.onCharge = (due) =>
          setActivity((list) => {
            const next: Activity[] = [{ id: `sub-${Date.now()}`, at: Date.now(), kind: "subscription", title: TEXT[initialLang()].more.subscription, amount: (-due).toString(), status: "done" }, ...list];
            saveActivity(k.keyHash, next);
            return next;
          });
        saveSession(how.kind === "browser" ? { kind: "browser" } : { kind: "wallet", wallet: how.wallet });
        // Rows left working by a closed page: with a transaction, it is
        // checked on the chain (done when it shows, failed when it never
        // does); without one, nothing went out and the row goes.
        const { kept: kept0, dropped: dropped0 } = keptOnEnter(loadActivity(k.keyHash));
        // Rows dropped here stay dropped (the merge with other tabs must not bring them back).
        for (const id of dropped0) dropActivity(id);
        saveActivity(k.keyHash, kept0);
        setActivity(relabel(kept0, initialLang()));
        const kept = loadShop(k.keyHash);
        setShopState(kept);
        setKaja(k);
        setSheet(null);
      } catch (error) {
        setToast(explain(error));
      } finally {
        setEntering(false);
      }
    },
    [explain],
  );

  // Opening the app in a new browser: in at once, with a business already
  // prepared (with some history) from the site's pool, or, when none is
  // ready, a new one prepared here. #fresh asks for a new one.
  const [auto, setAuto] = useState(() => firstVisit({ join: !!join, claim: !!claim }));
  useEffect(() => {
    if (!auto) return;
    void (async () => {
      const fresh = window.location.hash === "#fresh";
      if (fresh) history.replaceState(null, "", window.location.pathname + window.location.search);
      if (!fresh && FAUCET_URL) await claimPrepared(FAUCET_URL).catch(() => false);
      await enter({ kind: "browser" });
      setAuto(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back to the panel after a reload.
  useEffect(() => {
    const session = loadSession();
    if (!session) return;
    if (session.kind === "browser") void enter({ kind: "browser" });
    else {
      const t0 = setTimeout(() => {
        const found = installed().find(([key]) => key === session.wallet);
        if (found) void enter({ kind: "wallet", wallet: found[0], cip30: found[1] });
      }, 800);
      return () => clearTimeout(t0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signOut = () => {
    saveSession(null);
    saveJoin(null);
    setKaja(null);
    setShopState(null);
    setStatus(null);
    setActivity([]);
    setTab("home");
  };

  // ------------------------------------------------------------ status

  /** The shared board: invitations answered, and managers' requests. */
  /** The pocket's public plan, on the board for its manager: only their pocket's suppliers, by name and address. */
  const publishPlan = async (s: AppShop, m: ManagerEntry) => {
    if (!m.invite) return;
    const suppliers = m.pocket.pocket.suppliers;
    const theirs = (s.contacts ?? []).filter((c) => suppliers.includes(c.address)).map((c) => ({ name: c.name, address: c.address }));
    await givePocket(m.invite.id, m.invite.ownerToken, managerViewToJson({ version: 1, shopName: s.name, safe: s.safe, pause: s.pause, manager: m, contacts: theirs }));
  };

  // Rows of operations this page is running now (pending.ts leaves them alone).
  const running = useRef(new Set<string>());
  const activityRef = useRef<Activity[]>([]);
  activityRef.current = activity;

  /**
   * Settle what was sent and not seen through (pending.ts): rows by the
   * chain, approvals by telling the board. On entering, and on every refresh.
   */
  const reconciling = useRef(false);
  const reconcile = useCallback(async () => {
    // One at a time; the owner's and the manager's alike (a manager has no shop here).
    if (!kaja || reconciling.current) return;
    reconciling.current = true;
    try {
    const s = shopRef.current;
    const decisions = await settle(activityRef.current, { seen: (tx) => kaja.txSeen(tx), now: Date.now(), running: running.current });
    for (const d of decisions) {
      const row = activityRef.current.find((a) => a.id === d.id);
      if (!row) continue;
      if (d.late) setToast(t.errors.late(row.title));
      let answered: boolean | undefined;
      if (d.answer && row.requestId && s) {
        const inv = s.managers.find((m) => m.invite?.id === row.inviteId)?.invite;
        if (inv) answered = await answerRequest(row.requestId, inv.ownerToken, d.answer, d.answer === "approved" ? row.tx : undefined, takeOf(row.requestId)).then(() => true, settledElsewhere);
      }
      const several = ["load", "unschedule", "manager", "open", "brake", "request", "close"].includes(row.kind);
      const patch: Partial<Activity> = {
        ...(d.status ? { status: d.status } : {}),
        ...(d.status === "done" && several && row.status !== "done" ? { error: t.errors.lastStepUnsure } : {}),
        ...(d.status === "failed" ? { error: t.errors.notConfirmed, ...(d.expired ? { expired: true } : {}) } : {}),
        ...(answered ? { answered: true } : {}),
      };
      if (Object.keys(patch).length === 0) continue;
      setActivity((list) => {
        const next = list.map((a) => (a.id === d.id ? { ...a, ...patch } : a));
        saveActivity(kaja.keyHash, next);
        return next;
      });
    }
    } finally {
      reconciling.current = false;
    }
  }, [kaja, t]);

  // Settling runs for the owner and the manager alike, every half minute, not while the page is hidden.
  useEffect(() => {
    if (!kaja) return;
    void reconcile();
    const id = setInterval(() => {
      if (!document.hidden) void reconcile();
    }, 30_000);
    return () => clearInterval(id);
  }, [kaja, reconcile]);

  // The last status read, for polls that should not restart whenever it changes.
  const statusRef = useRef<AppStatus | null>(null);
  statusRef.current = status;

  const pollBoard = useCallback(async () => {
    if (!hasBoard || !shop) return;
    // A pocket given but whose plan never reached the board (the page closed, the board failed): given again.
    for (const m of shop.managers) {
      if (!m.invite || m.invite.robot) continue;
      const got = await getInvite(m.invite.id, m.invite.ownerToken).catch(() => null);
      if (got?.status === "accepted") void publishPlan(shop, m).catch(() => {});
    }
    const states: Record<string, { status: string; address?: string; robotCode?: string }> = {};
    for (const inv of shop.invites ?? []) {
      const got = await getInvite(inv.id, inv.ownerToken).catch(() => null);
      if (got) states[inv.id] = { status: got.status, address: got.address };
    }
    for (const inv of shop.invites ?? []) {
      if (!inv.robot || !states[inv.id] || states[inv.id]!.status !== "accepted") continue;
      const robot = await robotStatus(inv.id, inv.ownerToken).catch(() => null);
      if (robot?.code) states[inv.id] = { ...states[inv.id]!, robotCode: robot.code };
    }
    setInviteState(states);
    // An invitation nobody accepted in its day no longer works: it leaves the panel.
    const stale = (shop.invites ?? []).filter((inv) => states[inv.id]?.status === "open" && Date.now() - inv.createdAt > 24 * 3_600_000);
    if (stale.length > 0) updateShop((s) => ({ ...s, invites: (s.invites ?? []).filter((x) => !stale.some((y) => y.id === x.id)) }));
    const pending: { request: PayRequest; i: number }[] = [];
    const paid: Activity[] = [];
    for (const [i, m] of shop.managers.entries()) {
      if (!m.invite) continue;
      const list = await listRequests(m.invite.id, m.invite.ownerToken).catch(() => []);
      // A closed pocket's requests can no longer be paid: not shown as waiting.
      const closed = statusRef.current?.managers[i]?.open === false;
      for (const r of list) {
        // Waiting, or left "paying" for more than ten minutes (a page closed while paying): the owner sees it again, to check.
        if (!closed && (r.status === "pending" || payingStuck(r))) pending.push({ request: r, i });
        // What a manager paid within the rules: a row of the money list.
        // Named from the owner's contacts, never by the manager; and said to be the manager's report.
        if (r.status === "paid") paid.push({ id: `mgr-${r.id}`, at: r.createdAt, kind: "pay", title: contactName(shop.contacts, r.to) ?? shortAddress(r.to), amount: `-${r.amount}`, note: [t.approvals.reported, r.note].filter(Boolean).join(" · "), who: m.name, to: r.to, status: "done", tx: r.tx });
      }
    }
    setPendingRequests(pending);
    if (paid.length > 0 && kaja)
      setActivity((list) => {
        const fresh = paid.filter((p) => !list.some((a) => a.id === p.id));
        if (fresh.length === 0) return list;
        const merged = [...fresh, ...list].sort((a, b) => b.at - a.at);
        saveActivity(kaja.keyHash, merged);
        return merged;
      });
  }, [shop, kaja]);

  /**
   * The owner's scheduled payments, and the installments the executor paid
   * since the last look: each becomes a row in the money list.
   */
  const pollSchedules = useCallback(async () => {
    if (!kaja || !shop) return;
    const now = await kaja.schedules().catch(() => null);
    if (!now) return;
    const before = loadSeen(kaja.keyHash);
    // Cancellations under way or done (a failed one leaves the schedule there): not installments.
    // A cancellation that failed after sending (its second step, loading the safe) may still have cancelled: one with a transaction counts.
    const cancelled = new Set(activity.filter((a) => a.kind === "unschedule" && (a.status !== "failed" || !!a.tx)).map((a) => a.note ?? ""));
    const paid: Activity[] = [];
    for (const old of before) {
      const same = (x: ScheduleItem) => x.schedule.beneficiary === old.beneficiary && String(x.schedule.amount) === old.amount && x.schedule.every === old.every;
      const next = now.find((x) => same(x) && x.schedule.due >= old.due + old.every);
      const still = now.find((x) => same(x) && x.schedule.due === old.due);
      if (still || cancelled.has(old.key)) continue;
      // The last one gone before its date was cancelled (maybe from another device), not paid.
      if (next || (old.remaining === 1 && old.due <= Date.now())) {
        const name = (shop.contacts ?? []).find((c) => c.address === old.beneficiary)?.name ?? `${old.beneficiary.slice(0, 14)}…`;
        // Every installment paid since it was last seen (several, if the app was closed meanwhile).
        const count = Math.max(1, old.remaining - (next ? next.schedule.remaining : 0));
        for (let n = 0; n < count; n++)
          paid.push({ id: `inst-${old.key}-${n}`, at: old.due + n * old.every, kind: "installment", title: name, amount: `-${old.amount}`, to: old.beneficiary, status: "done", ...(next && n === count - 1 ? { tx: next.utxo.input.txHash } : {}) });
      }
    }
    if (paid.length > 0)
      setActivity((list) => {
        const fresh = paid.filter((p) => !list.some((a) => a.id === p.id));
        const merged = [...fresh, ...list].sort((a, b) => b.at - a.at);
        saveActivity(kaja.keyHash, merged);
        return merged;
      });
    saveSeen(kaja.keyHash, now);
    setSchedules(now);
  }, [kaja, shop, activity]);

  /** Links still waiting: once nothing waits at one, it was received (or taken back here). */
  const pollLinks = useCallback(async () => {
    if (!kaja || !shop) return;
    // A link left "sending" by a closed page: waiting if its money is there, else forgotten after a while.
    const sending = (shop.links ?? []).filter((l) => l.state === "sending" && Date.now() - l.at > 60_000);
    for (const l of sending) {
      const there = await kaja.linkWaiting(l.id).catch(() => undefined);
      if (there === undefined) continue;
      if (there !== null) updateShop((shop) => ({ ...shop, links: (shop.links ?? []).map((x) => (x.id === l.id ? { ...x, state: "waiting" } : x)) }));
      else {
        // Its money is not there: dropped (with its key) only once its operation surely did not go.
        if (linkGoneForSure(activityRef.current.find((a) => a.link === l.id), l, Date.now())) updateShop((shop) => ({ ...shop, links: (shop.links ?? []).filter((x) => x.id !== l.id) }));
      }
    }
    const waiting = (shop.links ?? []).filter((l) => l.state === "waiting" && Date.now() - l.at > 60_000);
    if (waiting.length === 0) return;
    const gone = new Set<string>();
    for (const l of waiting) if ((await kaja.linkWaiting(l.id).catch(() => 0n)) === null) gone.add(l.id);
    if (gone.size > 0) updateShop((shop) => ({ ...shop, links: (shop.links ?? []).map((l) => (gone.has(l.id) && l.state === "waiting" ? { ...l, state: "received" } : l)) }));
  }, [kaja, shop, setShop]);

  // One refresh at a time, every half minute, not while the page is hidden,
  // from the business as it is now (a change to it does not start another).
  const polls = useRef({ pollBoard, pollSchedules, pollLinks });
  polls.current = { pollBoard, pollSchedules, pollLinks };
  const refreshing = useRef(false);
  const refreshAgain = useRef(false);
  const refresh = useCallback(async () => {
    const s = shopRef.current;
    if (!kaja || !s) return;
    // One at a time: asked meanwhile (after an operation), it runs once more right after.
    if (refreshing.current) {
      refreshAgain.current = true;
      return;
    }
    refreshing.current = true;
    try {
      // All of them finish before the next refresh may start (one failing does not let another round in).
      const results = await Promise.allSettled([
        polls.current.pollBoard(),
        polls.current.pollSchedules(),
        polls.current.pollLinks(),
        (async () => {
          rules.current = kaja.ruleHashes(s);
          setStatus(await kaja.status(s));
        })(),
      ]);
      // Keep the last status; the next refresh tries again.
      for (const r of results) if (r.status === "rejected") console.warn("kaja: status", String((r.reason as Error)?.message ?? r.reason).slice(0, 300));
    } finally {
      refreshing.current = false;
      if (refreshAgain.current) {
        refreshAgain.current = false;
        setTimeout(() => void refreshRef.current(), 0);
      }
    }
  }, [kaja]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const hasShop = !!shop;
  useEffect(() => {
    if (!hasShop) return;
    void refresh();
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30_000);
    return () => clearInterval(id);
  }, [refresh, hasShop]);
  // A test manager acts within seconds: look at the board more often while one is at work.
  // While a test manager is invited, or for its first quarter of an hour with a pocket (it lives three hours, then stops).
  const robotAtWork =
    !!shop &&
    ((shop.invites ?? []).some((i) => i.robot && Date.now() - i.createdAt < 3 * 3_600_000) ||
      activity.some((a) => a.kind === "manager" && Date.now() - a.at < 15 * 60_000 && shop.managers.some((m) => m.invite?.robot && m.name === a.title)));
  useEffect(() => {
    if (!robotAtWork) return;
    const id = setInterval(() => {
      if (!document.hidden) void pollBoard();
    }, 5_000);
    return () => clearInterval(id);
  }, [robotAtWork, pollBoard]);

  // ------------------------------------------------------------ operations

  /** Run an operation as one row of the activity list, which changes state in place. */
  const track = useCallback(
    async <T,>(
      row: { kind: ActivityKind; title: string; amount?: bigint; note?: string; who?: string; link?: string; to?: string; quiet?: boolean; background?: boolean; requestId?: string; inviteId?: string; onUnsure?: () => void },
      task: (step: Step) => Promise<T>,
    ): Promise<T | undefined> => {
      if (!kaja) return undefined;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      running.current.add(id);
      const owner = kaja.keyHash;
      const update = (patch: Partial<Activity>) =>
        setActivity((list) => {
          const next = list.map((a) => (a.id === id ? { ...a, ...patch } : a));
          saveActivity(owner, next);
          return next;
        });
      setActivity((list) => {
        const next: Activity[] = [{ id, at: Date.now(), kind: row.kind, title: row.title, amount: row.amount?.toString(), note: row.note, who: row.who, link: row.link, to: row.to, status: "signing", ...(row.requestId ? { requestId: row.requestId } : {}), ...(row.inviteId ? { inviteId: row.inviteId } : {}) }, ...list];
        saveActivity(owner, next);
        return next;
      });
      // Work in the background does not hold the screen.
      const holds = !row.quiet && !row.background;
      if (holds) setBusy(true);
      try {
        // A step's own "done" is one transaction of several: the row is done when the task is.
        const result = await task((phase, tx) => update({ status: phase === "done" ? "waiting" : phase, ...(tx ? { tx, sentAt: Date.now() } : {}) }));
        update({ status: "done" });
        return result;
      } catch (error) {
        // Sent, and it may have gone in: not a failure. The row keeps its
        // transaction and the chain decides (pending.ts); nothing offers to
        // do it again meanwhile.
        const maybe = error as { kajaMaybeSent?: boolean; kajaTx?: string };
        if (maybe?.kajaMaybeSent) {
          update({ status: "unsure", ...(maybe.kajaTx ? { tx: maybe.kajaTx } : {}) });
          if (!row.quiet) setToast(t.errors.unsure);
          row.onUnsure?.();
          return undefined;
        }
        const why = explain(error);
        if (row.quiet) {
          // Work done in the background: a failure leaves no row and no message.
          dropActivity(id, true);
          setActivity((list) => {
            const next = list.filter((a) => a.id !== id);
            saveActivity(owner, next);
            return next;
          });
          console.warn("kaja: background", why);
          return undefined;
        }
        update({ status: "failed", error: why });
        setToast(why);
        return undefined;
      } finally {
        running.current.delete(id);
        if (holds) setBusy(false);
        // Again a little later too: the chain's indexer (and a short cache
        // in front of it) can show the old balance for some seconds.
        void refresh();
        setTimeout(() => void refresh(), 20_000);
      }
    },
    [kaja, explain, refresh, t],
  );

  // A brake change left half done (the page was closed before it was applied):
  // a wallet made in this browser finishes it by itself, once in a while.
  const lastBrakeFix = useRef(0);
  useEffect(() => {
    if (!kaja || !shop || kaja.kind !== "browser" || busy) return;
    if (status?.brake !== "releasing" && status?.brake !== "pending") return;
    if (activity.some((a) => a.kind === "brake" && (a.status === "signing" || a.status === "waiting" || a.status === "unsure"))) return;
    if (Date.now() - lastBrakeFix.current < 180_000) return;
    lastBrakeFix.current = Date.now();
    const on = status.brake === "pending";
    brakeTarget.current = on;
    if (!on) releaseStarted.current = Date.now();
    void track({ kind: "brake", title: on ? t.home.brakeOn : t.home.brakeOff, quiet: true }, (step) => kaja.setBrake(shop, on, step));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // Cancelling a scheduled payment: asked first; what comes back goes back
  // into the safe (it comes out of the script to this wallet, then is loaded).
  const [cancelling, setCancelling] = useState<string[]>([]);
  const keptContacts = useRef<Contact[]>([]);
  const cancelSchedule = async (item: ScheduleItem, title: string) => {
    if (!kaja || !shop) return;
    const key = seenKey(item);
    if (cancelling.includes(key)) return;
    const held = BigInt(item.utxo.output.amount.find((a) => a.unit !== "lovelace")?.quantity ?? "0");
    // Into the safe, unless the safe is of an earlier version (it cannot take it): then it stays in the wallet, and that is said.
    const intoSafe = !status?.outdated && !status?.missing;
    const ask = intoSafe ? t.agenda.cancelConfirm(title, money(held, lang)) : status?.missing ? t.agenda.cancelNoSafe(title, money(held, lang)) : t.agenda.cancelToWallet(title, money(held, lang));
    if (!window.confirm(ask)) return;
    setCancelling((list) => [...list, key]);
    try {
      await track({ kind: "unschedule", title, amount: held, who: t.you, note: key }, async (step) => {
        const tx = await kaja.cancelScheduled(item.utxo, step);
        if (held > 0n && intoSafe) await kaja.load(shop, held, step);
        return tx;
      });
    } finally {
      setCancelling((list) => list.filter((k) => k !== key));
      void pollSchedules();
    }
  };

  // A sheet just closed: the rest of a double tap must not reach what was
  // behind it (another sheet, a button).
  const hadSheet = useRef(false);
  useEffect(() => {
    if (sheet) {
      hadSheet.current = true;
      return;
    }
    if (!hadSheet.current) return;
    hadSheet.current = false;
    const swallow = (e: Event) => {
      e.stopPropagation();
      e.preventDefault();
    };
    document.addEventListener("click", swallow, true);
    const t0 = setTimeout(() => document.removeEventListener("click", swallow, true), 400);
    return () => {
      clearTimeout(t0);
      document.removeEventListener("click", swallow, true);
    };
  }, [sheet]);

  // The activity's fixed words follow the language on screen.
  useEffect(() => {
    setActivity((list) => relabel(list, lang));
  }, [lang]);

  // ------------------------------------------------------------ screens

  if (claim) return <ClaimApp t={t} lang={lang} link={claim.link} explain={explain} />;
  if (!kaja && auto) return <div className="app-loading" role="status" aria-label={t.entry.entering}><Icon name="loader" className="spin" /></div>;
  if (!kaja) return <Entry t={t} lang={lang} setLang={setLang} entering={entering} onEnter={enter} sheet={sheet} setSheet={setSheet} toast={toast} setToast={setToast} join={join} />;
  if (join)
    return (
      <>
        <ManagerApp t={t} lang={lang} setLang={setLang} kaja={kaja} join={join} activity={activity} busy={busy} track={track} onError={(e) => setToast(explain(e))} onSignOut={signOut} />
        {toast && <Toast text={toast} onClose={() => setToast(null)} />}
      </>
    );
  if (!shop)
    return (
      <Preparing
        explain={explain}
        t={t}
        lang={lang}
        kaja={kaja}
        track={track}
        activity={activity}
        onOpened={(s) => {
          setShop(keptContacts.current.length ? { ...s, contacts: [...(s.contacts ?? []), ...keptContacts.current.filter((c) => !(s.contacts ?? []).some((x) => x.address === c.address))] } : s);
          keptContacts.current = [];
          // What the safe started with: the first row of the money list, so it adds up from the start.
          if (kaja.openedWith > 0n)
            setActivity((list) => {
              const next: Activity[] = [{ id: `first-${Date.now()}`, at: Date.now(), kind: "load", title: t.onboarding.firstLoad, amount: kaja.openedWith.toString(), status: "done" }, ...list];
              saveActivity(kaja.keyHash, next);
              return next;
            });
        }}
        toast={toast}
        setToast={setToast}
        // Leaving a business never finished: a test wallet of this browser is left behind, so coming back is a new visitor's.
        // Leaving after the preparation failed or stalled: a test wallet of this browser is left behind
        // (asked first), so coming back is a new visitor's. Otherwise, leaving as always.
        onSignOut={(abandon) => {
          if (!abandon || kaja.kind !== "browser") return signOut();
          if (!window.confirm(t.onboarding.leaveConfirm)) return;
          leaveUnfinished();
          window.location.assign("/app.html");
        }}
        onReadyOne={
          kaja.kind !== "browser" || !FAUCET_URL
            ? undefined
            : async () => {
                // One already prepared, from the pool, in place of this one (left behind).
                if (!window.confirm(t.onboarding.readyOneConfirm)) return true;
                const taken = await claimPrepared(FAUCET_URL, undefined, undefined, { contacts: keptContacts.current, ownerKept: kaja.ownerKept }).catch(() => false);
                if (taken) {
                  window.location.reload();
                  return true;
                }
                return false;
              }
        }
      />
    );

  const brakeBusy = activity.some((a) => a.kind === "brake" && (a.status === "signing" || a.status === "waiting"));
  // While the brake is being pulled or released, say which: by what was asked, not by the chain's state halfway.
  const brakeState = shownBrake({ working: brakeBusy, target: brakeTarget.current, chain: status?.brake ?? "off", intent: brakeIntent.current, now: Date.now() });

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><div className="logo"><i /></div><span className="name">{shop.name}</span></div>
        <button className="avatar" onClick={() => setTab("more")} aria-label={t.tabs.more}>{initials(shop.name)}</button>
      </header>
      <div className="testnet"><span className="dot" />{t.testnet}</div>

      <main className="content">
        {tab === "home" && (
          <Home
            onNewSafe={() => {
              // Asked first; the contacts stay for the new safe (managers need new pockets).
              if (!window.confirm(t.home.newSafeConfirm)) return;
              const contacts = shop.contacts ?? [];
              void (async () => {
                // A test wallet of this browser: a business already prepared, as a new visitor gets, when the pool has one.
                setBusy(true);
                const taken = kaja.kind === "browser" && FAUCET_URL ? await claimPrepared(FAUCET_URL, undefined, undefined, { contacts, ownerKept: kaja.ownerKept }).catch(() => false) : false;
                // Taken, or another tab already opened a new one: this page goes to it.
                if (taken) {
                  window.location.reload();
                  return;
                }
                setBusy(false);
                // None ready (or a wallet extension): a new safe for this wallet, prepared here.
                keptContacts.current = contacts;
                setShop(null);
              })();
            }}
            t={t}
            lang={lang}
            shop={shop}
            status={status}
            activity={activity}
            brakeState={brakeState}
            settingUp={activity.filter((a) => a.kind === "manager" && (a.status === "signing" || a.status === "waiting" || (a.status === "done" && Date.now() - a.at < 180_000))).map((a) => a.title)}
            busy={busy}
            onSheet={setSheet}
            onTab={setTab}
            invites={(shop.invites ?? []).map((inv) => ({ inv, state: inviteState[inv.id] }))}
            soon={(schedules ?? []).filter((x) => !x.legacy && x.schedule.due - Date.now() < 24 * 3_600_000)}
            onCancelScheduled={(item, title) =>
              void cancelSchedule(item, title)
            }
            requests={pendingRequests}
            onRejectInvite={(inv) => {
              void cancelInvite(inv.id, inv.ownerToken).catch(() => {});
              updateShop((shop) => ({ ...shop, invites: (shop.invites ?? []).filter((x) => x.id !== inv.id) }));
            }}
            onGive={(inv, address) => {
              void track({ kind: "manager", title: inv.name, who: t.you }, async (step) => {
                // A pocket still being prepared is waited for, not planned twice.
                const prepared = inv.prepared ?? (await preparing.current[inv.id]);
                const entry = await kaja.addManager(shop, { name: inv.name, managerAddress: address, cap: inv.cap, suppliers: inv.supplier ? [inv.supplier.address] : [] }, step, { prepared, noAda: inv.robot });
                const withInvite = { ...entry, invite: { id: inv.id, ownerToken: inv.ownerToken, ...(inv.robot ? { robot: true } : {}) } };
                const contacts = [...(shop.contacts ?? []), ...(inv.supplier && !(shop.contacts ?? []).some((c) => c.address === inv.supplier!.address) ? [inv.supplier] : [])];
                // From the business as it is now: other work may have changed it meanwhile.
                const s = shopRef.current ?? shop;
                const next = { ...s, managers: [...s.managers, withInvite], contacts: [...(s.contacts ?? []), ...(inv.supplier && !(s.contacts ?? []).some((c) => c.address === inv.supplier!.address) ? [inv.supplier] : [])], invites: (s.invites ?? []).filter((x) => x.id !== inv.id) };
                setShop(next);
                // The manager sees only the suppliers of their own pocket, by name and address.
                const suppliers = withInvite.pocket.pocket.suppliers;
                const theirs = contacts.filter((c) => suppliers.includes(c.address)).map((c) => ({ name: c.name, address: c.address }));
                await givePocket(inv.id, inv.ownerToken, managerViewToJson({ version: 1, shopName: shop.name, safe: shop.safe, pause: shop.pause, manager: withInvite, contacts: theirs }));
                return next;
              }).then((next) => {
                // A test manager starts with two days of its budget in its pocket.
                if (!next || !inv.robot) return;
                const i = next.managers.length - 1;
                const amount = 2n * inv.cap < (status?.safe ?? 0n) ? 2n * inv.cap : (status?.safe ?? 0n);
                if (amount > 0n) void track({ kind: "topup", title: inv.name, amount: -amount, who: t.you }, (step) => kaja.topUp(next, i, amount, step));
              });
            }}
            release={{ startedAt: releaseStarted.current, pending: status?.brakePending ?? null }}
            brakeWorking={brakeBusy}
            onBrake={() => {
              const on = tapTarget(brakeState);
              brakeTarget.current = on;
              brakeIntent.current = { on, until: Date.now() + (on ? 4 : 10) * 60_000 };
              if (!on) releaseStarted.current = Date.now();
              // In the background: the rest of the app stays usable while the brake changes (it says so itself).
              void track({ kind: "brake", title: on ? t.home.brakeOn : t.home.brakeOff, background: true }, (step) => kaja.setBrake(shop, on, step).then(() => true)).then((done) => {
                // Not done (it failed, or may not have gone): the chain's state is what is shown.
                if (!done) brakeIntent.current = null;
              });
            }}
          />
        )}
        {tab === "movements" && (
          <>
            <h1 className="page-title" style={{ fontSize: 24, margin: "22px 4px 14px" }}>{t.movements.title}</h1>
            <Movements t={t} lang={lang} list={activity} links={shop.links} onLink={(link) => setSheet({ kind: "linkReady", link })} onOpen={(a) => setSheet({ kind: "movement", id: a.id })} />
          </>
        )}
        {tab === "agenda" && (
          <Agenda
            t={t}
            lang={lang}
            shop={shop}
            busy={busy}
            items={schedules}
            paid={activity.filter((a) => a.kind === "installment")}
            cancelling={cancelling}
            setting={activity.filter((a) => a.kind === "schedule" && (a.status === "signing" || a.status === "waiting"))}
            onAdd={() => setSheet({ kind: "schedule" })}
            onCancel={(item, title) =>
              void cancelSchedule(item, title)
            }
          />
        )}
        {tab === "more" && (
          <More
            t={t}
            lang={lang}
            kaja={kaja}
            shop={shop}
            status={status}
            busy={busy}
            setLang={setLang}
            onPayAhead={() => void track({ kind: "subscription", title: t.more.subscription, amount: -(status?.base ?? 0n) }, (step) => kaja.payAhead(shop, 1, step))}
            onOpenFile={(s) => {
              // Only this wallet's own business; and contacts that change are said first.
              if (s.safe.ownerKeyHash !== kaja.keyHash) {
                setToast(t.more.notYours);
                return;
              }
              const { added, moved } = contactChanges(shop.contacts, s.contacts);
              if ((added.length || moved.length) && !window.confirm(t.more.contactsChange(added, moved))) return;
              setShop(s);
            }}
            onRename={(name) => {
              setShop({ ...shop, name });
              // Managers see the new name too.
              for (const inv of [...shop.managers.map((m) => m.invite).filter((x): x is NonNullable<typeof x> => !!x), ...(shop.invites ?? [])]) void renameOnBoard(inv.id, inv.ownerToken, name).catch(() => {});
            }}
            activity={activity}
            onSignOut={signOut}
            onForget={() => {
              forgetAll();
              signOut();
            }}
          />
        )}
      </main>

      <nav className="tabbar" aria-label="Kaja">
        {(["home", "movements", "agenda", "more"] as const).map((id) => (
          <button key={id} className={`tab${tab === id ? " on" : ""}`} onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined}>
            <Icon name={{ home: "home", movements: "list", agenda: "calendar", more: "more" }[id]} />
            {t.tabs[id]}
          </button>
        ))}
      </nav>

      {sheet?.kind === "load" && (
        <LoadSheet t={t} lang={lang} busy={busy} onClose={() => setSheet(null)} onLoad={(amount) => {
          setSheet(null);
          void track({ kind: "load", title: t.load.title, amount, who: t.you }, (step) => kaja.load(shop, amount, step));
        }} />
      )}
      {sheet?.kind === "pay" && (
        <PaySheet t={t} lang={lang} kaja={kaja} shop={shop} status={status} busy={busy} preset={sheet.to} activity={activity} onClose={() => setSheet(null)} onLink={() => setSheet({ kind: "link" })} onPay={(p) => {
          setSheet(null);
          if (p.save && p.name && !(shop.contacts ?? []).some((c) => c.address === p.to)) updateShop((shop) => ({ ...shop, contacts: [...(shop.contacts ?? []), { name: p.name, address: p.to }] }));
          void track({ kind: "pay", title: p.name || `${p.to.slice(0, 14)}…`, amount: -p.amount, note: p.note, to: p.to, who: p.from < 0 ? t.you : shop.managers[p.from]?.name }, (step) =>
            p.from < 0 ? kaja.payFromSafe(shop, p.to, p.amount, p.note, step) : kaja.payFromPocket(shop, p.from, p.to, p.amount, p.note, step),
          );
        }} />
      )}
      {sheet?.kind === "team" && (
        <TeamSheet
          t={t}
          lang={lang}
          shop={shop}
          status={status}
          onClose={() => setSheet(null)}
          onSheet={setSheet}
          onRobot={
            hasBoard
              ? async () => {
                  setSheet(null);
                  try {
                    const name = t.team.robotName;
                    const supplier = (shop.contacts ?? []).find((c) => c.test);
                    const created = await createInvite(shop.name, name);
                    await startRobot(created.id, created.managerToken, lang);
                    const inv: PendingInvite = { ...created, name, cap: 50n * USD, supplier: supplier ? { name: supplier.name, address: supplier.address } : undefined, createdAt: Date.now(), robot: true };
                    updateShop((shop) => ({ ...shop, invites: [...(shop.invites ?? []), inv] }));
                    setTab("home");
                    prepare(inv);
                  } catch (e) {
                    setToast(explain(e));
                  }
                }
              : undefined
          }
        />
      )}
      {sheet?.kind === "inviteLink" && <InviteLinkSheet t={t} invite={sheet.invite} onClose={() => setSheet(null)} onCancel={() => { updateShop((shop) => ({ ...shop, invites: (shop.invites ?? []).filter((x) => x.id !== sheet.invite.id) })); setSheet(null); }} />}
      {sheet?.kind === "approve" && (
        <ApproveSheet
          t={t}
          lang={lang}
          shop={shop}
          request={sheet.request}
          i={sheet.i}
          pocket={status?.managers[sheet.i]?.balance}
          onTopUp={() => setSheet({ kind: "manager", i: sheet.i })}
          busy={busy}
          onClose={() => setSheet(null)}
          onApprove={() => {
            const { request, i } = sheet;
            setSheet(null);
            setPendingRequests((list) => list.filter((x) => x.request.id !== request.id));
            const m = shop.managers[i];
            // The row carries the request: whatever happens, the board is told once the chain says (pending.ts).
            void track({ kind: "request", title: contactName(shop.contacts, request.to) ?? shortAddress(request.to), amount: -BigInt(request.amount), note: request.note, who: m.name, to: request.to, requestId: request.id, inviteId: m.invite!.id }, async (step) => {
              // Taken on the board first: another tab, or a second tap, cannot pay it again.
              const take = (await answerRequest(request.id, m.invite!.ownerToken, "paying")).takeId;
              saveTake(request.id, take);
              let tx: string;
              try {
                tx = await kaja.payFromPocket(shop, i, request.to, BigInt(request.amount), request.note, step);
              } catch (error) {
                // Not paid when it surely did not go out; left taken when it may have.
                if (!(error as { kajaMaybeSent?: boolean })?.kajaMaybeSent) await answerRequest(request.id, m.invite!.ownerToken, "pending", undefined, take).catch(() => {});
                throw error;
              }
              // Said on the board with its transaction; if the board does not take it now, the row says so and it is told later.
              const told = await answerRequest(request.id, m.invite!.ownerToken, "approved", tx, take).then(() => true, () => false);
              if (told)
                setActivity((list) => {
                  const next = list.map((a) => (a.requestId === request.id && a.tx === tx ? { ...a, answered: true } : a));
                  saveActivity(kaja.keyHash, next);
                  return next;
                });
              return tx;
            });
          }}
          onReject={() => {
            const { request, i } = sheet;
            setSheet(null);
            void answerRequest(request.id, shop.managers[i].invite!.ownerToken, "rejected").then(() => void refresh()).catch((e) => setToast(explain(e)));
          }}
          unsettled={unsettledFor(activity, sheet.request.id, { to: sheet.request.to, amount: sheet.request.amount })}
          onBackToPending={() => {
            const { request, i } = sheet;
            setSheet(null);
            void answerRequest(request.id, shop.managers[i].invite!.ownerToken, "pending").then(() => void refresh()).catch((e) => setToast(explain(e)));
          }}
        />
      )}
      {sheet?.kind === "addManager" && (
        <AddManagerSheet t={t} lang={lang} busy={busy} onClose={() => setSheet(null)} onInvite={async (m) => {
          try {
            const created = await createInvite(shop.name, m.name);
            const inv: PendingInvite = { ...created, name: m.name, cap: m.cap, supplier: m.supplier, createdAt: Date.now() };
            updateShop((shop) => ({ ...shop, invites: [...(shop.invites ?? []), inv], contacts: [...(shop.contacts ?? []), ...(m.supplier && !(shop.contacts ?? []).some((c) => c.address === m.supplier!.address) ? [m.supplier] : [])] }));
            setSheet({ kind: "inviteLink", invite: inv });
            prepare(inv);
          } catch (e) {
            setToast(explain(e));
          }
        }} onAdd={(m) => {
          setSheet(null);
          void track({ kind: "manager", title: m.name, who: t.you }, async (step) => {
            const entry = await kaja.addManager(shop, m, step);
            updateShop((s) => ({ ...s, managers: [...s.managers, entry], contacts: [...(s.contacts ?? []), ...m.supplierNames.filter((c) => !(s.contacts ?? []).some((x) => x.address === c.address))] }));
            return entry;
          });
        }} />
      )}
      {sheet?.kind === "manager" && shop.managers[sheet.i] && (
        <ManagerSheet
          t={t}
          lang={lang}
          shop={shop}
          i={sheet.i}
          pocketUrl={`${EXPLORER}/address/${kaja.pocketAddress(shop, sheet.i)}`}
          status={status?.managers[sheet.i]}
          busy={busy}
          onClose={() => setSheet(null)}
          safe={status?.safe}
          onMove={(amount) => {
            const i = sheet.i;
            setSheet(null);
            void track({ kind: "topup", title: shop.managers[i].name, amount: -amount, who: t.you }, (step) => kaja.topUp(shop, i, amount, step));
          }}
          onSuppliers={(list, names) => {
            const i = sheet.i;
            setSheet(null);
            void track({ kind: "suppliers", title: shop.managers[i].name, who: t.you }, async (step) => {
              const entry = await kaja.setSuppliers(shop, i, list, step);
              // From the business as it is now (React may run an updater later: not relied on for the value).
              const s = shopRef.current ?? shop;
              const next = {
                ...s,
                managers: s.managers.map((m, j) => (j === i ? entry : m)),
                contacts: [...(s.contacts ?? []), ...names.filter((c) => !(s.contacts ?? []).some((x) => x.address === c.address))],
              };
              setShop(next);
              // The manager's screen gets the new list too.
              await publishPlan(next, entry).catch(() => {});
            });
          }}
          onClosePocket={() => {
            const i = sheet.i;
            setSheet(null);
            void track({ kind: "close", title: shop.managers[i].name, who: t.you }, (step) => kaja.closePocket(shop, i, step));
          }}
        />
      )}
      {sheet?.kind === "schedule" && (
        <ScheduleSheet t={t} lang={lang} kaja={kaja} shop={shop} status={status} busy={busy} preset={sheet.to} onClose={() => setSheet(null)} onSchedule={(p) => {
          setSheet(null);
          if (p.save && p.name && !(shop.contacts ?? []).some((c) => c.address === p.beneficiary)) updateShop((shop) => ({ ...shop, contacts: [...(shop.contacts ?? []), { name: p.name, address: p.beneficiary }] }));
          void track({ kind: "schedule", title: p.name || `${p.beneficiary.slice(0, 14)}…`, amount: -(p.amount * BigInt(p.count)), note: p.note, to: p.beneficiary, who: t.you }, (step) =>
            kaja.schedulePayment(shop, { beneficiary: p.beneficiary, amount: p.amount, firstDue: p.firstDue, every: p.every, count: p.count, note: p.note }, step),
          );
        }} />
      )}
      {sheet?.kind === "contact" && (
        <ContactSheet
          t={t}
          lang={lang}
          contact={(shop.contacts ?? []).find((c) => c.address === sheet.address) ?? { name: `${sheet.address.slice(0, 14)}…`, address: sheet.address }}
          activity={activity}
          schedules={schedules ?? []}
          onClose={() => setSheet(null)}
          onPay={() => setSheet({ kind: "pay", to: sheet.address })}
          onSchedule={() => setSheet({ kind: "schedule", to: sheet.address })}
          onOpen={(a) => setSheet({ kind: "movement", id: a.id })}
          onToast={setToast}
        />
      )}
      {sheet?.kind === "movement" && activity.find((a) => a.id === sheet.id) && (
        <MovementSheet
          t={t}
          lang={lang}
          kaja={kaja}
          a={activity.find((a) => a.id === sheet.id)!}
          contact={(() => {
            const a = activity.find((x) => x.id === sheet.id)!;
            return (shop.contacts ?? []).find((c) => (a.to ? c.address === a.to : c.name === a.title));
          })()}
          onClose={() => setSheet(null)}
          onContact={(address) => setSheet({ kind: "contact", address })}
        />
      )}
      {sheet?.kind === "link" && (
        <LinkSheet t={t} lang={lang} available={status?.safe ?? 0n} busy={busy} onClose={() => setSheet(null)} onSend={(x) => {
          setSheet(null);
          void (async () => {
            const { key, linkHash } = await kaja.newLink();
            const link: SentLink = { id: linkHash, key, name: x.name, note: x.note, amount: x.amount.toString(), at: Date.now(), state: "waiting" };
            // Kept with its key before the money goes: a page closed meanwhile can still share it or take it back.
            updateShop((shop) => ({ ...shop, links: [{ ...link, state: "sending" }, ...(shop.links ?? [])] }));
            // Shown at once, with its progress: ready to share as soon as the money is on the chain.
            setSheet({ kind: "linkReady", link: { ...link, state: "sending" } });
            let unsure = false;
            const tx = await track({ kind: "link", title: x.name, amount: -x.amount, note: x.note, who: t.you, link: linkHash, onUnsure: () => (unsure = true) }, (step) => kaja.sendByLink(shop, linkHash, x.amount, x.note, step));
            // Sent: waiting (put back if a poll dropped it meanwhile). Maybe sent: kept "sending", with its key,
            // until the chain says. Surely not sent: dropped.
            updateShop((shop) => {
              const others = (shop.links ?? []).filter((l) => l.id !== linkHash);
              return { ...shop, links: tx ? [link, ...others] : unsure ? [{ ...link, state: "sending" }, ...others] : others };
            });
            // Not sent: its sheet closes (the row says why).
            if (!tx) {
              setSheet((s) => (s?.kind === "linkReady" && s.link.id === linkHash ? null : s));
              return;
            }
            setSheet((s) => (s === null || (s.kind === "linkReady" && s.link.id === linkHash) ? { kind: "linkReady", link } : s));
          })();
        }} />
      )}
      {sheet?.kind === "linkReady" && (
        <LinkReadySheet
          t={t}
          lang={lang}
          link={(shop.links ?? []).find((l) => l.id === sheet.link.id) ?? sheet.link}
          url={payLinkUrl(window.location.origin, { key: sheet.link.key, owner: kaja.keyHash, from: shop.name, to: sheet.link.name, note: sheet.link.note, amount: sheet.link.amount })}
          shopName={shop.name}
          busy={busy}
          onClose={() => setSheet(null)}
          onToast={setToast}
          onTakeBack={() => {
            const link = sheet.link;
            setSheet(null);
            // Marked first, so the check for received links never reads it as received.
            const mark = (state: SentLink["state"]) => (s: AppShop) => ({ ...s, links: (s.links ?? []).map((l) => (l.id === link.id ? { ...l, state } : l)) });
            updateShop(mark("back"));
            void track({ kind: "linkback", title: link.name, amount: BigInt(link.amount), who: t.you }, (step) => kaja.reclaimLink(shop, link.id, step)).then((tx) => {
              if (!tx) updateShop(mark("waiting"));
            });
          }}
        />
      )}
      {toast && <Toast text={toast} onClose={() => setToast(null)} />}
    </div>
  );
}

type T = (typeof TEXT)["es"];

const DAY = 86_400_000;

type ScheduleItem = Awaited<ReturnType<KajaApp["schedules"]>>[number];
type Seen = { key: string; beneficiary: string; amount: string; every: number; due: number; remaining: number };
const SEEN = "kaja.app.schedules.v1";
const seenKey = (x: ScheduleItem) => `${x.schedule.beneficiary}:${x.schedule.amount}:${x.schedule.every}:${x.schedule.due}`;
function loadSeen(owner: string): Seen[] {
  try {
    return JSON.parse(localStorage.getItem(`${SEEN}.${owner}`) ?? "[]");
  } catch {
    return [];
  }
}
function saveSeen(owner: string, items: ScheduleItem[]) {
  try {
    localStorage.setItem(
      `${SEEN}.${owner}`,
      JSON.stringify(items.map((x) => ({ key: seenKey(x), beneficiary: x.schedule.beneficiary, amount: String(x.schedule.amount), every: x.schedule.every, due: x.schedule.due, remaining: x.schedule.remaining }))),
    );
  } catch {
    // Not kept: paid installments show up only while this page is open.
  }
}

function Agenda(p: {
  t: T;
  lang: Lang;
  shop: AppShop;
  busy: boolean;
  items: ScheduleItem[] | null;
  paid: Activity[];
  setting?: Activity[];
  cancelling?: string[];
  onAdd: () => void;
  onCancel: (item: ScheduleItem, title: string) => void;
}) {
  const { t, lang, shop, items } = p;
  const nameOf = (a: string) => (shop.contacts ?? []).find((c) => c.address === a)?.name ?? `${a.slice(0, 14)}…${a.slice(-6)}`;
  return (
    <>
      <h1 className="page-title" style={{ fontSize: 24, margin: "22px 4px 8px" }}>{t.agenda.title}</h1>
      <p className="lede" style={{ fontSize: 14.5, margin: "0 4px 6px" }}>{t.agenda.lede}</p>
      <p className="legal" style={{ textAlign: "left", margin: "0 4px 4px" }}>{t.agenda.noticeText}</p>
      <div className="section-h"><h2>{t.agenda.upcoming}</h2></div>
      <div className="card">
        {(p.setting ?? []).map((a) => (
          <div key={a.id} className="row">
            <div className="ic"><Icon name="loader" className="spin" /></div>
            <div className="meta"><div className="t">{a.title}</div><div className="s">{t.agenda.setting}</div></div>
            <div className="amt">{money(-BigInt(a.amount ?? "0"), lang)}</div>
          </div>
        ))}
        {items === null && <p className="empty"><Icon name="loader" className="spin" /></p>}
        {items?.length === 0 && <p className="empty">{t.agenda.empty}</p>}
        {items?.map((item) => (
          <div key={`${item.utxo.input.txHash}#${item.utxo.input.outputIndex}`} className="row">
            <div className="ic"><Icon name="calendar" /></div>
            <div className="meta">
              <div className="t">{nameOf(item.schedule.beneficiary)}</div>
              <div className="s wrap">{item.legacy ? t.agenda.legacy : <>{day(item.schedule.due, lang)} · {t.agenda.left(item.schedule.remaining)}{item.schedule.due < Date.now() - 30 * 60_000 ? ` · ${t.agenda.late}` : ""}</>}</div>
            </div>
            <div style={{ display: "grid", justifyItems: "end", gap: 4 }}>
              <div className="amt">{money(item.schedule.amount, lang)}</div>
              {p.cancelling?.includes(seenKey(item)) ? (
                <span className="linkbtn" aria-live="polite"><Icon name="loader" className="spin" small /> {t.agenda.cancelling}</span>
              ) : (
                <button className="linkbtn" disabled={p.busy || (p.cancelling?.length ?? 0) > 0} onClick={() => p.onCancel(item, nameOf(item.schedule.beneficiary))}>{t.agenda.cancel}</button>
              )}
            </div>
          </div>
        ))}
      </div>
      {p.paid.length > 0 && (
        <>
          <div className="section-h"><h2>{t.agenda.paid}</h2></div>
          <Movements t={t} lang={lang} list={p.paid} />
        </>
      )}
      {/* Room under the last row, so the round button never covers its Cancel. */}
      <div aria-hidden="true" style={{ height: 80 }} />
      <button className="fab" onClick={p.onAdd} disabled={p.busy} aria-label={t.agenda.add} title={t.agenda.add}><Icon name="plus" /></button>
    </>
  );
}

function ScheduleSheet(p: {
  t: T;
  lang: Lang;
  kaja: KajaApp;
  shop: AppShop;
  status: AppStatus | null;
  busy: boolean;
  preset?: string;
  onClose: () => void;
  onSchedule: (x: { beneficiary: string; name: string; amount: bigint; firstDue: number; every: number; count: number; note: string; save: boolean }) => void;
}) {
  const { t, lang, shop, status } = p;
  const contacts = shop.contacts ?? [];
  // Dates as the phone shows them: local days, not UTC ones.
  const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const tomorrow = new Date(Date.now() + DAY);
  const [recipient, setRecipient] = useState<Recipient | null>(() => presetRecipient(contacts, p.preset));
  const to = recipient?.address ?? "";
  const [text, setText] = useState("");
  const [date, setDate] = useState(localDay(tomorrow));
  const [repeat, setRepeat] = useState<"once" | "weekly" | "monthly">("monthly");
  const [times, setTimes] = useState("12");
  const [note, setNote] = useState("");
  const amount = parseMoney(text, lang);
  const count = repeat === "once" ? 1 : Math.max(1, Math.min(60, Number(times) || 1));
  const total = amount ? amount * BigInt(count) : 0n;
  // The first payment at 09:00, local time, on the chosen day.
  // 09:00 in Argentina (the business's time), whatever the phone's clock says.
  const nineAR = new Date(`${date}T09:00:00-03:00`).getTime();
  // Today, after 09:00 has passed: in a few minutes, not in the past.
  const firstDue = nineAR < Date.now() ? Date.now() + 5 * 60_000 : nineAR;
  const soonToday = nineAR < Date.now();
  const every = repeat === "weekly" ? 7 * DAY : 30 * DAY;
  // Not before today (a past date would be "paid" at once, with a date in the past).
  const past = date < localDay(new Date());
  const timesOff = repeat !== "once" && times !== "" && String(count) !== times;
  const over = total > (status?.safe ?? 0n);
  const ok = amount && isTestAddress(to) && Number.isFinite(firstDue) && !past && !over;
  return (
    <SheetFrame title={t.agenda.add} onClose={p.onClose}>
      <RecipientPicker t={t} lang={lang} kaja={p.kaja} contacts={contacts} value={recipient} onChange={setRecipient} />
      <AmountInput lang={lang} value={text} onChange={setText} />
      <div className="seg" style={{ justifyContent: "center" }}>
        {(["once", "weekly", "monthly"] as const).map((r) => (
          <button key={r} className={`chipbtn${repeat === r ? " on" : ""}`} onClick={() => setRepeat(r)}>{t.agenda.repeats[r]}</button>
        ))}
      </div>
      <label className="field"><span className="k">{repeat === "once" ? t.agenda.when : t.agenda.first}</span><input type="date" lang={lang === "es" ? "es-AR" : "en"} value={date} min={localDay(new Date())} onChange={(e) => setDate(e.target.value)} /></label>
      {repeat !== "once" && <label className="field"><span className="k">{t.agenda.times}</span><input value={times} onChange={(e) => setTimes(e.target.value.replace(/\D/g, ""))} inputMode="numeric" /></label>}
      {past && <p className="err" role="alert" style={{ margin: "4px 2px 8px" }}>{t.agenda.pastDate}</p>}
      {!past && soonToday && <p className="hint" style={{ margin: "4px 2px 8px" }}>{t.agenda.todaySoon}</p>}
      {timesOff && <p className="hint" style={{ margin: "4px 2px 8px" }}>{t.agenda.timesRange(count)}</p>}
      {amount && over ? <p className="err" role="alert" style={{ margin: "4px 2px 8px" }}>{t.pay.overSafe(money(status?.safe ?? 0n, lang))}</p> : null}
      <label className="field"><span className="k">{t.pay.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={notePlaceholder(t, contacts, to)} maxLength={120} /></label>
      {amount ? <p className="hint">{t.agenda.total(money(total, lang))}</p> : null}
      <button className="btn accent" disabled={p.busy || !ok} onClick={() => amount && recipient && p.onSchedule({ beneficiary: to, name: recipient.name, amount, firstDue, every, count, note: note.trim(), save: recipient.isNew && recipient.name.length > 0 })}>
        {t.agenda.schedule(amount ? money(amount, lang) : "")}
      </button>
    </SheetFrame>
  );
}

// ------------------------------------------------------------ entry

function Entry(p: {
  t: T;
  lang: Lang;
  setLang: (l: Lang) => void;
  entering: boolean;
  onEnter: (how: { kind: "browser" } | { kind: "wallet"; wallet: string; cip30: Cip30 }) => void;
  sheet: Sheet;
  setSheet: (s: Sheet) => void;
  toast: string | null;
  setToast: (s: string | null) => void;
  join: { id: string; token: string } | null;
}) {
  const { t } = p;
  const [wallets, setWallets] = useState<[string, Cip30][]>([]);
  const [invitedBy, setInvitedBy] = useState<string | null>(null);
  useEffect(() => {
    if (p.join) void getInvite(p.join.id, p.join.token).then((i) => setInvitedBy(i.shop)).catch(() => setInvitedBy(null));
  }, [p.join]);
  useEffect(() => {
    setWallets(installed());
    const id = setTimeout(() => setWallets(installed()), 1200);
    return () => clearTimeout(id);
  }, []);
  // When the faucet can fund only a few more visitors, say so before entering.
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!FAUCET_URL) return;
    void fetch(`${FAUCET_URL.replace(/\/+$/, "")}/health`)
      .then((r) => r.json())
      .then((h: { low?: boolean }) => setBusy(!!h.low))
      .catch(() => {});
  }, []);
  return (
    <div className="app">
      <div className="entry">
        <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 16 }}>
          <button className="btn ghost sm" style={{ width: "auto" }} onClick={() => p.setLang(p.lang === "es" ? "en" : "es")}><Icon name="globe" small />{p.lang === "es" ? "EN" : "ES"}</button>
        </div>
        <div className="mark"><i /></div>
        <h1>{p.join ? t.manager.invitedTitle(invitedBy ?? "Kaja") : t.entry.title}</h1>
        {busy && <p className="err" role="status" style={{ margin: "0 0 12px" }}>{t.errors.faucetEmpty}</p>}
        <p className="lede">{p.join ? t.manager.invitedText : t.entry.lede}</p>
        <div className="stack">
          {UTXOS_PROJECT_ID ? (
            <button className="btn light" disabled={p.entering}><GoogleMark />{t.entry.google}</button>
          ) : (
            <button className="btn light" disabled={p.entering} onClick={() => p.onEnter({ kind: "browser" })}>
              {p.entering ? <><Icon name="loader" className="spin" />{t.entry.entering}</> : t.entry.enter}
            </button>
          )}
          <button className="btn" disabled={p.entering} onClick={() => p.setSheet({ kind: "wallets" })}><Icon name="wallet" />{t.entry.wallet}</button>
          <p className="legal">{t.entry.testnet}<br />{t.entry.custody}</p>
        </div>
      </div>
      {p.sheet?.kind === "wallets" && (
        <SheetFrame title={t.entry.walletPick} onClose={() => p.setSheet(null)}>
          <div className="card">
            {wallets.map(([key, w]) => (
              <button key={key} className="row" onClick={() => p.onEnter({ kind: "wallet", wallet: key, cip30: w })}>
                {w.icon ? <img src={w.icon} alt="" width={28} height={28} style={{ borderRadius: 8 }} /> : <div className="ic"><Icon name="wallet" /></div>}
                <div className="meta"><div className="t">{w.name ?? key}</div></div>
                <Icon name="chev" />
              </button>
            ))}
            {wallets.length === 0 && <p className="empty">{t.entry.noWallet}</p>}
          </div>
          <button className="btn" style={{ marginTop: 12 }} onClick={() => p.onEnter({ kind: "browser" })}>{t.entry.browser}</button>
        </SheetFrame>
      )}
      {p.toast && <Toast text={p.toast} onClose={() => p.setToast(null)} />}
    </div>
  );
}

// ------------------------------------------------------------ onboarding

const NAME_KEY = "kaja.app.name.v1";
const readName = (owner: string) => {
  try {
    return localStorage.getItem(`${NAME_KEY}.${owner}`) ?? "";
  } catch {
    return "";
  }
};
const writeName = (owner: string, name: string) => {
  try {
    localStorage.setItem(`${NAME_KEY}.${owner}`, name);
  } catch {
    // Kept for this visit only.
  }
};

/**
 * The panel, at once, while the business's safe is prepared on the chain in
 * the background: test funds, then the brake and the safe's rules (at the
 * same time), then the safe with its first dollars. The name is asked here,
 * without blocking anything.
 */
function Preparing(p: {
  t: T;
  lang: Lang;
  kaja: KajaApp;
  track: TrackFn;
  activity: Activity[];
  onOpened: (s: AppShop) => void;
  toast: string | null;
  setToast: (s: string | null) => void;
  /** `abandon`: the preparation failed or stalled (a browser wallet is then left behind, after asking). */
  onSignOut: (abandon?: boolean) => void;
  /** A browser wallet: start with a business already prepared instead; false when none is ready. */
  onReadyOne?: () => Promise<boolean>;
  explain: (error: unknown) => string;
}) {
  const { t, kaja } = p;
  const [stage, setStage] = useState(1);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState(() => readName(kaja.keyHash));
  const [editing, setEditing] = useState(() => !readName(kaja.keyHash));
  const started = useRef(false);
  const total = 3;
  // A step forward (a stage, a transaction): when none comes for too long, it is said, with a retry
  // that reloads the page (what runs stops; the opening continues where it stopped).
  const lastProgress = useRef(Date.now());

  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    lastProgress.current = Date.now();
    setStuck(false);
  }, [stage, failed, p.activity]);
  useEffect(() => {
    const id = setInterval(() => setStuck(prepStuck(lastProgress.current, Date.now(), failed)), 15_000);
    return () => clearInterval(id);
  }, [failed]);
  /** Failures in a row: from the second, a business already prepared is offered first. */
  const [failures, setFailures] = useState(0);
  // Offered only while this opening's safe is not on the chain (once it is, it holds money: retrying resumes it).
  const [safeExists, setSafeExists] = useState(true);
  const [noneReady, setNoneReady] = useState(false);
  useEffect(() => {
    if (!failed && !stuck) return;
    let live = true;
    void kaja.unfinishedSafeOnChain().then((on) => live && setSafeExists(on));
    return () => {
      live = false;
    };
  }, [failed, stuck, kaja]);

  const run = useCallback(async () => {
    setFailed(false);
    if (FAUCET_URL) {
      setStage(1);
      // Quiet (a retried request leaves no row), but why it failed is said here.
      let why: unknown = null;
      const ok = await p.track({ kind: "faucet", title: t.kinds.faucet, quiet: true }, (step) =>
        kaja.fundFromFaucet(FAUCET_URL, START_ADA, step).catch((error) => {
          why = error;
          throw error;
        }),
      );
      // A balance that cannot be read (the service restarting) is a failure too: the person can try again.
      const low = ok === undefined && (await kaja.balances().then((b) => b.ada < 100_000_000n, () => true));
      if (low) {
        if (why) p.setToast(p.explain(why));
        setFailed(true);
        setFailures((n) => n + 1);
        return;
      }
    }
    const shop = await p
      .track({ kind: "open", title: t.onboarding.opened }, (step) => kaja.openShop(readName(kaja.keyHash) || t.onboarding.defaultName, step, (n) => setStage(n)))
      .catch(() => undefined);
    if (!shop) {
      setFailed(true);
      setFailures((n) => n + 1);
      return;
    }
    p.onOpened({ ...shop, name: readName(kaja.keyHash) || t.onboarding.defaultName });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kaja]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
  }, [run]);

  // While it is prepared, "in a few seconds"; once preparing failed, what to do instead.
  const soon = () => p.setToast(failed ? t.onboarding.retryFirst : t.onboarding.soon);
  const shown = Math.min(stage, total);
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><div className="logo"><i /></div><span className="name">{name || t.onboarding.defaultName}</span></div>
        <button className="avatar" onClick={() => p.onSignOut(failed || stuck)} aria-label={t.more.signOut} title={t.more.signOut}><Icon name="logout" small /></button>
      </header>
      <div className="testnet"><span className="dot" />{t.testnet}</div>
      <main className="content">
        <div className={`card prep${failed || stuck ? " failed" : ""}`} role="status" aria-live="polite">
          <div className="prep-head">
            <div className={`ic${failed || stuck ? " warn" : " ok"}`}><Icon name={failed || stuck ? "alert" : "loader"} className={failed || stuck ? undefined : "spin"} /></div>
            <div className="meta">
              <div className="t">{failed ? t.onboarding.failed : stuck ? t.onboarding.stuck : t.onboarding.preparing}</div>
              <div className="s wrap">{failed ? (p.toast ?? t.onboarding.failedText) : stuck ? t.onboarding.stuckText : `${t.onboarding.stage[shown - 1]} · ${shown} ${t.onboarding.of} ${total} · ${t.onboarding.eta}`}</div>
            </div>
            {failed && <button className={`btn${failures >= 2 && p.onReadyOne && !safeExists ? "" : " accent"} sm`} style={{ width: "auto" }} onClick={() => void run()}>{t.onboarding.retry}</button>}
            {stuck && !failed && <button className="btn accent sm" style={{ width: "auto" }} onClick={() => window.location.reload()}>{t.onboarding.retry}</button>}
          </div>
          {/* Another way out: a business already prepared, as a new visitor gets (first, after two failures). */}
          {(failed || stuck) && p.onReadyOne && !safeExists && (
            <>
              <button className={`btn${failures >= 2 ? " accent" : ""}`} style={{ marginTop: 10 }} onClick={() => void p.onReadyOne!().then((taken) => setNoneReady(!taken))}>{t.onboarding.readyOne}</button>
              {noneReady && <p className="hint" role="status" style={{ marginTop: 6 }}>{t.onboarding.noneReady}</p>}
            </>
          )}
          {!failed && !stuck && <div className="meter"><span style={{ transform: `scaleX(${(shown - 0.5) / total})` }} /></div>}
        </div>

        {editing ? (
          <div className="card" style={{ padding: 14, marginTop: 12 }}>
            <label className="field" style={{ marginBottom: 10 }}>
              <span className="k">{t.onboarding.name}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.onboarding.namePh} maxLength={40} />
            </label>
            <button className="btn sm" disabled={!name.trim()} onClick={() => { writeName(kaja.keyHash, name.trim()); setEditing(false); }}>{t.onboarding.saveName}</button>
          </div>
        ) : null}

        <section className="balance">
          <div className="label">{t.home.balance}</div>
          <div className="big"><span className="skeleton" /></div>
        </section>
        <div className="actions">
          <button className="action primary" onClick={soon}><span className="circle"><Icon name="plus" /></span>{t.home.actions.load}</button>
          <button className="action" onClick={soon}><span className="circle"><Icon name="send" /></span>{t.home.actions.pay}</button>
          <button className="action" onClick={soon}><span className="circle"><Icon name="calendar" /></span>{t.home.actions.agenda}</button>
          <button className="action" onClick={soon}><span className="circle"><Icon name="users" /></span>{t.home.actions.team}</button>
        </div>
        <div className="section-h"><h2>{t.home.managers}</h2></div>
        <div className="managers"><button className="card mgr add" onClick={soon}><Icon name="plus" />{t.home.addManager}</button></div>
        <div className="section-h"><h2>{t.home.movements}</h2></div>
        <Movements t={t} lang={p.lang} list={p.activity.slice(0, 4)} />
      </main>
      {p.toast && <Toast text={p.toast} onClose={() => p.setToast(null)} />}
    </div>
  );
}

// ------------------------------------------------------------ home

function Home(p: {
  t: T;
  lang: Lang;
  shop: AppShop;
  status: AppStatus | null;
  activity: Activity[];
  brakeState: "off" | "on" | "starting" | "releasing" | "pending";
  /** Names of managers whose pocket is being given now. */
  settingUp?: string[];
  busy: boolean;
  onSheet: (s: Sheet) => void;
  onTab: (t: Tab) => void;
  onBrake: () => void;
  invites: { inv: PendingInvite; state?: { status: string; address?: string; robotCode?: string } }[];
  requests: { request: PayRequest; i: number }[];
  onGive: (inv: PendingInvite, address: string) => void;
  onRejectInvite: (inv: PendingInvite) => void;
  soon: ScheduleItem[];
  onCancelScheduled: (item: ScheduleItem, title: string) => void;
  onNewSafe: () => void;
  /** The brake's own operation is running (in the background): not tapped again meanwhile. */
  brakeWorking: boolean;
  /** Releasing the brake: when it was asked here, and the brake's proposal the chain shows (for the countdown). */
  release: { startedAt: number; pending: { paused: boolean; applyAfter: number } | null };
}) {
  const { t, lang, status } = p;
  const nameOf = (a: string) => (p.shop.contacts ?? []).find((c) => c.address === a)?.name ?? `${a.slice(0, 14)}…`;
  const [whole, dec] = status ? splitMoney(status.safe, lang) : ["", ""];
  return (
    <>
      {status?.outdated && (
        <div className="card notice stack" role="alert" style={{ marginTop: 14 }}>
          <div className="ic warn"><Icon name="alert" /></div>
          <div className="meta">
            <div className="t">{t.home.outdated}</div>
            <div className="s wrap">{t.home.outdatedText}</div>
          </div>
          <button className="btn accent" disabled={p.busy} onClick={p.onNewSafe}>{t.home.outdatedButton}</button>
        </div>
      )}
      {status?.missing && !status.outdated && (
        <div className="card notice" role="alert" style={{ marginTop: 14 }}>
          <div className="ic warn"><Icon name="alert" /></div>
          <div className="meta"><div className="t">{t.errors.safeMissing}</div></div>
        </div>
      )}
      {/* Before the managers are stopped by a lapsed subscription: said three days ahead. */}
      {/* Managers stop when the subscription is past its 7 days of grace: said three days before. */}
      {status && !status.missing && status.paidUntil > 0 && status.paidUntil + p.shop.safe.subscription.grace - Date.now() < 3 * 86_400_000 && (
        <button className="card notice" onClick={() => p.onTab("more")} style={{ marginTop: 14, textAlign: "left" }}>
          <div className="ic warn"><Icon name="alert" /></div>
          <div className="meta"><div className="t">{status.paidUntil + p.shop.safe.subscription.grace < Date.now() ? t.home.subLapsed : t.home.subSoon(day(status.paidUntil + p.shop.safe.subscription.grace, lang))}</div></div>
        </button>
      )}
      <section className="balance" aria-live="polite">
        <div className="label">{t.home.balance}</div>
        <div className="big">{status ? <>{whole}<small>{dec} USD</small></> : <span className="skeleton" />}</div>
        {status && status.inPockets > 0n && <div className="sub">{t.home.inPockets(money(status.inPockets, lang))}</div>}
      </section>

      <div className="actions">
        <button className="action primary" onClick={() => p.onSheet({ kind: "load" })}><span className="circle"><Icon name="plus" /></span>{t.home.actions.load}</button>
        <button className="action" onClick={() => p.onSheet({ kind: "pay" })}><span className="circle"><Icon name="send" /></span>{t.home.actions.pay}</button>
        <button className="action" onClick={() => p.onTab("agenda")}><span className="circle"><Icon name="calendar" /></span>{t.home.actions.agenda}</button>
        <button className="action" onClick={() => p.onSheet({ kind: "team" })}><span className="circle"><Icon name="users" /></span>{t.home.actions.team}</button>
      </div>

      {p.soon.map((item) => {
        const today = new Date(item.schedule.due).toDateString() === new Date().toDateString() || item.schedule.due < Date.now();
        const who = nameOf(item.schedule.beneficiary);
        return (
          <div key={`${item.utxo.input.txHash}#${item.utxo.input.outputIndex}`} className="card notice">
            <div className="ic warn"><Icon name="calendar" /></div>
            <div className="meta" style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 500 }}>{(today ? t.notice.today : t.notice.tomorrow)(who, money(item.schedule.amount, lang))}</div>
              <button className="linkbtn" disabled={p.busy} onClick={() => p.onCancelScheduled(item, who)}>{t.notice.cancel}</button>
            </div>
          </div>
        );
      })}
      {p.requests.map(({ request, i }) => (
        <button key={request.id} className="card row" style={{ marginBottom: 10 }} onClick={() => p.onSheet({ kind: "approve", request, i })}>
          <div className="ic warn"><Icon name="alert" /></div>
          <div className="meta">
            <div className="t">{t.approvals.card(p.shop.managers[i]?.name ?? "")}</div>
            <div className="s">{t.approvals.detail(money(request.amount, lang), contactName(p.shop.contacts, request.to) ?? t.approvals.newAddress)}{request.note ? ` · «${request.note}»` : ""}</div>
          </div>
          <Icon name="chev" />
        </button>
      ))}
      {p.invites.map(({ inv, state }) =>
        state?.status === "accepted" && state.address ? (
          <AcceptedCard key={inv.id} t={t} inv={inv} address={state.address} robotCode={state.robotCode} busy={p.busy} onGive={() => p.onGive(inv, state.address!)} onReject={() => p.onRejectInvite(inv)} />
        ) : state?.status === "cancelled" ? null : (
          <button key={inv.id} className="card row" style={{ marginBottom: 10 }} onClick={() => p.onSheet({ kind: "inviteLink", invite: inv })}>
            <div className="ic"><Icon name="clock" /></div>
            <div className="meta"><div className="t">{t.invite.waiting(inv.name)}</div><div className="s">{t.invite.resend}</div></div>
            <Icon name="chev" />
          </button>
        ),
      )}

      {(p.shop.contacts ?? []).length > 0 && (
        <>
          <div className="section-h"><h2>{t.contact.list}</h2></div>
          <div className="contacts-strip">
            {(p.shop.contacts ?? []).slice(0, 8).map((c) => (
              <button key={c.address} className="contact-chip" onClick={() => p.onSheet({ kind: "contact", address: c.address })}>
                <span className="ic">{initials(c.name)}</span>
                <span className="n">{c.name.split(" ")[0]}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <div className="section-h"><h2>{t.home.managers}</h2>{p.shop.managers.length > 2 && <button className="linkbtn" onClick={() => p.onSheet({ kind: "team" })}>{t.home.seeAll}</button>}</div>
      <div className="managers">
        {p.shop.managers.slice(0, 3).map((m, i) => {
          const loadingNow = loadingPocket(p.activity, m.name);
          const s = status?.managers[i];
          return (
            <button key={m.pocket.seedUtxo.txHash + i} className="card mgr" onClick={() => p.onSheet({ kind: "manager", i })}>
              <div className="name"><span className={`dot${s && !s.open ? " off" : ""}`} />{m.name}</div>
              {s && !s.open ? (
                <div className="of" style={{ marginTop: 12 }}>{p.settingUp?.includes(m.name) && i === p.shop.managers.length - 1 ? t.home.settingUp : t.home.closed}</div>
              ) : (
                <>
                  {/* Two things, apart: what the pocket holds, and what can still be spent today (the day's limit). */}
                  <div className="left">{s ? money(s.balance, lang) : "—"}</div>
                  <div className="of">{t.home.inPocket}</div>
                  <div className="of">
                    {loadingNow !== null
                      ? t.home.loadingPocket(money(loadingNow, lang))
                      : p.brakeState === "on" || p.brakeState === "releasing"
                        ? t.home.braked
                        : s && s.balance === 0n
                          ? t.home.noMoney
                          : s
                            ? t.home.canSpend(money(s.left < s.balance ? s.left : s.balance, lang), money(m.pocket.pocket.cap, lang))
                            : ""}
                  </div>
                  <div className="meter"><span style={{ transform: `scaleX(${s ? Number(s.left < s.balance ? s.left : s.balance) / Number(s.cap || 1n) : 0})` }} /></div>
                </>
              )}
            </button>
          );
        })}
        {/* Up to four pockets at work: a closed one does not count. */}
        {p.shop.managers.filter((_, i) => status?.managers[i]?.open !== false).length < 4 && (
          <button className="card mgr add" onClick={() => p.onSheet({ kind: "addManager" })}><Icon name="plus" />{t.home.addManager}</button>
        )}
      </div>

      <div className="section-h"><h2>{t.home.movements}</h2>{p.activity.length > 4 && <button className="linkbtn" onClick={() => p.onTab("movements")}>{t.home.seeAll}</button>}</div>
      <Movements t={t} lang={lang} list={p.activity.slice(0, 4)} links={p.shop.links} onLink={(link) => p.onSheet({ kind: "linkReady", link })} onOpen={(a) => p.onSheet({ kind: "movement", id: a.id })} />

      <button className={`card brake${p.brakeState === "on" ? " on" : ""}`} onClick={p.onBrake} disabled={p.busy || p.brakeWorking} aria-pressed={p.brakeState === "on"}>
        <div className={`ic${p.brakeState === "on" ? " warn" : ""}`}><Icon name="power" className={p.brakeState === "starting" || p.brakeState === "releasing" ? "spin" : undefined} /></div>
        <div className="meta" style={{ flex: 1 }}>
          <div style={{ fontSize: 14.5, fontWeight: 500 }}>{t.home.brake}</div>
          {p.brakeState === "releasing" ? (
            <ReleaseCountdown t={t} startedAt={p.release.startedAt} pending={p.release.pending} />
          ) : (
            <div style={{ fontSize: 12.5, color: "var(--faint)" }}>{t.home.brakeText[p.brakeState]}</div>
          )}
        </div>
        <span className={`switch${p.brakeState === "on" || p.brakeState === "starting" ? " on" : ""}`} />
      </button>
    </>
  );
}

/** Releasing the brake: when managers pay again, counted down each second, and why it takes a while. */
export function ReleaseCountdown({ t, startedAt, pending }: { t: T; startedAt: number; pending: { paused: boolean; applyAfter: number } | null }) {
  const [now, setNow] = useState(() => Date.now());
  // Shown only while the brake is being released: its estimate starts with it, and never moves earlier until the chain shows the release itself.
  const since = useRef(startedAt || Date.now());
  const estimate = useRef<number | undefined>(undefined);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);
  estimate.current = nextReleaseEstimate(estimate.current, releaseReadyAt({ startedAt: startedAt || since.current, pending }), !!pending && !pending.paused);
  const left = estimate.current - now;
  return (
    <>
      <div style={{ fontSize: 12.5, color: "var(--faint)" }} aria-live="polite">{left > 1_000 ? t.home.releasingIn(clock(left)) : t.home.releasingSoon}</div>
      <div style={{ fontSize: 12, color: "var(--faint)", marginTop: 2, whiteSpace: "normal" }}>{t.home.releaseWhy}</div>
    </>
  );
}

/** What moves money: everything else is account activity. */
const MONEY: ActivityKind[] = ["load", "pay", "topup", "request", "schedule", "unschedule", "installment", "link", "linkback", "subscription"];
export const moneyOnly = (list: Activity[]) => list.filter((a) => MONEY.includes(a.kind) && a.amount && a.status !== "failed");

/** Money in and out: one row per operation, the amount large, signed and colored. */
export function Movements({ t, lang, list, links, onLink, onOpen }: { t: T; lang: Lang; list: Activity[]; links?: SentLink[]; onLink?: (link: SentLink) => void; onOpen?: (a: Activity) => void }) {
  const rows = moneyOnly(list);
  if (rows.length === 0) return <div className="card"><p className="empty">{t.movements.empty}</p></div>;
  return (
    <div className="card">
      {rows.map((a) => {
        const working = a.status === "signing" || a.status === "waiting";
        const unsure = a.status === "unsure";
        const amount = BigInt(a.amount!);
        const incoming = amount > 0n;
        const link = a.link ? links?.find((l) => l.id === a.link) : undefined;
        const linkState = link ? { sending: t.movements.inProgress, waiting: t.link.waiting, received: t.link.received, back: t.link.back }[link.state] : null;
        // Set aside for the schedule: money that leaves the safe but is not
        // paid to anyone yet. Each installment, later, is paid out of it: it
        // shows, but does not come out of the safe a second time.
        const setAside = a.kind === "schedule";
        // Not money leaving the business: from the safe into a pocket, or out
        // of what was set aside. Shown, without a sign, and not counted twice.
        const fromSetAside = a.kind === "installment" || a.kind === "topup";
        return (
          <div key={a.id} className="row money" onClick={link && onLink ? () => onLink(link) : onOpen ? () => onOpen(a) : undefined} style={(link && onLink) || onOpen ? { cursor: "pointer" } : undefined}>
            <div className={`ic${incoming ? " ok" : ""}`}>
              <Icon name={working ? "loader" : unsure ? "clock" : a.kind === "topup" ? "users" : setAside || fromSetAside ? "calendar" : incoming ? "down" : "up"} className={working ? "spin" : undefined} />
            </div>
            <div className="meta">
              <div className="t">{setAside ? t.movements.setAside : a.title}</div>
              <div className="s">
                {[setAside ? a.title : a.kind === "topup" ? t.movements.toPocket : fromSetAside ? t.movements.fromSetAside : a.kind === "unschedule" ? t.kinds.unschedule : pocketOf(a, t.you) ? [t.movements.fromPocketNote(pocketOf(a, t.you)!), a.note].filter(Boolean).join(" · ") : a.note ? a.note : t.kinds[a.kind], working ? t.movements.inProgress : unsure ? t.status.unsure : linkState ?? when(a.at, lang)].filter(Boolean).join(" · ")}
                {a.tx && a.status === "done" && <> · <a href={`${EXPLORER}/transaction/${a.tx}`} target="_blank" rel="noreferrer">{t.seeTx}</a></>}
              </div>
            </div>
            <div className={`amt big-amt${incoming ? " in" : ""}${fromSetAside ? " soft" : ""}`}>{fromSetAside ? money(-amount, lang) : money(amount, lang, { sign: true })}</div>
          </div>
        );
      })}
    </div>
  );
}

/** Everything the account did, money or not, with its state: under More. */
export function AccountActivity({ t, lang, list }: { t: T; lang: Lang; list: Activity[] }) {
  if (list.length === 0) return <div className="card"><p className="empty">{t.home.noMovements}</p></div>;
  return (
    <div className="card">
      {list.slice(0, 50).map((a) => {
        const working = a.status === "signing" || a.status === "waiting";
        return (
          <div key={a.id} className="row">
            <div className={`ic${a.status === "failed" || a.status === "unsure" ? " warn" : ""}`}><Icon name={working ? "loader" : a.status === "unsure" ? "clock" : a.status === "failed" ? "alert" : "check"} className={working ? "spin" : undefined} /></div>
            <div className="meta">
              <div className="t">{t.kinds[a.kind] ?? a.title}{t.kinds[a.kind] !== a.title ? ` · ${a.title}` : ""}</div>
              <div className="s">
                {when(a.at, lang)}
                {(working || a.status === "unsure") && ` · ${t.status[a.status]}`}
                {a.status === "failed" ? ` · ${a.error ?? t.status.failed}` : a.error ? ` · ${a.error}` : ""}
                {a.tx && a.status === "done" && <> · <a href={`${EXPLORER}/transaction/${a.tx}`} target="_blank" rel="noreferrer">{t.seeTx}</a></>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------ sheets

export function SheetFrame({ title, lede, onClose, children }: { title: string; lede?: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="grabber" />
        <h2>{title}<button className="close" onClick={onClose} aria-label={document.documentElement.lang === "en" ? "Close" : "Cerrar"}><Icon name="x" /></button></h2>
        {lede && <p className="lede">{lede}</p>}
        {children}
      </div>
    </>
  );
}

export function AmountInput({ lang, value, onChange, autoFocus }: { lang: Lang; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return <input className="amount" inputMode="decimal" placeholder="0" value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} aria-label={lang === "es" ? "Monto en USD" : "Amount in USD"} />;
}

function LoadSheet({ t, lang, busy, onClose, onLoad }: { t: T; lang: Lang; busy: boolean; onClose: () => void; onLoad: (amount: bigint) => void }) {
  const plain = (v: number) => v.toLocaleString(lang === "es" ? "es-AR" : "en-US");
  const [text, setText] = useState(() => plain(1000));
  const amount = parseMoney(text, lang);
  return (
    <SheetFrame title={t.load.title} lede={t.load.lede} onClose={onClose}>
      <AmountInput lang={lang} value={text} onChange={setText} />
      <div className="chips">
        {[100, 500, 1000, 3000].map((v) => (
          <button key={v} className={`chipbtn${amount === BigInt(v) * USD ? " on" : ""}`} onClick={() => setText(plain(v))}>{money(BigInt(v) * USD, lang)}</button>
        ))}
      </div>
      <button className="btn accent" disabled={busy || !amount} onClick={() => amount && onLoad(amount)}>{t.load.button(amount ? money(amount, lang) : "")}</button>
    </SheetFrame>
  );
}

type Recipient = { name: string; address: string; isNew: boolean };

/**
 * "To whom": a contact found by name first; then, as another way, an ADA
 * Handle ($name), a QR code from the camera, or a pasted address, kept with a
 * name for next time. Addresses are never the first thing shown.
 */
function RecipientPicker(p: { t: T; lang: Lang; kaja: KajaApp; contacts: Contact[]; value: Recipient | null; onChange: (r: Recipient | null) => void; onLink?: () => void; history?: Activity[] }) {
  const { t } = p;
  const [query, setQuery] = useState("");
  const [other, setOther] = useState<"none" | "handle" | "scan" | "paste">("none");
  const [handle, setHandle] = useState("");
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [bank, setBank] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  // The camera, while scanning: the first Cardano address in a QR code is taken.
  useEffect(() => {
    if (other !== "scan") return;
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setNote(t.contacts.scanUnsupported);
      setOther("paste");
      return;
    }
    let stream: MediaStream | null = null;
    let live = true;
    const detector = new Detector({ formats: ["qr_code"] });
    void navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }).then(async (s) => {
      stream = s;
      if (!video.current) return;
      video.current.srcObject = s;
      await video.current.play();
      while (live) {
        const found = await detector.detect(video.current).catch(() => []);
        const raw = found[0]?.rawValue.replace(/^web\+cardano:/, "").split("?")[0] ?? "";
        if (isTestAddress(raw)) {
          setAddress(raw);
          setOther("paste");
          break;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
    }).catch(() => {
      setNote(t.contacts.scanUnsupported);
      setOther("paste");
    });
    return () => {
      live = false;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [other, t]);

  if (p.value) {
    // The recipient's mini card: who, what for, their alias, and the last payment to them.
    const known = p.contacts.find((c) => c.address === p.value!.address);
    const last = p.history ? lastPaymentTo(p.history, p.value.address, p.value.name) : undefined;
    const facts = known ? [known.category && t.contact.categories[known.category], known.trade, known.alias && `$${known.alias}`].filter(Boolean).join(" · ") : "";
    return (
      <div className="card chosen">
        <div className="ic">{initials(p.value.name || "?")}</div>
        <div className="meta" style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{p.value.name || shortAddress(p.value.address)}{known?.test && <span className="tag">{t.team.testTag}</span>}</div>
          {facts && <div style={{ fontSize: 12.5, color: "var(--soft)" }}>{facts}</div>}
          {/* The address it goes to, before signing: to check against what the other person sees. */}
          <div style={{ fontSize: 12.5, color: "var(--faint)", fontFamily: "var(--mono, monospace)" }}>{shortAddress(p.value.address)}</div>
          {p.history && !p.value.isNew && <div style={{ fontSize: 12.5, color: "var(--faint)" }}>{last ? t.contact.last(money(-BigInt(last.amount!), p.lang), when(last.at, p.lang)) : t.contact.never}</div>}
          {p.value.isNew && <div style={{ fontSize: 12.5, color: "var(--faint)" }}>{t.pay.save}</div>}
        </div>
        <button className="linkbtn" onClick={() => p.onChange(null)}>{t.contacts.change}</button>
      </div>
    );
  }

  const unique = p.contacts.filter((c, i, all) => all.findIndex((x) => x.address === c.address) === i);
  const matches = unique.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));
  const pick = (addr: string) => {
    const known = p.contacts.find((c) => c.address === addr);
    p.onChange({ name: known?.name ?? name.trim(), address: addr, isNew: !known });
  };
  return (
    <div style={{ marginBottom: 6 }}>
      {p.contacts.length > 0 && (
        <>
          <label className="field"><span className="k">{t.pay.to}</span><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.contacts.search} autoFocus /></label>
          <div className="card picker">
            {matches.map((c) => (
              <button key={c.address} className="row" onClick={() => pick(c.address)}>
                <div className="ic">{initials(c.name)}</div>
                <div className="meta"><div className="t">{c.name}</div>{c.test && <div className="s">{t.team.testTag}</div>}</div>
                <Icon name="chev" />
              </button>
            ))}
          </div>
        </>
      )}
      <div className="seg" style={{ marginTop: 10 }}>
        {p.contacts.length > 0 && <span className="label" style={{ alignSelf: "center", marginRight: 4 }}>{t.contacts.other}:</span>}
        <button className={`chipbtn${other === "handle" ? " on" : ""}`} onClick={() => setOther("handle")}>{t.contacts.handle.replace(/ \(.*\)/, "")}</button>
        <button className={`chipbtn${other === "scan" ? " on" : ""}`} onClick={() => setOther("scan")}>{t.contacts.scan}</button>
        <button className={`chipbtn${other === "paste" ? " on" : ""}`} onClick={() => setOther("paste")}>{t.contacts.paste}</button>
        {p.onLink && <button className="chipbtn" onClick={p.onLink}><Icon name="send" small />{t.link.option}</button>}
      </div>
      {note && <p className="err">{note}</p>}
      {other === "handle" && (
        <div style={{ display: "flex", gap: 8 }}>
          <label className="field" style={{ flex: 1 }}><span className="k">{t.contacts.handle}</span><input value={handle} onChange={(e) => { setHandle(e.target.value.trim()); setBank(false); setNote(null); }} placeholder="$nombre" autoCapitalize="off" /></label>
          <button
            className="btn sm"
            style={{ width: "auto", alignSelf: "center" }}
            disabled={handle.replace(/^\$/, "").length < 1}
            onClick={async () => {
              // A bank's alias, CBU or CVU is not on Cardano: offer a link instead.
              if (looksLikeBankAlias(handle)) {
                setNote(null);
                return setBank(true);
              }
              const mine = p.contacts.find((c) => c.alias && c.alias.toLowerCase() === handle.replace(/^\$/, "").toLowerCase());
              if (mine) return p.onChange({ name: mine.name, address: mine.address, isNew: false });
              const found = await p.kaja.resolveHandle(handle);
              if (!found) return setNote(t.contacts.handleNotFound);
              setNote(null);
              setName(name || handle.replace(/^\$/, ""));
              setAddress(found);
              setOther("paste");
            }}
          >
            <Icon name="chev" />
          </button>
        </div>
      )}
      {bank && other === "handle" && (
        <div className="card" style={{ padding: 16, marginTop: 10 }}>
          <p style={{ margin: "0 0 12px", fontSize: 14.5, lineHeight: 1.45 }}>{t.link.bank}</p>
          {p.onLink && <button className="btn accent sm" onClick={p.onLink}><Icon name="send" small />{t.link.option}</button>}
        </div>
      )}
      {other === "scan" && <video ref={video} playsInline muted style={{ width: "100%", borderRadius: 12, background: "#000", aspectRatio: "1" }} />}
      {other === "paste" && (
        <>
          <label className={`field${address && !isTestAddress(address) ? " bad" : ""}`}><span className="k">{t.pay.address}</span><input value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder={t.pay.addressPh} spellCheck={false} autoCapitalize="off" /></label>
          <label className="field"><span className="k">{t.contacts.newName}</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.pay.toPh} maxLength={40} /></label>
          {address && !isTestAddress(address) && <p className="err" role="alert" style={{ margin: "4px 2px 8px" }}>{address.startsWith("addr1") ? t.pay.mainnet : t.pay.payBad}</p>}
          <button className="btn sm" disabled={!isTestAddress(address)} onClick={() => pick(address)}>{t.done}</button>
        </>
      )}
    </div>
  );
}

function PaySheet(p: {
  t: T;
  lang: Lang;
  kaja: KajaApp;
  shop: AppShop;
  status: AppStatus | null;
  busy: boolean;
  preset?: string;
  activity: Activity[];
  onClose: () => void;
  onLink: () => void;
  onPay: (x: { from: number; to: string; name: string; amount: bigint; note: string; save: boolean }) => void;
}) {
  const { t, lang, shop, status } = p;
  const contacts = shop.contacts ?? [];
  const [from, setFrom] = useState(-1);
  const [to, setTo] = useState<Recipient | null>(() => presetRecipient(contacts, p.preset));
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const amount = parseMoney(text, lang);
  const available = from < 0 ? (status?.safe ?? 0n) : (status?.managers[from]?.balance ?? 0n);
  return (
    <SheetFrame title={t.pay.title} onClose={p.onClose}>
      <RecipientPicker t={t} lang={lang} kaja={p.kaja} contacts={contacts} value={to} onChange={setTo} onLink={p.onLink} history={p.activity} />
      {to && (
        <>
          <AmountInput lang={lang} value={text} onChange={setText} autoFocus />
          <p className="hint">{from < 0 ? t.pay.fromSafe : t.pay.fromPocket(shop.managers[from].name)} · {t.pay.left(money(available, lang))}</p>
          {amount && amount > available ? <p className="err" role="alert" style={{ margin: "0 2px 8px", textAlign: "center" }}>{from < 0 ? t.pay.overSafe(money(available, lang)) : t.pay.overPocket(money(available, lang))}</p> : null}
          {/* The same payment, sent and not settled yet: not offered again until the chain says. */}
          {amount && to && unsettledLike(p.activity, to.address, amount) ? <p className="err" role="alert" style={{ margin: "0 2px 8px", textAlign: "center" }}>{t.pay.unsettled}</p> : null}
          {shop.managers.length > 0 && (
            <div className="seg" style={{ justifyContent: "center" }}>
              <button className={`chipbtn${from < 0 ? " on" : ""}`} onClick={() => setFrom(-1)}>{t.pay.fromSafe}</button>
              {shop.managers.map((m, i) => status?.managers[i]?.open !== false && (
                <button key={i} className={`chipbtn${from === i ? " on" : ""}`} onClick={() => setFrom(i)}>{t.pay.fromPocket(m.name)}</button>
              ))}
            </div>
          )}
          <label className="field"><span className="k">{t.pay.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={notePlaceholder(t, contacts, to?.address)} maxLength={120} /></label>
          <button
            className="btn accent"
            disabled={p.busy || !amount || amount > available || (!!to && unsettledLike(p.activity, to.address, amount))}
            onClick={() => amount && p.onPay({ from, to: to.address, name: to.name, amount, note: note.trim(), save: to.isNew && to.name.length > 0 })}
          >
            {t.pay.button(amount ? money(amount, lang) : "")}
          </button>
        </>
      )}
    </SheetFrame>
  );
}

function TeamSheet({ t, lang, shop, status, onClose, onSheet, onRobot }: { t: T; lang: Lang; shop: AppShop; status: AppStatus | null; onClose: () => void; onSheet: (s: Sheet) => void; onRobot?: () => void }) {
  return (
    <SheetFrame title={t.team.title} onClose={onClose}>
      <div className="card">
        {shop.managers.map((m, i) => {
          const s = status?.managers[i];
          return (
            <button key={i} className="row" onClick={() => onSheet({ kind: "manager", i })}>
              <div className="ic">{initials(m.name)}</div>
              <div className="meta"><div className="t">{m.name}</div><div className="s">{s && !s.open ? t.home.closed : s ? `${money(s.balance, lang)} ${t.home.inPocket} · ${t.home.canSpend(money(s.left < s.balance ? s.left : s.balance, lang), money(m.pocket.pocket.cap, lang))}` : "—"}</div></div>
              <Icon name="chev" />
            </button>
          );
        })}
        {/* Invited and not yet given a pocket: here too, as on the panel. */}
        {(shop.invites ?? []).map((inv) => (
          <div key={inv.id} className="row">
            <div className="ic">{initials(inv.name)}</div>
            <div className="meta"><div className="t">{inv.name}</div><div className="s">{t.team.invitedState}</div></div>
          </div>
        ))}
        {shop.managers.length === 0 && (shop.invites ?? []).length === 0 && <p className="empty">{t.home.noManagers}</p>}
      </div>
      <button className="btn accent" style={{ marginTop: 12 }} onClick={() => onSheet({ kind: "addManager" })}><Icon name="plus" />{t.team.add}</button>
      {onRobot && <button className="btn ghost" style={{ marginTop: 10 }} onClick={onRobot}><Icon name="plus" />{t.team.robot}</button>}
    </SheetFrame>
  );
}

function AddManagerSheet(p: {
  t: T;
  lang: Lang;
  busy: boolean;
  onClose: () => void;
  onInvite: (m: { name: string; cap: bigint; supplier?: { name: string; address: string } }) => void;
  onAdd: (m: { name: string; managerAddress: string; cap: bigint; suppliers: string[]; supplierNames: { name: string; address: string }[] }) => void;
}) {
  const [inviting, setInviting] = useState(false);
  const { t, lang } = p;
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [cap, setCap] = useState("200");
  const [supName, setSupName] = useState("");
  const [supAddress, setSupAddress] = useState("");
  const [direct, setDirect] = useState(!hasBoard);
  const capUnits = parseMoney(cap, lang);
  const supOk = !supAddress || isTestAddress(supAddress);
  const ok = name.trim() && isTestAddress(address) && capUnits && supOk;
  const inviteOk = name.trim() && capUnits && supOk;
  const demo = async () => {
    const { browserKeyAddress } = await import("./chain");
    const id = `kaja.demo-manager.${Date.now()}`;
    setAddress(await browserKeyAddress(id));
    if (!supAddress) {
      setSupAddress(await browserKeyAddress(id, 1));
      if (!supName) setSupName(lang === "es" ? "Distribuidora de prueba" : "Test supplier");
    }
    if (!name) setName(t.team.namePh);
  };
  return (
    <SheetFrame title={t.team.add} onClose={p.onClose}>
      <label className="field"><span className="k">{t.team.name}</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.team.namePh} maxLength={30} /></label>
      {direct ? (
        <>
          <label className={`field${address && !isTestAddress(address) ? " bad" : ""}`}><span className="k">{t.team.address}</span><input value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder={t.team.addressPh} spellCheck={false} autoCapitalize="off" /></label>
          <button className="btn ghost sm" onClick={() => void demo()}>{t.team.demo}</button>
        </>
      ) : (
        <button className="btn ghost sm" onClick={() => setDirect(true)}>{t.invite.direct}</button>
      )}
      <label className="field" style={{ marginTop: 6 }}><span className="k">{t.team.cap}</span><input value={cap} onChange={(e) => setCap(e.target.value)} inputMode="decimal" /></label>
      <p className="label" style={{ margin: "8px 2px" }}>{t.team.supplier}</p>
      <label className="field"><span className="k">{t.team.supplierName}</span><input value={supName} onChange={(e) => setSupName(e.target.value)} maxLength={40} /></label>
      <label className={`field${supAddress && !isTestAddress(supAddress) ? " bad" : ""}`}><span className="k">{t.team.supplierAddress}</span><input value={supAddress} onChange={(e) => setSupAddress(e.target.value.trim())} placeholder={t.team.supplierAddressPh} spellCheck={false} autoCapitalize="off" /></label>
      {!direct ? (
        <button
          className="btn accent"
          disabled={p.busy || !inviteOk || inviting}
          onClick={() => {
            // One invitation per tap: a double tap must not make a second, unseen one.
            if (!capUnits || inviting) return;
            setInviting(true);
            void Promise.resolve(p.onInvite({ name: name.trim(), cap: capUnits, supplier: supAddress ? { name: supName.trim() || `${supAddress.slice(0, 12)}…`, address: supAddress } : undefined })).finally(() => setInviting(false));
          }}
        >
          {inviting ? <Icon name="loader" className="spin" /> : <Icon name="send" />}{t.invite.send}
        </button>
      ) : (
      <button
        className="btn accent"
        disabled={p.busy || !ok}
        onClick={() =>
          capUnits &&
          p.onAdd({
            name: name.trim(),
            managerAddress: address,
            cap: capUnits,
            suppliers: supAddress ? [supAddress] : [],
            supplierNames: supAddress ? [{ name: supName.trim() || `${supAddress.slice(0, 12)}…`, address: supAddress }] : [],
          })
        }
      >
        {t.team.create}
      </button>
      )}
    </SheetFrame>
  );
}

function ManagerSheet(p: {
  t: T;
  lang: Lang;
  shop: AppShop;
  i: number;
  status?: AppStatus["managers"][number];
  busy: boolean;
  onClose: () => void;
  onMove: (amount: bigint) => void;
  /** What the safe holds now: a top-up of the pocket comes out of it. */
  safe?: bigint;
  onSuppliers: (list: string[], names: { name: string; address: string }[]) => void;
  onClosePocket: () => void;
  /** Everything paid from the pocket, on the explorer (a manager added by address reports nothing to the board). */
  pocketUrl?: string;
}) {
  const { t, lang, shop, i, status } = p;
  const m = shop.managers[i];
  const [text, setText] = useState("100");
  const [supName, setSupName] = useState("");
  const [supAddress, setSupAddress] = useState("");
  const amount = parseMoney(text, lang);
  const nameOf = (a: string) => (shop.contacts ?? []).find((c) => c.address === a)?.name ?? `${a.slice(0, 14)}…${a.slice(-6)}`;
  const suppliers = m.pocket.pocket.suppliers;
  const open = status?.open !== false;
  return (
    <SheetFrame title={m.name} onClose={p.onClose}>
      <div className="kv"><span>{t.team.balance}</span><b>{status ? money(status.balance, lang) : "—"}</b></div>
      <div className="kv"><span>{t.home.canSpendLabel(money(m.pocket.pocket.cap, lang))}</span><b>{status ? money(status.left < status.balance ? status.left : status.balance, lang) : "—"}</b></div>
      {!open && <p className="hint">{t.team.closedText}</p>}
      {p.pocketUrl && <a className="linkbtn" href={p.pocketUrl} target="_blank" rel="noreferrer" style={{ display: "block", margin: "8px 2px" }}>{t.team.seePayments}</a>}
      {open && (
        <>
          <p className="label" style={{ margin: "16px 2px 0" }}>{t.team.move}</p>
          <p className="hint" style={{ margin: "4px 2px 0" }}>{t.team.moveText(m.name)}</p>
          <AmountInput lang={lang} value={text} onChange={setText} />
          {amount && p.safe !== undefined && amount > p.safe ? <p className="err" role="alert" style={{ margin: "0 2px 8px", textAlign: "center" }}>{t.pay.overSafe(money(p.safe, lang))}</p> : null}
          <button className="btn accent" disabled={p.busy || !amount || (p.safe !== undefined && amount > p.safe)} onClick={() => amount && p.onMove(amount)}>{t.team.moveButton(amount ? money(amount, lang) : "")}</button>

          <div className="section-h"><h3>{t.team.suppliers}</h3></div>
          <div className="card">
            {suppliers.map((a) => (
              <div key={a} className="row">
                <div className="ic"><Icon name="store" small /></div>
                <div className="meta"><div className="t">{nameOf(a)}</div></div>
                <button className="btn ghost sm" style={{ width: "auto" }} disabled={p.busy} onClick={() => p.onSuppliers(suppliers.filter((x) => x !== a), [])}>{t.team.remove}</button>
              </div>
            ))}
          </div>
          <label className="field" style={{ marginTop: 10 }}><span className="k">{t.team.supplierName}</span><input value={supName} onChange={(e) => setSupName(e.target.value)} maxLength={40} /></label>
          <label className={`field${supAddress && !isTestAddress(supAddress) ? " bad" : ""}`}><span className="k">{t.team.supplierAddress}</span><input value={supAddress} onChange={(e) => setSupAddress(e.target.value.trim())} placeholder={t.team.supplierAddressPh} spellCheck={false} autoCapitalize="off" /></label>
          <button className="btn" disabled={p.busy || !isTestAddress(supAddress) || suppliers.includes(supAddress)} onClick={() => p.onSuppliers([...suppliers, supAddress], [{ name: supName.trim() || `${supAddress.slice(0, 12)}…`, address: supAddress }])}>
            <Icon name="plus" />{t.team.addSupplier}
          </button>

          <button className="btn danger" style={{ marginTop: 22 }} disabled={p.busy} onClick={p.onClosePocket}>{t.team.close}</button>
          <p className="legal">{t.team.closeText}</p>
        </>
      )}
    </SheetFrame>
  );
}

/** "Lucía accepted": the code both phones show, to give the pocket only to the right person. */
function AcceptedCard({ t, inv, address, robotCode, busy, onGive, onReject }: { t: T; inv: PendingInvite; address: string; robotCode?: string; busy: boolean; onGive: () => void; onReject: () => void }) {
  const [code, setCode] = useState("····");
  useEffect(() => {
    void pairingCode(inv.id, address).then(setCode);
  }, [inv.id, address]);
  return (
    <div className="card" style={{ padding: 14, marginBottom: 10 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <div className="ic ok"><Icon name="check" /></div>
        <div className="meta"><div style={{ fontSize: 14.5, fontWeight: 600 }}>{t.invite.codeTitle(inv.name)}</div><div style={{ fontSize: 12.5, color: "var(--soft)" }}>{t.invite.codeText}</div></div>
      </div>
      <div className="code" aria-label={code.split("").join(" ")}>{code}</div>
      {inv.robot && robotCode && <p className="legal" style={{ margin: "-4px 0 12px" }}>{t.team.robotCode(robotCode)}</p>}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn ghost sm" disabled={busy} onClick={onReject}>{t.invite.noMatch}</button>
        <button className="btn accent sm" disabled={busy} onClick={onGive}>{busy ? <Icon name="loader" className="spin" /> : null}{t.invite.match}</button>
      </div>
    </div>
  );
}

function InviteLinkSheet({ t, invite, onClose, onCancel }: { t: T; invite: PendingInvite; onClose: () => void; onCancel: () => void }) {
  const link = inviteLink(invite.id, invite.managerToken);
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator.share === "function";
  return (
    <SheetFrame title={t.invite.linkTitle(invite.name)} lede={t.invite.linkText} onClose={onClose}>
      <label className="field"><span className="k">Link</span><input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></label>
      <p className="legal" style={{ textAlign: "left", margin: "0 2px 12px" }}>{t.invite.expires}</p>
      <div className="card row" style={{ marginBottom: 12, alignItems: "flex-start" }}>
        <div className="ic ok"><Icon name="shield" /></div>
        <div className="meta"><div style={{ fontSize: 13.5, color: "var(--soft)", whiteSpace: "normal" }}>{t.invite.safety}</div></div>
      </div>
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn accent" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>{copied ? <><Icon name="check" />{t.invite.copied}</> : t.invite.copy}</button>
        {canShare && <button className="btn" onClick={() => void navigator.share({ title: "Kaja", url: link }).catch(() => {})}><Icon name="send" />{t.invite.share}</button>}
      </div>
      <button className="btn ghost sm" style={{ marginTop: 14 }} onClick={onCancel}>{t.invite.cancel}</button>
    </SheetFrame>
  );
}

function ApproveSheet(p: {
  t: T;
  lang: Lang;
  shop: AppShop;
  request: PayRequest;
  i: number;
  /** What the manager's pocket holds now, if known. */
  pocket?: bigint;
  /** For a request left "paying": back to waiting, when the owner checked it was not paid. */
  onBackToPending?: () => void;
  /** This browser has an operation for this request not yet settled. */
  unsettled?: boolean;
  onTopUp: () => void;
  busy: boolean;
  onClose: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const { t, lang, request } = p;
  const name = p.shop.managers[p.i]?.name ?? "";
  // Before any return: the request can go from "paying" to waiting while the sheet is open.
  const [checked, setChecked] = useState(false);
  if (request.status === "paying")
    return (
      <SheetFrame title={t.approvals.title} onClose={p.onClose}>
        <div className="amount" style={{ cursor: "default" }}>{money(request.amount, lang)}</div>
        {/* While this browser has its payment unsettled, the chain decides: nothing to do here. */}
        <p className="lede">{p.unsettled ? t.approvals.settling : t.approvals.stuck}</p>
        {p.onBackToPending && !p.unsettled && <button className="btn" disabled={p.busy} onClick={p.onBackToPending}>{t.approvals.backToPending}</button>}
      </SheetFrame>
    );
  // Who gets the money is named from the owner's own contacts, by address;
  // the name the manager wrote is not shown. A new address must be checked.
  const known = contactName(p.shop.contacts, request.to);
  return (
    <SheetFrame title={t.approvals.title} onClose={p.onClose}>
      <p className="lede">{t.approvals.card(name)}</p>
      <div className="amount" style={{ cursor: "default" }}>{money(request.amount, lang)}</div>
      <p className="hint">{known ?? t.approvals.newAddress}{request.note ? ` · «${request.note}»` : ""}</p>
      <p className="hint" style={{ fontFamily: "var(--mono, monospace)" }}>{shortAddress(request.to)}</p>
      {!known && (
        <div className="card notice" role="alert">
          <div className="ic warn"><Icon name="alert" /></div>
          <div className="meta"><div className="t">{t.approvals.newAddress}</div><div className="s" style={{ whiteSpace: "normal" }}>{t.approvals.newAddressText}</div></div>
        </div>
      )}
      {!known && (
        <label className="check" style={{ display: "flex", gap: 10, alignItems: "center", margin: "10px 2px" }}>
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>{t.approvals.confirmNew}</span>
        </label>
      )}
      {/* Paid from the manager's pocket: the safe's balance does not move. */}
      <p className="legal" style={{ marginBottom: 14 }}>{t.movements.fromPocketNote(name)}</p>
      {/* It is paid from the manager's pocket: when it holds less, say so first. */}
      {p.pocket !== undefined && p.pocket < BigInt(request.amount) && (
        <div className="card notice" role="alert">
          <div className="ic warn"><Icon name="alert" /></div>
          <div className="meta"><div className="t">{t.approvals.short(money(p.pocket, lang))}</div></div>
          <button className="btn sm" style={{ width: "auto" }} onClick={p.onTopUp}>{t.team.move}</button>
        </div>
      )}
      {!isKeyAddress(request.to) && <p className="err" role="alert">{t.approvals.notPerson}</p>}
      {/* Its payment from this browser not settled yet (it may have gone): not offered again until the chain says. */}
      {p.unsettled && <p className="lede">{t.approvals.settling}</p>}
      <button className="btn accent" disabled={p.busy || !!p.unsettled || !isKeyAddress(request.to) || (!known && !checked) || (p.pocket !== undefined && p.pocket < BigInt(request.amount))} onClick={p.onApprove}>{t.approvals.approve(money(request.amount, lang))}</button>
      <button className="btn ghost" style={{ marginTop: 8 }} disabled={p.busy} onClick={p.onReject}>{t.approvals.reject}</button>
    </SheetFrame>
  );
}

// ------------------------------------------------------------ more

function More(p: {
  t: T;
  lang: Lang;
  kaja: KajaApp;
  shop: AppShop;
  status: AppStatus | null;
  busy: boolean;
  setLang: (l: Lang) => void;
  onPayAhead: () => void;
  onOpenFile: (s: AppShop) => void;
  onForget: () => void;
  onRename: (name: string) => void;
  onSignOut: () => void;
  activity: Activity[];
}) {
  const { t, lang, status, kaja } = p;
  const [name, setName] = useState(p.shop.name);
  const fileInput = useRef<HTMLInputElement>(null);
  const lapsed = status ? status.paidUntil > 0 && status.paidUntil < Date.now() : false;
  const nextLot = status ? ((status.loaded / status.lotSize) + 1n) * status.lotSize : 0n;
  const download = () => {
    const blob = new Blob([shopToJson(p.shop)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    // Accents and ñ kept as their letters ("Café Peña" → kaja-cafe-pena.json).
    a.download = `kaja-${p.shop.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "caja"}.json`;
    a.click();
  };
  return (
    <>
      <h1 className="page-title" style={{ fontSize: 24, margin: "22px 4px 14px" }}>{t.more.title}</h1>
      <div className="section-h"><h2>{t.more.subscription}</h2></div>
      <div className="card" style={{ padding: 14 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <div className={`ic${lapsed ? " warn" : " ok"}`}><Icon name={lapsed ? "alert" : "shield"} /></div>
          <div style={{ fontSize: 14.5, fontWeight: 500 }}>{status ? (lapsed ? t.more.lapsed : t.more.paidUntil(day(status.paidUntil, lang))) : "—"}</div>
        </div>
        {status && (
          <>
            <div className="kv" style={{ marginTop: 10 }}><span>{t.more.loaded(money(status.loaded, lang), day(status.periodEnd, lang))}</span></div>
            <div className="kv"><span>{t.more.nextLot(money(nextLot, lang))}</span></div>
          </>
        )}
        <p className="legal" style={{ textAlign: "left" }}>{t.more.price}</p>
        <button className="btn sm" style={{ marginTop: 10 }} disabled={p.busy} onClick={p.onPayAhead}>{t.more.payAhead}</button>
      </div>

      <div className="card" style={{ marginTop: 18, padding: 14, display: "flex", gap: 10, alignItems: "center" }}>
        <label className="field" style={{ margin: 0, flex: 1 }}><span className="k">{t.more.name}</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
        <button className="btn sm" style={{ width: "auto" }} disabled={!name.trim() || name.trim() === p.shop.name} onClick={() => p.onRename(name.trim())}>{t.onboarding.saveName}</button>
      </div>

      <div className="section-h"><h2>{t.more.wallet}</h2></div>
      <div className="card">
        <div className="row">
          <div className="ic"><Icon name="wallet" /></div>
          <div className="meta">
            <div className="t">{status ? money(status.walletUsd, lang) : "—"}</div>
            <div className="s">{t.more.walletNote}</div>
          </div>
        </div>
        <details className="row tech">
          <summary className="s">{t.more.tech}</summary>
          <a className="s" href={`${EXPLORER}/address/${kaja.address}`} target="_blank" rel="noreferrer">{kaja.address.slice(0, 16)}…{kaja.address.slice(-6)}</a>
          <div className="s">{status ? `${(Number(status.ada) / 1e6).toLocaleString(lang === "es" ? "es-AR" : "en-US", { maximumFractionDigits: 0 })} tADA` : ""}</div>
        </details>
        <button className="row" onClick={download}><div className="ic"><Icon name="download" /></div><div className="meta"><div className="t">{t.more.download}</div></div></button>
        <button className="row" onClick={() => fileInput.current?.click()}><div className="ic"><Icon name="file" /></div><div className="meta"><div className="t">{t.more.open}</div></div></button>
        <button className="row" onClick={() => p.setLang(lang === "es" ? "en" : "es")}><div className="ic"><Icon name="globe" /></div><div className="meta"><div className="t">{t.more.lang}</div></div></button>
        <a className="row" href={REPO} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}><div className="ic"><Icon name="code" /></div><div className="meta"><div className="t">{t.more.inside}</div></div></a>
        {/* Entered on its own with a test wallet: a wallet extension is one step away (the entry screen offers it). */}
        {kaja.kind === "browser" && <button className="row" onClick={p.onSignOut}><div className="ic"><Icon name="wallet" /></div><div className="meta"><div className="t">{t.entry.wallet}</div></div></button>}
        <button className="row" onClick={p.onSignOut}><div className="ic"><Icon name="logout" /></div><div className="meta"><div className="t">{t.more.signOut}</div></div></button>
        {kaja.kind === "browser" && (
          <button className="row" onClick={() => window.confirm(t.more.forgetConfirm) && p.onForget()}><div className="ic warn"><Icon name="x" /></div><div className="meta"><div className="t">{t.more.forget}</div><div className="s" style={{ whiteSpace: "normal" }}>{t.more.forgetText}</div></div></button>
        )}
      </div>
      <div className="section-h"><h2>{t.movements.activity}</h2></div>
      <AccountActivity t={t} lang={lang} list={p.activity} />
      <input
        ref={fileInput}
        type="file"
        accept="application/json"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          try {
            p.onOpenFile(shopFromJson(await file.text()));
          } catch {
            // Not a Kaja file: nothing changes.
          }
        }}
      />
    </>
  );
}

/** Send by link: amount, to whom (a free name) and a note. The money leaves the safe. */
function LinkSheet(p: { t: T; lang: Lang; available: bigint; busy: boolean; onClose: () => void; onSend: (x: { name: string; amount: bigint; note: string }) => void }) {
  const { t, lang } = p;
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const amount = parseMoney(text, lang);
  return (
    <SheetFrame title={t.link.title} lede={t.link.lede} onClose={p.onClose}>
      <label className="field"><span className="k">{t.link.to}</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.link.toPh} maxLength={40} autoFocus /></label>
      <AmountInput lang={lang} value={text} onChange={setText} />
      <p className="hint">{t.pay.fromSafe} · {t.pay.left(money(p.available, lang))}</p>
      <label className="field"><span className="k">{t.pay.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.pay.notePh} maxLength={120} /></label>
      <p className="legal">{t.link.hint}</p>
      <button className="btn accent" disabled={p.busy || !name.trim() || !amount || amount > p.available} onClick={() => amount && p.onSend({ name: name.trim(), amount, note: note.trim() })}>
        <Icon name="send" />{t.link.button(amount ? money(amount, lang) : "")}
      </button>
    </SheetFrame>
  );
}

/** A link sent: share it (the phone's own share sheet, WhatsApp, or copy), see its state, take it back. */
function LinkReadySheet(p: { t: T; lang: Lang; link: SentLink; url: string; shopName: string; busy: boolean; onClose: () => void; onToast: (text: string) => void; onTakeBack: () => void }) {
  const { t, lang, link } = p;
  const text = t.link.message(p.shopName, money(BigInt(link.amount), lang), link.note, p.url);
  const canShare = typeof navigator.share === "function";
  const state = { sending: t.movements.inProgress, waiting: t.link.waiting, received: t.link.received, back: t.link.back }[link.state];
  return (
    <SheetFrame title={link.state === "waiting" ? t.link.readyTitle : t.kinds.link} onClose={p.onClose}>
      <div className="card" style={{ padding: 18, textAlign: "center" }}>
        <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: "-0.02em" }}>{money(BigInt(link.amount), lang)}</div>
        <div style={{ fontSize: 15, marginTop: 4 }}>{link.name}{link.note ? ` · ${link.note}` : ""}</div>
        <div className="label" style={{ marginTop: 10 }}>{state}</div>
        <div className="legal" style={{ marginTop: 6 }}>{new Date(link.at).toLocaleString(lang === "es" ? "es-AR" : "en-US", { dateStyle: "long", timeStyle: "short", hourCycle: "h23" })}</div>
      </div>
      {link.state === "sending" && (
        <div className="row" role="status" aria-live="polite" style={{ marginTop: 12 }}>
          <div className="ic"><Icon name="loader" className="spin" /></div>
          <div className="meta"><div className="t">{t.link.preparing}</div><div className="s wrap">{t.link.preparingText}</div></div>
        </div>
      )}
      {link.state === "waiting" && (
        <>
          <p className="hint" style={{ textAlign: "center" }}>{t.link.ready(link.name)}</p>
          {canShare && <button className="btn accent" onClick={() => void navigator.share({ title: t.link.title, text }).catch(() => {})}><Icon name="send" />{t.link.share}</button>}
          {/* The link holds the money's key: it goes only through the phone's own sharing or a copy, never in another site's address. */}
          <button className={`btn${canShare ? "" : " accent"}`} style={{ marginTop: 10 }} onClick={() => void navigator.clipboard?.writeText(text).then(() => p.onToast(t.link.copied)).catch(() => {})}>{t.link.copyMessage}</button>
          <button className="btn" data-link={p.url} style={{ marginTop: 10 }} onClick={() => void navigator.clipboard?.writeText(p.url).then(() => p.onToast(t.link.copied)).catch(() => {})}>{t.link.copy}</button>
          <p className="legal" style={{ marginTop: 18 }}>{t.link.takeBackText}</p>
          <button className="btn ghost" disabled={p.busy} onClick={p.onTakeBack}>{t.link.takeBack}</button>
        </>
      )}
    </SheetFrame>
  );
}

/**
 * The recipient's screen, opened from a payment link: who sent how much, and
 * one button. Receiving makes a wallet in this browser by itself (as entering
 * without an account does); the claim's fee comes out of the link.
 */
function ClaimApp(p: { t: T; lang: Lang; link: PayLink | null; explain: (e: unknown) => string }) {
  const { t, lang, link } = p;
  const [amount, setAmount] = useState<bigint | null | undefined>(undefined);
  const [phase, setPhase] = useState<"ready" | "claiming" | "done">("ready");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!link) return;
    void import("./chain").then(({ KajaApp }) => KajaApp.linkOffer(link.key, link.owner)).then(setAmount).catch((e) => setError(p.explain(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);
  const receive = async () => {
    if (!link) return;
    setPhase("claiming");
    setError(null);
    try {
      const { KajaApp } = await import("./chain");
      const kaja = await KajaApp.connectBrowser();
      saveSession({ kind: "browser" });
      await kaja.claimLink(link.key, link.owner, () => {});
      setPhase("done");
    } catch (e) {
      setError(p.explain(e));
      setPhase("ready");
    }
  };
  const shown = amount ?? (link ? BigInt(link.amount) : 0n);
  const [whole, dec] = splitMoney(shown, lang);
  const openApp = () => {
    window.history.replaceState(null, "", window.location.pathname);
    window.location.reload();
  };
  return (
    <div className="app">
      <header className="top"><div className="brand"><div className="logo"><i /></div><span className="name">Kaja</span></div></header>
      <div className="testnet"><span className="dot" />{t.testnet}</div>
      <main className="content" style={{ paddingBottom: 32 }}>
        {!link ? (
          <div className="card" style={{ padding: 20, marginTop: 24 }}><p className="lede" style={{ margin: 0 }}>{t.link.bad}</p></div>
        ) : phase === "done" ? (
          <section className="balance" style={{ marginTop: 24, textAlign: "center" }}>
            <div className="ic ok" style={{ margin: "0 auto 12px" }}><Icon name="check" /></div>
            <div className="label">{t.link.claimed}</div>
            <div className="big">{whole}<small>{dec} USD</small></div>
            <div className="sub">{t.link.claimedText(money(shown, lang))}</div>
            <button className="btn accent" style={{ marginTop: 22 }} onClick={openApp}>{t.link.openApp}</button>
          </section>
        ) : (
          <>
            <section className="balance" style={{ marginTop: 24 }}>
              <div className="label">{t.link.claimFromLabel}</div>
              <div className="big">{amount === undefined && !error ? <span className="skeleton" /> : <>{whole}<small>{dec} USD</small></>}</div>
              {(link.from || link.note) && <div className="sub">{t.link.senderMessage}: «{[link.from, link.note].filter(Boolean).join(" · ")}»</div>}
            </section>
            {amount === null ? (
              <p className="err" style={{ margin: "18px 4px 0" }}>{t.link.gone}</p>
            ) : (
              <>
                <button className="btn accent" style={{ margin: "22px 0 8px" }} disabled={phase === "claiming" || amount === undefined} onClick={() => void receive()}>
                  {phase === "claiming" ? <><Icon name="loader" className="spin" />{t.link.claiming}</> : <><Icon name="down" />{t.link.claimButton}</>}
                </button>
                <p className="legal">{t.link.claimText}</p>
              </>
            )}
            {error && <p className="err">{error}</p>}
          </>
        )}
      </main>
    </div>
  );
}

function presetRecipient(contacts: Contact[], address?: string): Recipient | null {
  const c = address ? contacts.find((x) => x.address === address) : undefined;
  return c ? { name: c.name, address: c.address, isNew: false } : null;
}

/** Money that went to this address (or, for older rows, to this name). */
const paidTo = (list: Activity[], address: string, name: string) =>
  moneyOnly(list).filter((a) => BigInt(a.amount!) < 0n && a.status === "done" && (a.to ? a.to === address : a.title === name) && ["pay", "request", "installment", "link"].includes(a.kind));

const lastPaymentTo = (list: Activity[], address: string, name: string) => paidTo(list, address, name).sort((a, b) => b.at - a.at)[0];

/** A contact's own card: who they are, pay or schedule, and everything paid to them. */
function ContactSheet(p: {
  t: T;
  lang: Lang;
  contact: Contact;
  activity: Activity[];
  schedules: ScheduleItem[];
  onClose: () => void;
  onPay: () => void;
  onSchedule: () => void;
  onOpen: (a: Activity) => void;
  onToast: (text: string) => void;
}) {
  const { t, lang, contact: c } = p;
  const paid = paidTo(p.activity, c.address, c.name).sort((a, b) => b.at - a.at);
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  const month = paid.filter((a) => a.at >= monthStart).reduce((t0, a) => t0 - BigInt(a.amount!), 0n);
  const upcoming = p.schedules.filter((x) => x.schedule.beneficiary === c.address).sort((a, b) => a.schedule.due - b.schedule.due);
  return (
    <SheetFrame title={c.name} onClose={p.onClose}>
      <div style={{ display: "flex", gap: 14, alignItems: "center", marginBottom: 14 }}>
        <div className="ic" style={{ width: 52, height: 52, fontSize: 18 }}>{initials(c.name)}</div>
        <div className="meta">
          <div style={{ fontSize: 14, color: "var(--soft)" }}>{[c.category && t.contact.categories[c.category], c.trade].filter(Boolean).join(" · ")}{c.test && <span className="tag">{t.team.testTag}</span>}</div>
        </div>
      </div>
      <div className="card">
        {c.alias && <div className="row"><div className="meta"><div className="s">{t.contact.alias}</div><div className="t">${c.alias}</div></div></div>}
        <details className="row tech">
          <summary className="s">{t.more.tech}</summary>
          <div className="s">{t.contact.address}</div>
          <div className="t" style={{ fontFamily: "var(--mono, monospace)", fontSize: 13 }}>{c.address.slice(0, 16)}…{c.address.slice(-6)}</div>
          <button className="linkbtn" onClick={() => void navigator.clipboard?.writeText(c.address).then(() => p.onToast(t.contact.copied)).catch(() => {})}>{t.contact.copy}</button>
        </details>
        {c.note && <div className="row"><div className="meta"><div className="s">{t.contact.note}</div><div className="t" style={{ whiteSpace: "normal" }}>{c.note}</div></div></div>}
      </div>
      <div style={{ display: "flex", gap: 10, margin: "14px 0 4px" }}>
        <button className="btn accent" onClick={p.onPay}><Icon name="send" />{t.contact.pay}</button>
        <button className="btn" onClick={p.onSchedule}><Icon name="calendar" />{t.contact.schedule}</button>
      </div>
      <div className="section-h"><h2>{t.contact.history}</h2>{month > 0n && <span className="label">{t.contact.month(money(month, lang))}</span>}</div>
      <div className="card">
        {upcoming.map((x) => (
          <div key={`${x.utxo.input.txHash}#${x.utxo.input.outputIndex}`} className="row money">
            <div className="ic warn"><Icon name="calendar" /></div>
            <div className="meta"><div className="t">{t.contact.scheduled}</div><div className="s">{day(x.schedule.due, lang)} · {x.schedule.remaining}×</div></div>
            <div className="amt">{money(x.schedule.amount, lang)}</div>
          </div>
        ))}
        {paid.map((a) => (
          <button key={a.id} className="row money" onClick={() => p.onOpen(a)}>
            <div className="ic"><Icon name="up" /></div>
            <div className="meta"><div className="t">{a.note || t.kinds[a.kind]}</div><div className="s">{when(a.at, lang)}{a.who && a.who !== t.you ? ` · ${a.who}` : ""}</div></div>
            <div className="amt">{money(BigInt(a.amount!), lang, { sign: true })}</div>
          </button>
        ))}
        {upcoming.length === 0 && paid.length === 0 && <p className="empty">{t.contact.none}</p>}
      </div>
      <a className="linkbtn" style={{ display: "block", textAlign: "center", marginTop: 14 }} href={`${EXPLORER}/address/${c.address}`} target="_blank" rel="noreferrer">{t.seeTx}</a>
    </SheetFrame>
  );
}

/** One movement in full: what happened in a sentence, and its details. */
function MovementSheet(p: { t: T; lang: Lang; kaja: KajaApp; a: Activity; contact?: Contact; onClose: () => void; onContact: (address: string) => void }) {
  const { t, lang, a } = p;
  const [fee, setFee] = useState<bigint | null>(null);
  useEffect(() => {
    if (a.tx && a.status === "done") void p.kaja.txFee(a.tx).then(setFee);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.tx, a.status]);
  const amount = a.amount ? BigInt(a.amount) : 0n;
  const shown = money(amount < 0n ? -amount : amount, lang);
  // An approval: the owner paid, from the manager's pocket; a manager's own payment: the manager paid.
  const sentence =
    a.kind === "request" && a.who
      ? t.movement.fromPocketBy(shown, a.title, a.who)
      : a.who && a.who !== t.you && a.kind === "pay"
        ? t.movement.by(a.who, shown, a.title)
        : (t.movement.sentence[a.kind] ?? t.movement.sentence.pay!)(shown, a.title);
  const name = p.contact ? (
    <button className="linkbtn" style={{ fontSize: "inherit", padding: 0 }} onClick={() => p.onContact(p.contact!.address)}>{a.title}</button>
  ) : (
    a.title
  );
  const [before, after] = sentence.split(a.title);
  const pocket = pocketOf(a, t.you);
  const full = new Date(a.at).toLocaleString(lang === "es" ? "es-AR" : "en-US", { dateStyle: "long", timeStyle: "short", hourCycle: "h23" });
  return (
    <SheetFrame title={t.kinds[a.kind] ?? a.title} onClose={p.onClose}>
      <div className={`amount-big${amount > 0n ? " in" : ""}`} style={{ fontSize: 34, fontWeight: 700, letterSpacing: "-0.02em", textAlign: "center", margin: "6px 0 4px" }}>{money(amount, lang, { sign: true })}</div>
      <p style={{ textAlign: "center", fontSize: 15.5, margin: pocket ? "0 0 6px" : "0 0 16px" }}>{after !== undefined ? <>{before}{name}{after}</> : sentence}</p>
      {pocket && <p className="hint" style={{ textAlign: "center", margin: "0 0 16px" }}>{t.movements.fromPocketNote(pocket)}</p>}
      <div className="card">
        {a.note && <div className="row"><div className="meta"><div className="s">{t.movement.note}</div><div className="t" style={{ whiteSpace: "normal" }}>{a.note}</div></div></div>}
        <div className="row"><div className="meta"><div className="s">{t.movement.when}</div><div className="t">{full}</div></div></div>
        {a.who && <div className="row"><div className="meta"><div className="s">{t.movement.who}</div><div className="t">{a.kind === "request" ? t.you : a.who}</div></div></div>}
        <div className="row"><div className="meta"><div className="s">{t.movement.state}</div><div className="t">{t.movement.states[a.status]}</div></div></div>
        {fee !== null && <div className="row"><div className="meta"><div className="s">{t.movement.fee}</div><div className="t">{(Number(fee) / 1e6).toLocaleString(lang === "es" ? "es-AR" : "en-US", { maximumFractionDigits: 3 })} ADA</div></div></div>}
      </div>
      {a.tx ? (
        <a className="linkbtn" style={{ display: "block", textAlign: "center", marginTop: 14 }} href={`${EXPLORER}/transaction/${a.tx}`} target="_blank" rel="noreferrer">{t.seeTx}</a>
      ) : a.kind === "installment" && a.to ? (
        <a className="linkbtn" style={{ display: "block", textAlign: "center", marginTop: 14 }} href={`${EXPLORER}/address/${a.to}`} target="_blank" rel="noreferrer">{t.seeTx}</a>
      ) : null}
    </SheetFrame>
  );
}

function Toast({ text, onClose }: { text: string; onClose: () => void }) {
  useEffect(() => {
    const id = setTimeout(onClose, 8000);
    return () => clearTimeout(id);
  }, [text, onClose]);
  return (
    <div className="toast warn" role="status">
      <Icon name="alert" />
      <span>{text}</span>
      <button className="close linkbtn" onClick={onClose} aria-label="OK"><Icon name="x" small /></button>
    </div>
  );
}
