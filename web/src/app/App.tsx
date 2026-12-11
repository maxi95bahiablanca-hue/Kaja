// Kaja, the app: enter, open the business's safe, and run it from one panel.
// The chain code (./chain) loads only once the visitor enters.
import { useCallback, useEffect, useRef, useState } from "react";

import { answerRequest, cancelInvite, createInvite, getInvite, givePocket, hasBoard, inviteLink, joinFromHash, listRequests, pairingCode, type PayRequest } from "./board";
import type { AppStatus, KajaApp, Step } from "./chain";
import { ManagerApp } from "./ManagerApp";
import { GoogleMark, Icon } from "./icons";
import {
  type Activity,
  type ActivityKind,
  type AppShop,
  loadActivity,
  loadJoin,
  loadSession,
  loadShop,
  managerViewToJson,
  type PendingInvite,
  saveActivity,
  saveJoin,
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
const START_ADA = 450_000_000n;
const USD = 1_000_000n;
const LANG_KEY = "kaja.lang.v1";

type Cip30 = { name?: string; icon?: string; enable: () => Promise<never> };
type Sheet =
  | { kind: "load" }
  | { kind: "pay" }
  | { kind: "team" }
  | { kind: "addManager" }
  | { kind: "manager"; i: number }
  | { kind: "wallets" }
  | { kind: "inviteLink"; invite: PendingInvite }
  | { kind: "approve"; request: PayRequest; i: number }
  | { kind: "schedule" }
  | null;

export type TrackFn = <R>(
  row: { kind: ActivityKind; title: string; amount?: bigint; note?: string; who?: string },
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

export const isTestAddress = (a: string) => /^addr_test1[02-9ac-hj-np-z]{50,120}$/.test(a.trim());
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
    if (fromLink) saveJoin(fromLink);
    return fromLink ?? loadJoin();
  });
  const [pendingRequests, setPendingRequests] = useState<{ request: PayRequest; i: number }[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[] | null>(null);
  const [inviteState, setInviteState] = useState<Record<string, { status: string; address?: string }>>({});

  useEffect(() => {
    document.documentElement.lang = lang === "es" ? "es-AR" : "en";
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // Not kept: fine.
    }
  }, [lang]);

  const setShop = useCallback(
    (given: AppShop | null) => {
      // One contact per address, whatever path added it.
      const next = given?.contacts ? { ...given, contacts: given.contacts.filter((c, i, all) => all.findIndex((x) => x.address === c.address) === i) } : given;
      setShopState(next);
      if (kaja) saveShop(kaja.keyHash, next);
    },
    [kaja],
  );

  /** Turn an error into a sentence the visitor can act on. */
  const explain = useCallback(
    (error: unknown): string => {
      const e = error as { kajaCode?: string; status?: number; message?: string; info?: string };
      if (e?.kajaCode === "wrongNetwork") return t.errors.wrongNetwork;
      if (e?.kajaCode === "board" && e.status === 410) return t.errors.inviteGone;
      if (e?.kajaCode === "faucet") return e.status === 429 ? t.errors.faucetWait : e.status === 503 ? t.errors.faucetEmpty : t.errors.faucetDown;
      const text = typeof error === "string" ? error : String(e?.info ?? e?.message ?? error);
      if (/declin|reject|cancel/i.test(text) && /user|sign/i.test(text)) return t.errors.cancelled;
      for (const [hash, rule] of Object.entries(rules.current)) if (text.includes(hash)) return t.errors.refused(t.errors.rules[rule] ?? rule);
      if (/protocol's own address/.test(text)) return t.errors.protocolAddress;
      if (/ERR_NETWORK|Network Error|Failed to fetch/i.test(text)) return t.errors.network;
      if (/insufficient|not enough|are missing|no ADA-only UTxO/i.test(text)) return t.errors.funds;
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
        saveSession(how.kind === "browser" ? { kind: "browser" } : { kind: "wallet", wallet: how.wallet });
        // Rows left working by a closed page: done if a transaction went out, else dropped.
        const kept0 = loadActivity(k.keyHash)
          .filter((a) => a.status === "done" || a.status === "failed" || a.tx)
          .map((a) => (a.status === "signing" || a.status === "waiting" ? { ...a, status: "done" as const } : a));
        saveActivity(k.keyHash, kept0);
        setActivity(kept0);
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
  const pollBoard = useCallback(async () => {
    if (!hasBoard || !shop) return;
    const states: Record<string, { status: string; address?: string }> = {};
    for (const inv of shop.invites ?? []) {
      const got = await getInvite(inv.id, inv.ownerToken).catch(() => null);
      if (got) states[inv.id] = { status: got.status, address: got.address };
    }
    setInviteState(states);
    const pending: { request: PayRequest; i: number }[] = [];
    for (const [i, m] of shop.managers.entries()) {
      if (!m.invite) continue;
      const list = await listRequests(m.invite.id, m.invite.ownerToken).catch(() => []);
      for (const r of list) if (r.status === "pending") pending.push({ request: r, i });
    }
    setPendingRequests(pending);
  }, [shop]);

  /**
   * The owner's scheduled payments, and the installments the executor paid
   * since the last look: each becomes a row in the money list.
   */
  const pollSchedules = useCallback(async () => {
    if (!kaja || !shop) return;
    const now = await kaja.schedules().catch(() => null);
    if (!now) return;
    const before = loadSeen(kaja.keyHash);
    const cancelled = new Set(activity.filter((a) => a.kind === "unschedule").map((a) => a.note ?? ""));
    const paid: Activity[] = [];
    for (const old of before) {
      const same = (x: ScheduleItem) => x.schedule.beneficiary === old.beneficiary && String(x.schedule.amount) === old.amount && x.schedule.every === old.every;
      const next = now.find((x) => same(x) && x.schedule.due >= old.due + old.every);
      const still = now.find((x) => same(x) && x.schedule.due === old.due);
      if (still || cancelled.has(old.key)) continue;
      if (next || old.remaining === 1) {
        const name = (shop.contacts ?? []).find((c) => c.address === old.beneficiary)?.name ?? `${old.beneficiary.slice(0, 14)}…`;
        paid.push({ id: `inst-${old.key}`, at: old.due, kind: "installment", title: name, amount: `-${old.amount}`, status: "done" });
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

  const refresh = useCallback(async () => {
    if (!kaja || !shop) return;
    void pollBoard();
    void pollSchedules();
    try {
      rules.current = kaja.ruleHashes(shop);
      setStatus(await kaja.status(shop));
    } catch (error) {
      // Keep the last status; the next refresh tries again.
      console.warn("kaja: status", String((error as Error)?.message ?? error).slice(0, 300));
    }
  }, [kaja, shop]);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 20_000);
    return () => clearInterval(id);
  }, [refresh]);

  // ------------------------------------------------------------ operations

  /** Run an operation as one row of the activity list, which changes state in place. */
  const track = useCallback(
    async <T,>(row: { kind: ActivityKind; title: string; amount?: bigint; note?: string; who?: string }, task: (step: Step) => Promise<T>): Promise<T | undefined> => {
      if (!kaja) return undefined;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const owner = kaja.keyHash;
      const update = (patch: Partial<Activity>) =>
        setActivity((list) => {
          const next = list.map((a) => (a.id === id ? { ...a, ...patch } : a));
          saveActivity(owner, next);
          return next;
        });
      setActivity((list) => {
        const next: Activity[] = [{ id, at: Date.now(), kind: row.kind, title: row.title, amount: row.amount?.toString(), note: row.note, who: row.who, status: "signing" }, ...list];
        saveActivity(owner, next);
        return next;
      });
      setBusy(true);
      try {
        // A step's own "done" is one transaction of several: the row is done when the task is.
        const result = await task((phase, tx) => update({ status: phase === "done" ? "waiting" : phase, ...(tx ? { tx } : {}) }));
        update({ status: "done" });
        return result;
      } catch (error) {
        const why = explain(error);
        update({ status: "failed", error: why });
        setToast(why);
        return undefined;
      } finally {
        setBusy(false);
        void refresh();
      }
    },
    [kaja, explain, refresh],
  );

  // ------------------------------------------------------------ screens

  if (!kaja) return <Entry t={t} lang={lang} setLang={setLang} entering={entering} onEnter={enter} sheet={sheet} setSheet={setSheet} toast={toast} setToast={setToast} join={join} />;
  if (join)
    return (
      <>
        <ManagerApp t={t} lang={lang} kaja={kaja} join={join} activity={activity} busy={busy} track={track} onError={(e) => setToast(explain(e))} onSignOut={signOut} />
        {toast && <Toast text={toast} onClose={() => setToast(null)} />}
      </>
    );
  if (!shop)
    return (
      <Preparing
        t={t}
        lang={lang}
        kaja={kaja}
        track={track}
        activity={activity}
        onOpened={(s) => setShop(s)}
        toast={toast}
        setToast={setToast}
        onSignOut={signOut}
      />
    );

  const brakeBusy = activity.some((a) => a.kind === "brake" && (a.status === "signing" || a.status === "waiting"));
  const brakeState = brakeBusy ? (status?.brake === "on" ? "releasing" : "starting") : (status?.brake ?? "off");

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
            t={t}
            lang={lang}
            shop={shop}
            status={status}
            activity={activity}
            brakeState={brakeState}
            busy={busy}
            onSheet={setSheet}
            onTab={setTab}
            invites={(shop.invites ?? []).map((inv) => ({ inv, state: inviteState[inv.id] }))}
            soon={(schedules ?? []).filter((x) => x.schedule.due - Date.now() < 24 * 3_600_000)}
            onCancelScheduled={(item, title) =>
              void track({ kind: "unschedule", title, who: t.you, note: seenKey(item) }, (step) => kaja.cancelScheduled(item.utxo, step)).then(() => void pollSchedules())
            }
            requests={pendingRequests}
            onRejectInvite={(inv) => {
              void cancelInvite(inv.id, inv.ownerToken).catch(() => {});
              setShop({ ...shop, invites: (shop.invites ?? []).filter((x) => x.id !== inv.id) });
            }}
            onGive={(inv, address) => {
              void track({ kind: "manager", title: inv.name, who: t.you }, async (step) => {
                const entry = await kaja.addManager(shop, { name: inv.name, managerAddress: address, cap: inv.cap, suppliers: inv.supplier ? [inv.supplier.address] : [] }, step);
                const withInvite = { ...entry, invite: { id: inv.id, ownerToken: inv.ownerToken } };
                const contacts = [...(shop.contacts ?? []), ...(inv.supplier && !(shop.contacts ?? []).some((c) => c.address === inv.supplier!.address) ? [inv.supplier] : [])];
                const next = { ...shop, managers: [...shop.managers, withInvite], contacts, invites: (shop.invites ?? []).filter((x) => x.id !== inv.id) };
                setShop(next);
                await givePocket(inv.id, inv.ownerToken, managerViewToJson({ version: 1, shopName: shop.name, safe: shop.safe, pause: shop.pause, manager: withInvite, contacts }));
                return entry;
              });
            }}
            onBrake={() =>
              void track({ kind: "brake", title: t.home.brake }, (step) => kaja.setBrake(shop, !(status?.brake === "on"), step))
            }
          />
        )}
        {tab === "movements" && (
          <>
            <h1 className="page-title" style={{ fontSize: 24, margin: "22px 4px 14px" }}>{t.movements.title}</h1>
            <Movements t={t} lang={lang} list={activity} />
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
            onAdd={() => setSheet({ kind: "schedule" })}
            onCancel={(item, title) =>
              void track({ kind: "unschedule", title, who: t.you, note: seenKey(item) }, (step) => kaja.cancelScheduled(item.utxo, step)).then(() => void pollSchedules())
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
            onOpenFile={(s) => setShop(s)}
            onRename={(name) => setShop({ ...shop, name })}
            activity={activity}
            onSignOut={signOut}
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
        <PaySheet t={t} lang={lang} kaja={kaja} shop={shop} status={status} busy={busy} onClose={() => setSheet(null)} onPay={(p) => {
          setSheet(null);
          if (p.save && p.name && !(shop.contacts ?? []).some((c) => c.address === p.to)) setShop({ ...shop, contacts: [...(shop.contacts ?? []), { name: p.name, address: p.to }] });
          void track({ kind: "pay", title: p.name || `${p.to.slice(0, 14)}…`, amount: -p.amount, note: p.note, who: p.from < 0 ? t.you : shop.managers[p.from]?.name }, (step) =>
            p.from < 0 ? kaja.payFromSafe(shop, p.to, p.amount, p.note, step) : kaja.payFromPocket(shop, p.from, p.to, p.amount, p.note, step),
          );
        }} />
      )}
      {sheet?.kind === "team" && <TeamSheet t={t} lang={lang} shop={shop} status={status} onClose={() => setSheet(null)} onSheet={setSheet} />}
      {sheet?.kind === "inviteLink" && <InviteLinkSheet t={t} invite={sheet.invite} onClose={() => setSheet(null)} onCancel={() => { setShop({ ...shop, invites: (shop.invites ?? []).filter((x) => x.id !== sheet.invite.id) }); setSheet(null); }} />}
      {sheet?.kind === "approve" && (
        <ApproveSheet
          t={t}
          lang={lang}
          shop={shop}
          request={sheet.request}
          i={sheet.i}
          busy={busy}
          onClose={() => setSheet(null)}
          onApprove={() => {
            const { request, i } = sheet;
            setSheet(null);
            const m = shop.managers[i];
            void track({ kind: "request", title: request.toName || `${request.to.slice(0, 14)}…`, amount: -BigInt(request.amount), note: request.note, who: m.name }, async (step) => {
              const tx = await kaja.payFromPocket(shop, i, request.to, BigInt(request.amount), request.note, step);
              await answerRequest(request.id, m.invite!.ownerToken, "approved", tx);
              return tx;
            });
          }}
          onReject={() => {
            const { request, i } = sheet;
            setSheet(null);
            void answerRequest(request.id, shop.managers[i].invite!.ownerToken, "rejected").then(() => void refresh()).catch((e) => setToast(explain(e)));
          }}
        />
      )}
      {sheet?.kind === "addManager" && (
        <AddManagerSheet t={t} lang={lang} busy={busy} onClose={() => setSheet(null)} onInvite={async (m) => {
          try {
            const created = await createInvite(shop.name, m.name);
            const inv: PendingInvite = { ...created, name: m.name, cap: m.cap, supplier: m.supplier, createdAt: Date.now() };
            setShop({ ...shop, invites: [...(shop.invites ?? []), inv], contacts: [...(shop.contacts ?? []), ...(m.supplier && !(shop.contacts ?? []).some((c) => c.address === m.supplier!.address) ? [m.supplier] : [])] });
            setSheet({ kind: "inviteLink", invite: inv });
          } catch (e) {
            setToast(explain(e));
          }
        }} onAdd={(m) => {
          setSheet(null);
          void track({ kind: "manager", title: m.name, who: t.you }, async (step) => {
            const entry = await kaja.addManager(shop, m, step);
            const latest = { ...shop, managers: [...shop.managers, entry], contacts: [...(shop.contacts ?? []), ...m.supplierNames.filter((c) => !(shop.contacts ?? []).some((x) => x.address === c.address))] };
            setShop(latest);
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
          status={status?.managers[sheet.i]}
          busy={busy}
          onClose={() => setSheet(null)}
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
              setShop({
                ...shop,
                managers: shop.managers.map((m, j) => (j === i ? entry : m)),
                contacts: [...(shop.contacts ?? []), ...names.filter((c) => !(shop.contacts ?? []).some((x) => x.address === c.address))],
              });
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
        <ScheduleSheet t={t} lang={lang} kaja={kaja} shop={shop} status={status} busy={busy} onClose={() => setSheet(null)} onSchedule={(p) => {
          setSheet(null);
          if (p.save && p.name && !(shop.contacts ?? []).some((c) => c.address === p.beneficiary)) setShop({ ...shop, contacts: [...(shop.contacts ?? []), { name: p.name, address: p.beneficiary }] });
          void track({ kind: "schedule", title: p.name || `${p.beneficiary.slice(0, 14)}…`, amount: -(p.amount * BigInt(p.count)), note: p.note, who: t.you }, (step) =>
            kaja.schedulePayment(shop, { beneficiary: p.beneficiary, amount: p.amount, firstDue: p.firstDue, every: p.every, count: p.count, note: p.note }, step),
          );
        }} />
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
        {items === null && <p className="empty"><Icon name="loader" className="spin" /></p>}
        {items?.length === 0 && <p className="empty">{t.agenda.empty}</p>}
        {items?.map((item) => (
          <div key={`${item.utxo.input.txHash}#${item.utxo.input.outputIndex}`} className="row">
            <div className="ic"><Icon name="calendar" /></div>
            <div className="meta">
              <div className="t">{nameOf(item.schedule.beneficiary)}</div>
              <div className="s">{day(item.schedule.due, lang)} · {t.agenda.left(item.schedule.remaining)}</div>
            </div>
            <div style={{ display: "grid", justifyItems: "end", gap: 4 }}>
              <div className="amt">{money(item.schedule.amount, lang)}</div>
              <button className="linkbtn" disabled={p.busy} onClick={() => p.onCancel(item, nameOf(item.schedule.beneficiary))}>{t.agenda.cancel}</button>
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
  onClose: () => void;
  onSchedule: (x: { beneficiary: string; name: string; amount: bigint; firstDue: number; every: number; count: number; note: string; save: boolean }) => void;
}) {
  const { t, lang, shop, status } = p;
  const contacts = shop.contacts ?? [];
  // Dates as the phone shows them: local days, not UTC ones.
  const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const tomorrow = new Date(Date.now() + DAY);
  const [recipient, setRecipient] = useState<Recipient | null>(null);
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
  const firstDue = new Date(`${date}T09:00:00`).getTime();
  const every = repeat === "weekly" ? 7 * DAY : 30 * DAY;
  const ok = amount && isTestAddress(to) && Number.isFinite(firstDue) && total <= (status?.safe ?? 0n);
  return (
    <SheetFrame title={t.agenda.add} onClose={p.onClose}>
      <RecipientPicker t={t} kaja={p.kaja} contacts={contacts} value={recipient} onChange={setRecipient} />
      <AmountInput lang={lang} value={text} onChange={setText} />
      <div className="seg" style={{ justifyContent: "center" }}>
        {(["once", "weekly", "monthly"] as const).map((r) => (
          <button key={r} className={`chipbtn${repeat === r ? " on" : ""}`} onClick={() => setRepeat(r)}>{t.agenda.repeats[r]}</button>
        ))}
      </div>
      <label className="field"><span className="k">{t.agenda.first}</span><input type="date" value={date} min={localDay(new Date())} onChange={(e) => setDate(e.target.value)} /></label>
      {repeat !== "once" && <label className="field"><span className="k">{t.agenda.times}</span><input value={times} onChange={(e) => setTimes(e.target.value.replace(/\D/g, ""))} inputMode="numeric" /></label>}
      <label className="field"><span className="k">{t.pay.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.pay.notePh} maxLength={120} /></label>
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
  return (
    <div className="app">
      <div className="entry">
        <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 16 }}>
          <button className="btn ghost sm" style={{ width: "auto" }} onClick={() => p.setLang(p.lang === "es" ? "en" : "es")}><Icon name="globe" small />{p.lang === "es" ? "EN" : "ES"}</button>
        </div>
        <div className="mark"><i /></div>
        <h1>{p.join ? t.manager.invitedTitle(invitedBy ?? "Kaja") : t.entry.title}</h1>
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
  onSignOut: () => void;
}) {
  const { t, kaja } = p;
  const [stage, setStage] = useState(1);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState(() => readName(kaja.keyHash));
  const [editing, setEditing] = useState(() => !readName(kaja.keyHash));
  const started = useRef(false);
  const total = 3;

  const run = useCallback(async () => {
    setFailed(false);
    if (FAUCET_URL) {
      setStage(1);
      const ok = await p.track({ kind: "faucet", title: t.kinds.faucet }, (step) => kaja.fundFromFaucet(FAUCET_URL, START_ADA, step));
      if (ok === undefined && (await kaja.balances()).ada < 100_000_000n) {
        setFailed(true);
        return;
      }
    }
    const shop = await p.track({ kind: "open", title: t.onboarding.opened }, (step) =>
      kaja.openShop(readName(kaja.keyHash) || t.onboarding.defaultName, step, (n) => setStage(n)),
    );
    if (!shop) {
      setFailed(true);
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

  const soon = () => p.setToast(t.onboarding.soon);
  const shown = Math.min(stage, total);
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><div className="logo"><i /></div><span className="name">{name || t.onboarding.defaultName}</span></div>
        <button className="avatar" onClick={p.onSignOut} aria-label={t.more.signOut} title={t.more.signOut}><Icon name="logout" small /></button>
      </header>
      <div className="testnet"><span className="dot" />{t.testnet}</div>
      <main className="content">
        <div className={`card prep${failed ? " failed" : ""}`} role="status" aria-live="polite">
          <div className="prep-head">
            <div className={`ic${failed ? " warn" : " ok"}`}><Icon name={failed ? "alert" : "loader"} className={failed ? undefined : "spin"} /></div>
            <div className="meta">
              <div className="t">{failed ? t.onboarding.failed : t.onboarding.preparing}</div>
              <div className="s">{failed ? t.onboarding.failedText : `${t.onboarding.stage[shown - 1]} · ${shown} ${t.onboarding.of} ${total} · ${t.onboarding.eta}`}</div>
            </div>
            {failed && <button className="btn accent sm" style={{ width: "auto" }} onClick={() => void run()}>{t.onboarding.retry}</button>}
          </div>
          {!failed && <div className="meter"><span style={{ transform: `scaleX(${(shown - 0.5) / total})` }} /></div>}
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
  brakeState: "off" | "on" | "starting" | "releasing";
  busy: boolean;
  onSheet: (s: Sheet) => void;
  onTab: (t: Tab) => void;
  onBrake: () => void;
  invites: { inv: PendingInvite; state?: { status: string; address?: string } }[];
  requests: { request: PayRequest; i: number }[];
  onGive: (inv: PendingInvite, address: string) => void;
  onRejectInvite: (inv: PendingInvite) => void;
  soon: ScheduleItem[];
  onCancelScheduled: (item: ScheduleItem, title: string) => void;
}) {
  const { t, lang, status } = p;
  const nameOf = (a: string) => (p.shop.contacts ?? []).find((c) => c.address === a)?.name ?? `${a.slice(0, 14)}…`;
  const [whole, dec] = status ? splitMoney(status.safe, lang) : ["", ""];
  return (
    <>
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
            <div className="s">{t.approvals.detail(money(request.amount, lang), request.toName || `${request.to.slice(0, 12)}…`)}{request.note ? ` · «${request.note}»` : ""}</div>
          </div>
          <Icon name="chev" />
        </button>
      ))}
      {p.invites.map(({ inv, state }) =>
        state?.status === "accepted" && state.address ? (
          <AcceptedCard key={inv.id} t={t} inv={inv} address={state.address} busy={p.busy} onGive={() => p.onGive(inv, state.address!)} onReject={() => p.onRejectInvite(inv)} />
        ) : state?.status === "cancelled" ? null : (
          <button key={inv.id} className="card row" style={{ marginBottom: 10 }} onClick={() => p.onSheet({ kind: "inviteLink", invite: inv })}>
            <div className="ic"><Icon name="clock" /></div>
            <div className="meta"><div className="t">{t.invite.waiting(inv.name)}</div><div className="s">{t.invite.resend}</div></div>
            <Icon name="chev" />
          </button>
        ),
      )}

      <div className="section-h"><h2>{t.home.managers}</h2>{p.shop.managers.length > 2 && <button className="linkbtn" onClick={() => p.onSheet({ kind: "team" })}>{t.home.seeAll}</button>}</div>
      <div className="managers">
        {p.shop.managers.slice(0, 3).map((m, i) => {
          const s = status?.managers[i];
          return (
            <button key={m.pocket.seedUtxo.txHash + i} className="card mgr" onClick={() => p.onSheet({ kind: "manager", i })}>
              <div className="name"><span className={`dot${s && !s.open ? " off" : ""}`} />{m.name}</div>
              {s && !s.open ? (
                <div className="of" style={{ marginTop: 12 }}>{t.home.closed}</div>
              ) : (
                <>
                  <div className="left">{s ? money(s.left, lang) : "—"}</div>
                  <div className="of">{t.home.leftToday(money(m.pocket.pocket.cap, lang))}</div>
                  <div className="meter"><span style={{ transform: `scaleX(${s ? Number(s.left) / Number(s.cap || 1n) : 0})` }} /></div>
                </>
              )}
            </button>
          );
        })}
        {p.shop.managers.length < 4 && (
          <button className="card mgr add" onClick={() => p.onSheet({ kind: "addManager" })}><Icon name="plus" />{t.home.addManager}</button>
        )}
      </div>

      <div className="section-h"><h2>{t.home.movements}</h2>{p.activity.length > 4 && <button className="linkbtn" onClick={() => p.onTab("movements")}>{t.home.seeAll}</button>}</div>
      <Movements t={t} lang={lang} list={p.activity.slice(0, 4)} />

      <button className={`card brake${p.brakeState === "on" ? " on" : ""}`} onClick={p.onBrake} disabled={p.busy} aria-pressed={p.brakeState === "on"}>
        <div className={`ic${p.brakeState === "on" ? " warn" : ""}`}><Icon name="power" className={p.brakeState === "starting" || p.brakeState === "releasing" ? "spin" : undefined} /></div>
        <div className="meta" style={{ flex: 1 }}>
          <div style={{ fontSize: 14.5, fontWeight: 500 }}>{t.home.brake}</div>
          <div style={{ fontSize: 12.5, color: "var(--faint)" }}>{t.home.brakeText[p.brakeState]}</div>
        </div>
        <span className={`switch${p.brakeState === "on" || p.brakeState === "starting" ? " on" : ""}`} />
      </button>
    </>
  );
}

/** What moves money: everything else is account activity. */
const MONEY: ActivityKind[] = ["load", "pay", "topup", "request", "schedule", "unschedule", "installment"];
export const moneyOnly = (list: Activity[]) => list.filter((a) => MONEY.includes(a.kind) && a.amount && a.status !== "failed");

/** Money in and out: one row per operation, the amount large, signed and colored. */
export function Movements({ t, lang, list }: { t: T; lang: Lang; list: Activity[] }) {
  const rows = moneyOnly(list);
  if (rows.length === 0) return <div className="card"><p className="empty">{t.movements.empty}</p></div>;
  return (
    <div className="card">
      {rows.map((a) => {
        const working = a.status === "signing" || a.status === "waiting";
        const amount = BigInt(a.amount!);
        const incoming = amount > 0n;
        return (
          <div key={a.id} className="row money">
            <div className={`ic${incoming ? " ok" : ""}`}>
              <Icon name={working ? "loader" : incoming ? "down" : "up"} className={working ? "spin" : undefined} />
            </div>
            <div className="meta">
              <div className="t">{a.title}</div>
              <div className="s">
                {[a.note ? a.note : t.kinds[a.kind], working ? t.movements.inProgress : when(a.at, lang)].filter(Boolean).join(" · ")}
                {a.tx && a.status === "done" && <> · <a href={`${EXPLORER}/transaction/${a.tx}`} target="_blank" rel="noreferrer">{t.seeTx}</a></>}
              </div>
            </div>
            <div className={`amt big-amt${incoming ? " in" : ""}`}>{money(amount, lang, { sign: true })}</div>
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
            <div className={`ic${a.status === "failed" ? " warn" : ""}`}><Icon name={working ? "loader" : a.status === "failed" ? "alert" : "check"} className={working ? "spin" : undefined} /></div>
            <div className="meta">
              <div className="t">{t.kinds[a.kind] ?? a.title}{t.kinds[a.kind] !== a.title ? ` · ${a.title}` : ""}</div>
              <div className="s">
                {when(a.at, lang)}
                {working && ` · ${t.status[a.status]}`}
                {a.status === "failed" && ` · ${a.error ?? t.status.failed}`}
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
        <h2>{title}<button className="close" onClick={onClose} aria-label="Cerrar"><Icon name="x" /></button></h2>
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
  const [text, setText] = useState("1000");
  const amount = parseMoney(text, lang);
  return (
    <SheetFrame title={t.load.title} lede={t.load.lede} onClose={onClose}>
      <AmountInput lang={lang} value={text} onChange={setText} />
      <div className="chips">
        {[100, 500, 1000, 3000].map((v) => (
          <button key={v} className={`chipbtn${text === String(v) ? " on" : ""}`} onClick={() => setText(String(v))}>{money(BigInt(v) * USD, lang)}</button>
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
function RecipientPicker(p: { t: T; kaja: KajaApp; contacts: { name: string; address: string }[]; value: Recipient | null; onChange: (r: Recipient | null) => void }) {
  const { t } = p;
  const [query, setQuery] = useState("");
  const [other, setOther] = useState<"none" | "handle" | "scan" | "paste">("none");
  const [handle, setHandle] = useState("");
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);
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

  if (p.value)
    return (
      <div className="card chosen">
        <div className="ic">{initials(p.value.name || "?")}</div>
        <div className="meta" style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{p.value.name || `${p.value.address.slice(0, 14)}…`}</div>
          {p.value.isNew && <div style={{ fontSize: 12.5, color: "var(--faint)" }}>{t.pay.save}</div>}
        </div>
        <button className="linkbtn" onClick={() => p.onChange(null)}>{t.contacts.change}</button>
      </div>
    );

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
                <div className="meta"><div className="t">{c.name}</div></div>
                <Icon name="chev" />
              </button>
            ))}
          </div>
        </>
      )}
      <div className="seg" style={{ marginTop: 10 }}>
        {p.contacts.length > 0 && <span className="label" style={{ alignSelf: "center", marginRight: 4 }}>{t.contacts.other}:</span>}
        <button className={`chipbtn${other === "handle" ? " on" : ""}`} onClick={() => setOther("handle")}>$ {t.contacts.handle.replace(/ \(.*\)/, "")}</button>
        <button className={`chipbtn${other === "scan" ? " on" : ""}`} onClick={() => setOther("scan")}>{t.contacts.scan}</button>
        <button className={`chipbtn${other === "paste" ? " on" : ""}`} onClick={() => setOther("paste")}>{t.contacts.paste}</button>
      </div>
      {note && <p className="err">{note}</p>}
      {other === "handle" && (
        <div style={{ display: "flex", gap: 8 }}>
          <label className="field" style={{ flex: 1 }}><span className="k">{t.contacts.handle}</span><input value={handle} onChange={(e) => setHandle(e.target.value.trim())} placeholder="$nombre" autoCapitalize="off" /></label>
          <button
            className="btn sm"
            style={{ width: "auto", alignSelf: "center" }}
            disabled={handle.replace(/^\$/, "").length < 1}
            onClick={async () => {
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
      {other === "scan" && <video ref={video} playsInline muted style={{ width: "100%", borderRadius: 12, background: "#000", aspectRatio: "1" }} />}
      {other === "paste" && (
        <>
          <label className={`field${address && !isTestAddress(address) ? " bad" : ""}`}><span className="k">{t.pay.address}</span><input value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder={t.pay.addressPh} spellCheck={false} autoCapitalize="off" /></label>
          <label className="field"><span className="k">{t.contacts.newName}</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.pay.toPh} maxLength={40} /></label>
          <button className="btn sm" disabled={!isTestAddress(address) || !name.trim()} onClick={() => pick(address)}>{t.done}</button>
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
  onClose: () => void;
  onPay: (x: { from: number; to: string; name: string; amount: bigint; note: string; save: boolean }) => void;
}) {
  const { t, lang, shop, status } = p;
  const contacts = shop.contacts ?? [];
  const [from, setFrom] = useState(-1);
  const [to, setTo] = useState<Recipient | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const amount = parseMoney(text, lang);
  const available = from < 0 ? (status?.safe ?? 0n) : (status?.managers[from]?.balance ?? 0n);
  return (
    <SheetFrame title={t.pay.title} onClose={p.onClose}>
      <RecipientPicker t={t} kaja={p.kaja} contacts={contacts} value={to} onChange={setTo} />
      {to && (
        <>
          <AmountInput lang={lang} value={text} onChange={setText} autoFocus />
          <p className="hint">{from < 0 ? t.pay.fromSafe : t.pay.fromPocket(shop.managers[from].name)} · {t.pay.left(money(available, lang))}</p>
          {shop.managers.length > 0 && (
            <div className="seg" style={{ justifyContent: "center" }}>
              <button className={`chipbtn${from < 0 ? " on" : ""}`} onClick={() => setFrom(-1)}>{t.pay.fromSafe}</button>
              {shop.managers.map((m, i) => status?.managers[i]?.open !== false && (
                <button key={i} className={`chipbtn${from === i ? " on" : ""}`} onClick={() => setFrom(i)}>{t.pay.fromPocket(m.name)}</button>
              ))}
            </div>
          )}
          <label className="field"><span className="k">{t.pay.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.pay.notePh} maxLength={120} /></label>
          <button
            className="btn accent"
            disabled={p.busy || !amount || amount > available}
            onClick={() => amount && p.onPay({ from, to: to.address, name: to.name, amount, note: note.trim(), save: to.isNew && to.name.length > 0 })}
          >
            {t.pay.button(amount ? money(amount, lang) : "")}
          </button>
        </>
      )}
    </SheetFrame>
  );
}

function TeamSheet({ t, lang, shop, status, onClose, onSheet }: { t: T; lang: Lang; shop: AppShop; status: AppStatus | null; onClose: () => void; onSheet: (s: Sheet) => void }) {
  return (
    <SheetFrame title={t.team.title} onClose={onClose}>
      <div className="card">
        {shop.managers.map((m, i) => {
          const s = status?.managers[i];
          return (
            <button key={i} className="row" onClick={() => onSheet({ kind: "manager", i })}>
              <div className="ic">{initials(m.name)}</div>
              <div className="meta"><div className="t">{m.name}</div><div className="s">{s && !s.open ? t.home.closed : `${s ? money(s.left, lang) : "—"} · ${t.team.perDay(money(m.pocket.pocket.cap, lang))}`}</div></div>
              <Icon name="chev" />
            </button>
          );
        })}
        {shop.managers.length === 0 && <p className="empty">{t.home.noManagers}</p>}
      </div>
      <button className="btn accent" style={{ marginTop: 12 }} onClick={() => onSheet({ kind: "addManager" })}><Icon name="plus" />{t.team.add}</button>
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
      <label className={`field${supAddress && !isTestAddress(supAddress) ? " bad" : ""}`}><span className="k">{t.team.supplierAddress}</span><input value={supAddress} onChange={(e) => setSupAddress(e.target.value.trim())} placeholder="addr_test1…" spellCheck={false} autoCapitalize="off" /></label>
      {!direct ? (
        <button
          className="btn accent"
          disabled={p.busy || !inviteOk}
          onClick={() =>
            capUnits &&
            p.onInvite({ name: name.trim(), cap: capUnits, supplier: supAddress ? { name: supName.trim() || `${supAddress.slice(0, 12)}…`, address: supAddress } : undefined })
          }
        >
          <Icon name="send" />{t.invite.send}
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
  onSuppliers: (list: string[], names: { name: string; address: string }[]) => void;
  onClosePocket: () => void;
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
      <div className="kv"><span>{t.home.leftToday(money(m.pocket.pocket.cap, lang))}</span><b>{status ? money(status.left, lang) : "—"}</b></div>
      {open && (
        <>
          <p className="label" style={{ margin: "16px 2px 0" }}>{t.team.move}</p>
          <AmountInput lang={lang} value={text} onChange={setText} />
          <button className="btn accent" disabled={p.busy || !amount} onClick={() => amount && p.onMove(amount)}>{t.team.moveButton(amount ? money(amount, lang) : "")}</button>

          <div className="section-h"><h3>{t.team.suppliers}</h3></div>
          <div className="card">
            {suppliers.map((a) => (
              <div key={a} className="row">
                <div className="ic"><Icon name="store" small /></div>
                <div className="meta"><div className="t">{nameOf(a)}</div><div className="s">{a.slice(0, 18)}…{a.slice(-6)}</div></div>
                <button className="btn ghost sm" style={{ width: "auto" }} disabled={p.busy} onClick={() => p.onSuppliers(suppliers.filter((x) => x !== a), [])}>{t.team.remove}</button>
              </div>
            ))}
          </div>
          <label className="field" style={{ marginTop: 10 }}><span className="k">{t.team.supplierName}</span><input value={supName} onChange={(e) => setSupName(e.target.value)} maxLength={40} /></label>
          <label className={`field${supAddress && !isTestAddress(supAddress) ? " bad" : ""}`}><span className="k">{t.team.supplierAddress}</span><input value={supAddress} onChange={(e) => setSupAddress(e.target.value.trim())} placeholder="addr_test1…" spellCheck={false} autoCapitalize="off" /></label>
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
function AcceptedCard({ t, inv, address, busy, onGive, onReject }: { t: T; inv: PendingInvite; address: string; busy: boolean; onGive: () => void; onReject: () => void }) {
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
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn ghost sm" disabled={busy} onClick={onReject}>{t.invite.noMatch}</button>
        <button className="btn accent sm" disabled={busy} onClick={onGive}>{t.invite.match}</button>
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
  busy: boolean;
  onClose: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const { t, lang, request } = p;
  const name = p.shop.managers[p.i]?.name ?? "";
  return (
    <SheetFrame title={t.approvals.title} onClose={p.onClose}>
      <p className="lede">{t.approvals.card(name)}</p>
      <div className="amount" style={{ cursor: "default" }}>{money(request.amount, lang)}</div>
      <p className="hint">{request.toName || `${request.to.slice(0, 16)}…${request.to.slice(-6)}`}{request.note ? ` · «${request.note}»` : ""}</p>
      <p className="legal" style={{ marginBottom: 14 }}>{t.approvals.from(name)}</p>
      <button className="btn accent" disabled={p.busy} onClick={p.onApprove}>{t.approvals.approve(money(request.amount, lang))}</button>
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
    a.download = `kaja-${p.shop.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "caja"}.json`;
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
            <div className="kv" style={{ marginTop: 10 }}><span>{t.more.loaded(money(status.loaded, lang))}</span></div>
            <div className="kv"><span>{t.more.nextLot(money(nextLot, lang))}</span></div>
          </>
        )}
        <p className="legal" style={{ textAlign: "left" }}>{t.more.price}</p>
        <button className="btn sm" style={{ marginTop: 10 }} disabled={p.busy} onClick={p.onPayAhead}>{t.more.payAhead}</button>
      </div>

      <div className="section-h"><h2>{t.more.name}</h2></div>
      <div className="card" style={{ padding: 14, display: "flex", gap: 10, alignItems: "center" }}>
        <label className="field" style={{ margin: 0, flex: 1 }}><span className="k">{t.more.name}</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
        <button className="btn sm" style={{ width: "auto" }} disabled={!name.trim() || name.trim() === p.shop.name} onClick={() => p.onRename(name.trim())}>{t.onboarding.saveName}</button>
      </div>

      <div className="section-h"><h2>{t.more.wallet}</h2></div>
      <div className="card">
        <a className="row" href={`${EXPLORER}/address/${kaja.address}`} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
          <div className="ic"><Icon name="wallet" /></div>
          <div className="meta">
            <div className="t">{kaja.address.slice(0, 16)}…{kaja.address.slice(-6)}</div>
            <div className="s">{status ? `${(Number(status.ada) / 1e6).toLocaleString(lang === "es" ? "es-AR" : "en-US", { maximumFractionDigits: 0 })} tADA · ${money(status.walletUsd, lang)}` : ""}</div>
          </div>
        </a>
        <button className="row" onClick={download}><div className="ic"><Icon name="download" /></div><div className="meta"><div className="t">{t.more.download}</div></div></button>
        <button className="row" onClick={() => fileInput.current?.click()}><div className="ic"><Icon name="file" /></div><div className="meta"><div className="t">{t.more.open}</div></div></button>
        <button className="row" onClick={() => p.setLang(lang === "es" ? "en" : "es")}><div className="ic"><Icon name="globe" /></div><div className="meta"><div className="t">{t.more.lang}</div></div></button>
        <a className="row" href={REPO} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}><div className="ic"><Icon name="code" /></div><div className="meta"><div className="t">{t.more.inside}</div></div></a>
        <button className="row" onClick={p.onSignOut}><div className="ic"><Icon name="logout" /></div><div className="meta"><div className="t">{t.more.signOut}</div></div></button>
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
