// The manager's app: opened from the owner's invitation link. "Available
// today", Pay (to an approved supplier, within the day's budget), and a
// request to the owner for anything else.
import { useCallback, useEffect, useState } from "react";

import { AmountInput, isTestAddress, Movements, SheetFrame, type TrackFn } from "./App";
import { acceptInvite, askApproval, getInvite, listRequests, pairingCode, type PayRequest, reportPayment } from "./board";
import type { AppStatus, KajaApp } from "./chain";
import { Icon } from "./icons";
import { type Activity, type AppShop, loadManagerView, managerViewFromJson, type ManagerView, saveJoin, saveManagerView } from "./store";
import { type Lang, money, parseMoney, splitMoney, TEXT, when } from "./text";

type T = (typeof TEXT)["es"];

export function ManagerApp(p: {
  t: T;
  lang: Lang;
  kaja: KajaApp;
  join: { id: string; token: string };
  activity: Activity[];
  busy: boolean;
  track: TrackFn;
  onError: (error: unknown) => void;
  onSignOut: () => void;
}) {
  const { t, lang, kaja, join } = p;
  const [view, setView] = useState<ManagerView | null>(() => loadManagerView(join.id));
  const [shopName, setShopName] = useState(view?.shopName ?? "");
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [requests, setRequests] = useState<PayRequest[]>([]);
  const [paying, setPaying] = useState(false);
  const [code, setCode] = useState("");
  // The link's token works once, to accept; accepting gives this phone its own.
  const [tok, setTok] = useState(join.token);
  const [needAccept, setNeedAccept] = useState(false);
  const [accepting, setAccepting] = useState(false);
  useEffect(() => {
    void pairingCode(join.id, kaja.address).then(setCode);
  }, [join.id, kaja.address]);

  const shop: AppShop | null = view
    ? { version: 3, network: "preprod", name: view.shopName, safe: view.safe, pause: view.pause, managers: [view.manager], contacts: view.contacts }
    : null;

  // Accept the invitation with this wallet's address, then wait for the pocket.
  const sync = useCallback(async () => {
    try {
      const invite = await getInvite(join.id, tok);
      setShopName(invite.shop);
      // Accepting is the manager's choice, with a tap (accept()).
      if (invite.status === "open") {
        setNeedAccept(true);
        return;
      }
      if (invite.plan && invite.address === kaja.address) {
        const next = managerViewFromJson(invite.plan);
        saveManagerView(join.id, next);
        setView(next);
      }
      setRequests(await listRequests(join.id, tok));
    } catch (error) {
      p.onError(error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [join.id, tok, kaja.address]);

  const accept = async () => {
    setAccepting(true);
    try {
      const invite = await acceptInvite(join.id, tok, kaja.address, shopName);
      if (invite.managerToken) {
        saveJoin({ id: join.id, token: invite.managerToken });
        setTok(invite.managerToken);
      }
      setNeedAccept(false);
    } catch (error) {
      p.onError(error);
    } finally {
      setAccepting(false);
    }
  };

  const refresh = useCallback(async () => {
    if (!shop) return;
    try {
      setStatus(await kaja.status(shop));
    } catch {
      // Next time.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kaja, view]);

  useEffect(() => {
    void sync();
    void refresh();
    const id = setInterval(() => {
      void sync();
      void refresh();
    }, 15_000);
    return () => clearInterval(id);
  }, [sync, refresh]);

  const mine = status?.managers[0];
  // What can be paid today: the day's limit left, but never more than the pocket holds.
  const canPay = mine ? (mine.left < mine.balance ? mine.left : mine.balance) : 0n;
  const [whole, dec] = mine ? splitMoney(canPay, lang) : ["", ""];
  const nameOf = (a: string) => view?.contacts.find((c) => c.address === a)?.name ?? `${a.slice(0, 14)}…${a.slice(-6)}`;

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><div className="logo"><i /></div><span className="name">{shopName || "Kaja"}</span></div>
        <button className="avatar" onClick={p.onSignOut} aria-label={t.more.signOut} title={t.more.signOut}><Icon name="logout" small /></button>
      </header>
      <div className="testnet"><span className="dot" />{t.testnet}</div>
      <main className="content" style={{ paddingBottom: 32 }}>
        {!view && needAccept ? (
          <div className="card" style={{ padding: 20, marginTop: 24 }}>
            <h1 className="page-title" style={{ fontSize: 22, margin: "4px 0 8px" }}>{t.manager.acceptTitle(shopName)}</h1>
            <p className="lede" style={{ fontSize: 14.5 }}>{t.manager.acceptText}</p>
            <button className="btn accent" disabled={accepting} onClick={() => void accept()}>{accepting ? <Icon name="loader" className="spin" /> : null}{t.manager.accept}</button>
          </div>
        ) : !view ? (
          <div className="card" style={{ padding: 20, marginTop: 24 }}>
            <div className="ic"><Icon name="clock" /></div>
            <h1 className="page-title" style={{ fontSize: 22, margin: "14px 0 8px" }}>{t.manager.waitTitle(shopName)}</h1>
            <p className="lede" style={{ fontSize: 14.5 }}>{t.manager.waitText}</p>
            <p className="label" style={{ marginTop: 18 }}>{t.invite.yourCode}</p>
            <div className="code">{code || "····"}</div>
            <p className="legal">{t.invite.yourCodeText}</p>
          </div>
        ) : (
          <>
            <section className="balance">
              <div className="label">{t.manager.available}</div>
              <div className="big">{mine ? <>{whole}<small>{dec} USD</small></> : <span className="skeleton" />}</div>
              {mine && <div className="sub">{t.manager.ofPerDay(money(mine.cap, lang))} · {t.manager.inPocket(money(mine.balance, lang))}</div>}
              {mine && <div className="meter" style={{ marginTop: 14 }}><span style={{ transform: `scaleX(${Number(canPay) / Number(mine.cap || 1n)})` }} /></div>}
            </section>
            {status?.brake === "on" && <p className="err" style={{ margin: "14px 4px 0" }}>{t.manager.braked}</p>}
            <button className="btn accent" style={{ margin: "22px 0 8px" }} disabled={p.busy || !mine?.open || status?.brake === "on"} onClick={() => setPaying(true)}><Icon name="send" />{t.pay.title}</button>

            <div className="section-h"><h2>{t.manager.suppliers}</h2><span className="linkbtn">{view.manager.pocket.pocket.suppliers.length}</span></div>
            <div className="card">
              {view.manager.pocket.pocket.suppliers.map((a) => (
                <div key={a} className="row"><div className="ic"><Icon name="store" small /></div><div className="meta"><div className="t">{nameOf(a)}</div></div></div>
              ))}
              {view.manager.pocket.pocket.suppliers.length === 0 && <p className="empty">{t.manager.noSuppliers}</p>}
            </div>

            {requests.length > 0 && (
              <>
                <div className="section-h"><h2>{t.manager.requests}</h2></div>
                <div className="card">
                  {requests.slice(0, 5).map((r) => (
                    <div key={r.id} className="row">
                      <div className={`ic${r.status === "pending" ? " warn" : r.status === "approved" || r.status === "paid" ? " ok" : ""}`}><Icon name={r.status === "pending" ? "clock" : r.status === "approved" || r.status === "paid" ? "check" : "x"} /></div>
                      <div className="meta"><div className="t">{r.toName || nameOf(r.to)}</div><div className="s">{t.manager.requestState[r.status]} · {when(r.createdAt, lang)}{r.note ? ` · «${r.note}»` : ""}</div></div>
                      <div className="amt">{money(r.amount, lang)}</div>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="section-h"><h2>{t.manager.movements}</h2></div>
            {/* What the owner paid for this manager, on approval, shows here too. */}
            <Movements
              t={t}
              lang={lang}
              list={[
                ...p.activity,
                ...requests
                  .filter((r) => r.status === "approved" && r.tx)
                  .map((r) => ({ id: `ok-${r.id}`, at: r.createdAt, kind: "request" as const, title: nameOf(r.to), amount: `-${r.amount}`, note: t.manager.approvedByOwner, status: "done" as const, tx: r.tx })),
              ]
                .sort((a, b) => b.at - a.at)
                .slice(0, 8)}
            />
          </>
        )}
      </main>
      {paying && view && shop && mine && (
        <ManagerPaySheet
          t={t}
          lang={lang}
          view={view}
          left={mine.left}
          balance={mine.balance}
          busy={p.busy}
          onClose={() => setPaying(false)}
          onPay={(x) => {
            setPaying(false);
            void p
              .track({ kind: "pay", title: x.name || nameOf(x.to), amount: -x.amount, note: x.note, to: x.to }, (step) => kaja.payFromPocket(shop, 0, x.to, x.amount, x.note, step))
              .then((tx) => {
                // The owner's list shows it too, with its name and note.
                if (tx) void reportPayment(join.id, tok, { to: x.to, toName: x.name || nameOf(x.to), amount: x.amount.toString(), note: x.note, tx }).catch(() => {});
                void refresh();
              });
          }}
          onAsk={(x) => {
            setPaying(false);
            void askApproval(join.id, tok, { to: x.to, toName: x.name, amount: x.amount.toString(), note: x.note })
              .then(() => sync())
              .catch(p.onError);
          }}
        />
      )}
    </div>
  );
}

function ManagerPaySheet(p: {
  t: T;
  lang: Lang;
  view: ManagerView;
  left: bigint;
  balance: bigint;
  busy: boolean;
  onClose: () => void;
  onPay: (x: { to: string; name: string; amount: bigint; note: string }) => void;
  onAsk: (x: { to: string; name: string; amount: bigint; note: string }) => void;
}) {
  const { t, lang, view } = p;
  const suppliers = view.manager.pocket.pocket.suppliers;
  const [to, setTo] = useState(suppliers[0] ?? "");
  const [name, setName] = useState(view.contacts.find((c) => c.address === suppliers[0])?.name ?? "");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const amount = parseMoney(text, lang);
  const listed = suppliers.includes(to);
  const within = amount !== null && amount <= p.left && amount <= p.balance;
  const direct = listed && within;
  const valid = amount !== null && amount > 0n && isTestAddress(to);
  return (
    <SheetFrame title={t.pay.title} onClose={p.onClose}>
      <div className="seg">
        {suppliers.map((a) => {
          const n = view.contacts.find((c) => c.address === a)?.name ?? `${a.slice(0, 10)}…`;
          return <button key={a} className={`chipbtn${to === a ? " on" : ""}`} onClick={() => { setTo(a); setName(n); }}>{n}</button>;
        })}
        <button className={`chipbtn${!listed ? " on" : ""}`} onClick={() => { setTo(""); setName(""); }}>{t.manager.someoneElse}</button>
      </div>
      {!listed && (
        <>
          <label className="field"><span className="k">{t.pay.to}</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.pay.toPh} maxLength={40} /></label>
          <label className={`field${to && !isTestAddress(to) ? " bad" : ""}`}><span className="k">{t.pay.address}</span><input value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder={t.pay.addressPh} spellCheck={false} autoCapitalize="off" /></label>
        </>
      )}
      <AmountInput lang={lang} value={text} onChange={setText} />
      <p className="hint">{t.manager.leftToday(money(p.left < p.balance ? p.left : p.balance, lang))}</p>
      <label className="field"><span className="k">{t.pay.note}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.pay.notePh} maxLength={120} /></label>
      {valid && !direct && <p className="hint" style={{ color: "var(--stop)" }}>{!listed ? t.manager.needsApprovalOther : t.manager.needsApprovalCap}</p>}
      {direct || !valid ? (
        <button className="btn accent" disabled={p.busy || !valid} onClick={() => amount && p.onPay({ to, name, amount, note })}>{t.pay.button(amount ? money(amount, lang) : "")}</button>
      ) : (
        <button className="btn accent" disabled={p.busy} onClick={() => amount && p.onAsk({ to, name, amount, note })}><Icon name="send" />{t.manager.ask}</button>
      )}
    </SheetFrame>
  );
}
