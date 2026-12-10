// The guided trial: a visitor with one test-network wallet plays the shop's
// owner, and a manager key made in this browser plays the manager. Eight
// steps, each one real transaction (or a real refusal by the chain's rules).
// The chain code loads only when the visitor connects.
import { useCallback, useEffect, useRef, useState } from "react";

import type { Kaja, Progress, ShopStatus } from "./engine";
import { explain, tusdText } from "./explain";
import { type Lang, T } from "./i18n";
import { fromJson, loadShop, saveShop, type ShopFile, toJson } from "./shopFile";

const EXPLORER = "https://preprod.cardanoscan.io";
const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";
const TUSD = 1_000_000n;
const STORE_KEY = "kaja.provider-key.v1";
const TOUR_KEY = "kaja.tour.v1";
/** Set when the site serves Koios from its own origin (README, Hosting): no key needed. */
const KOIOS_PROXY = Boolean((import.meta.env.VITE_KOIOS_URL ?? "").trim()) || import.meta.env.DEV;
/** The site's faucet: when set, the trial can run without a browser wallet (phones). */
const FAUCET_URL = (import.meta.env.VITE_FAUCET_URL ?? "").trim();
const BROWSER_MODE_KEY = "kaja.browser-wallet.v1";
/** What the whole trial needs, in lovelace: below it, ask the faucet. */
const TRIAL_ADA = 450_000_000n;

type Cip30 = { name?: string; icon?: string; enable: () => Promise<never> };
type Line = { text: string; tx?: string; kind?: "error" | "refused" };
type StepId = "tusd" | "shop" | "fund" | "pay" | "overspend" | "brake" | "braked" | "close";
type Result = { tx?: string; refusal?: boolean };

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage refused: the trial lasts for this visit only.
  }
};

const installed = (): [string, Cip30][] =>
  Object.entries((window as unknown as { cardano?: Record<string, Cip30> }).cardano ?? {}).filter(
    ([, w]) => typeof w?.enable === "function",
  );

export function Tour({ lang }: { lang: Lang }) {
  const s = T[lang];
  const [kaja, setKaja] = useState<Kaja | null>(null);
  const [wallets, setWallets] = useState<[string, Cip30][]>([]);
  const [providerKey, setProviderKey] = useState(() => read(STORE_KEY) ?? "");
  const [shop, setShop] = useState<ShopFile | null>(loadShop);
  const [done, setDone] = useState<Partial<Record<StepId, Result>>>(() => {
    try {
      return JSON.parse(read(TOUR_KEY) ?? "{}");
    } catch {
      return {};
    }
  });
  const [status, setStatus] = useState<ShopStatus | null>(null);
  const [balances, setBalances] = useState<{ ada: bigint; tusd: bigint } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [browserMode, setBrowserMode] = useState(false);
  const rules = useRef<Record<string, string>>({});

  // Wallet extensions inject themselves a moment after the page loads.
  useEffect(() => {
    setWallets(installed());
    const t = setTimeout(() => setWallets(installed()), 1200);
    return () => clearTimeout(t);
  }, []);

  const say = (line: Line) => setLines((l) => [line, ...l].slice(0, 30));
  const progress: Progress = (p) =>
    say({
      text: `${s.labels[p.what] ?? p.what}: ${s.phases[p.phase === "approve" && browserMode ? "signing" : p.phase]}`,
      tx: p.phase === "approve" || p.phase === "checking" ? undefined : p.tx,
    });
  const why = (error: unknown) => explain(error, s, lang, rules.current);
  const mark = (id: StepId, result: Result) =>
    setDone((d) => {
      const next = { ...d, [id]: result };
      write(TOUR_KEY, JSON.stringify(next));
      return next;
    });

  const refresh = useCallback(async () => {
    if (!kaja) return;
    setBalances(await kaja.balances());
    if (shop) {
      rules.current = kaja.ruleHashes(shop.pocket);
      setStatus(await kaja.status(shop).catch(() => null));
    }
  }, [kaja, shop]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function connect(cip30: Cip30) {
    setBusy("connect");
    try {
      const { Kaja } = await import("./engine");
      setKaja(await Kaja.connect(cip30, providerKey));
    } catch (error) {
      say({ text: why(error).text, kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  /**
   * Try without a wallet: a throwaway owner wallet kept in this browser,
   * funded by the site's faucet when it holds less than the trial needs.
   */
  async function connectBrowserWallet(fund: boolean) {
    setBusy("browser");
    try {
      const { Kaja } = await import("./engine");
      const k = await Kaja.connectBrowserWallet(providerKey);
      setBrowserMode(true);
      setKaja(k);
      write(BROWSER_MODE_KEY, "1");
      if (fund && (await k.balances()).ada < TRIAL_ADA) {
        await k.fundFromFaucet(FAUCET_URL, (p) =>
          say({ text: `${s.labels[p.what] ?? p.what}: ${s.phases[p.phase]}`, tx: p.phase === "done" ? p.tx : undefined }),
        );
        setBalances(await k.balances());
      }
    } catch (error) {
      say({ text: why(error).text, kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  // Back to the same throwaway wallet after a reload, without asking for more ADA.
  useEffect(() => {
    if (FAUCET_URL && read(BROWSER_MODE_KEY) === "1") void connectBrowserWallet(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Run a step; the last transaction it made is the step's result. */
  async function run(id: StepId | null, task: (p: Progress) => Promise<void>) {
    setBusy(id ?? "more");
    let lastTx: string | undefined;
    try {
      await task((p) => {
        if (p.tx) lastTx = p.tx;
        progress(p);
      });
      if (id) mark(id, { tx: lastTx });
    } catch (error) {
      const w = why(error);
      say({ text: w.text, kind: w.refused ? "refused" : "error" });
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  /** A step whose point is that the chain refuses: done when a pocket rule refuses it. */
  async function expectRefusal(id: StepId, attempt: () => Promise<void>) {
    setBusy(id);
    try {
      await attempt();
      say({ text: s.errors.unexpected, kind: "error" });
    } catch (error) {
      const w = why(error);
      if (w.refused) mark(id, { refusal: true });
      say({ text: w.text, kind: w.refused ? "refused" : "error" });
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  // The refusal text of a refused step, in the current language.
  const refusalText = (id: StepId) =>
    id === "overspend" ? s.errors.refused(s.errors.rules.dailyCap) : s.errors.refused(s.errors.rules.brake);

  const can = (id: StepId) => !busy && kaja !== null && !done[id];
  const pocketOpen = status?.pocketOpen ?? true;
  const st = s.tour.steps;
  const steps: { id: StepId; title: string; text: string; action: React.ReactNode; locked: boolean }[] = [
    { id: "tusd", ...st.tusd, locked: !kaja, action: <button className="primary" disabled={!can("tusd")} onClick={() => run("tusd", (p) => kaja!.getTusd(p))}>{st.tusd.button}</button> },
    {
      id: "shop",
      ...st.shop,
      locked: !done.tusd,
      action: (
        <button
          className="primary"
          disabled={!can("shop") || !done.tusd}
          onClick={() =>
            run("shop", async (p) => {
              const created = await kaja!.createShop(p, { cap: 50n * TUSD, deposit: 300n * TUSD });
              saveShop(created);
              setShop(created);
            })
          }
        >
          {read("kaja.shop-draft.v2") ? st.shop.resume : st.shop.button}
        </button>
      ),
    },
    { id: "fund", ...st.fund, locked: !done.shop, action: <button className="primary" disabled={!can("fund") || !shop} onClick={() => run("fund", (p) => kaja!.fundPocket(shop!, 100n * TUSD, p))}>{st.fund.button}</button> },
    { id: "pay", ...st.pay, locked: !done.fund, action: <button className="primary" disabled={!can("pay") || !shop} onClick={() => run("pay", (p) => kaja!.pay(shop!, "manager", 30n * TUSD, p))}>{st.pay.button}</button> },
    { id: "overspend", ...st.overspend, locked: !done.pay, action: <button className="primary" disabled={!can("overspend") || !shop} onClick={() => expectRefusal("overspend", () => kaja!.pay(shop!, "manager", 30n * TUSD, () => {}))}>{st.overspend.button}</button> },
    { id: "brake", ...st.brake, locked: !done.overspend, action: <button className="danger" disabled={!can("brake") || !shop} onClick={() => run("brake", (p) => kaja!.pullBrake(shop!, p))}>{st.brake.button}</button> },
    { id: "braked", ...st.braked, locked: !done.brake, action: <button className="primary" disabled={!can("braked") || !shop} onClick={() => expectRefusal("braked", () => kaja!.pay(shop!, "manager", 5n * TUSD, () => {}))}>{st.braked.button}</button> },
    { id: "close", ...st.close, locked: !done.braked, action: <button className="primary" disabled={!can("close") || !shop || !pocketOpen} onClick={() => run("close", (p) => kaja!.closePocket(shop!, p))}>{st.close.button}</button> },
  ];
  const current = steps.find((x) => !done[x.id] && !x.locked)?.id;

  return (
    <section id="try" className="section tour" aria-labelledby="try-title">
      <p className="eyebrow">{s.tour.eyebrow}</p>
      <h2 id="try-title" className="section-title">{s.tour.title}</h2>
      <p className="lede narrow">{s.tour.lede}</p>

      <div className="tour-grid">
        <div>
          <ol className="steps">
            <li className={`step ${kaja ? "done" : "current"}`}>
              <div className="step-num" aria-hidden="true">{kaja ? "✓" : 1}</div>
              <div className="step-body">
                <h3>{s.tour.connect.title}</h3>
                {kaja ? (
                  <p className="ok">
                    {browserMode ? s.tour.connect.browserWallet : s.tour.connect.connected} ·{" "}
                    <a href={`${EXPLORER}/address/${kaja.address}`} target="_blank" rel="noreferrer">{kaja.address.slice(0, 12)}…{kaja.address.slice(-6)}</a>
                    {balances && <span className="soft"> · {(Number(balances.ada) / 1e6).toLocaleString(lang === "es" ? "es-AR" : "en-US", { maximumFractionDigits: 0 })} ADA · {tusdText(balances.tusd, lang)}</span>}
                  </p>
                ) : (
                  <>
                    <p>{s.tour.connect.text}</p>
                    {FAUCET_URL && <p className="note">{s.tour.connect.noneFaucet}</p>}
                    <div className="row">
                      {wallets.length === 0 && !FAUCET_URL && <p className="note">{s.tour.connect.none}</p>}
                      {FAUCET_URL && (
                        <button className={wallets.length === 0 ? "primary" : "secondary"} disabled={!!busy} onClick={() => connectBrowserWallet(true)}>
                          {busy === "browser" ? s.tour.connect.noWalletBusy : s.tour.connect.noWallet}
                        </button>
                      )}
                      {wallets.map(([key, w]) => (
                        <button key={key} className="primary" disabled={!!busy} onClick={() => connect(w)}>
                          {busy === "connect" ? s.tour.connect.connecting : s.tour.connect.button(w.name ?? key)}
                        </button>
                      ))}
                      <a className="button secondary" href={FAUCET} target="_blank" rel="noreferrer">{s.tour.connect.faucet}</a>
                    </div>
                  </>
                )}
              </div>
            </li>
            {steps.map((x, i) => {
              const result = done[x.id];
              const state = result ? "done" : x.id === current ? "current" : "locked";
              return (
                <li key={x.id} className={`step ${state}`}>
                  <div className="step-num" aria-hidden="true">{result ? "✓" : i + 2}</div>
                  <div className="step-body">
                    <h3>{x.title}</h3>
                    <p>{x.text}</p>
                    {result?.tx && (
                      <p className="ok">
                        {s.tour.done} · <a className="tx" href={`${EXPLORER}/transaction/${result.tx}`} target="_blank" rel="noreferrer">{s.tour.seeTx}</a>
                      </p>
                    )}
                    {result?.refusal && <p className="refused">{refusalText(x.id)}</p>}
                    {state === "current" && <div className="row">{x.action}</div>}
                    {state === "current" && busy === x.id && <p className="busy" role="status">{s.tour.working}…</p>}
                  </div>
                </li>
              );
            })}
          </ol>
          <details className="fold">
            <summary>{s.tour.details}</summary>
            <p>{s.tour.detailsText}</p>
          </details>
          <Advanced
            s={s}
            providerKey={providerKey}
            onKey={(key) => {
              write(STORE_KEY, key || null);
              setProviderKey(key);
              setKaja(null);
            }}
            kaja={kaja}
            shop={shop}
            status={status}
            busy={busy}
            run={run}
            lang={lang}
            onShop={(sh) => {
              saveShop(sh);
              setShop(sh);
            }}
            onStartOver={() => {
              saveShop(null);
              write(TOUR_KEY, null);
              setShop(null);
              setDone({});
              setStatus(null);
            }}
            onError={(e) => say({ text: why(e).text, kind: "error" })}
          />
        </div>

        <aside className="side">
          <div className="card">
            <h3>{s.shopCard.title}</h3>
            {status && shop ? (
              <dl className="stats">
                <div><dt>{s.shopCard.safe}</dt><dd>{tusdText(status.safeTusd, lang)}</dd></div>
                <div><dt>{s.shopCard.pocket}</dt><dd>{status.pocketOpen ? tusdText(status.pocketTusd, lang) : s.shopCard.closed}</dd></div>
                <div>
                  <dt>{s.shopCard.left}</dt>
                  <dd>{tusdText(status.leftToday, lang)} <small>{s.shopCard.of(tusdText(status.cap, lang))}</small></dd>
                  <div className="meter" aria-hidden="true"><span style={{ transform: `scaleX(${Number(status.leftToday) / Number(status.cap || 1n)})` }} /></div>
                </div>
                <div><dt>{s.shopCard.paidUntil}</dt><dd>{new Date(status.paidUntil).toLocaleDateString(lang === "es" ? "es-AR" : "en-US", { day: "numeric", month: "short", year: "numeric" })}</dd></div>
                <div><dt>{s.shopCard.loaded}</dt><dd>{tusdText(status.loaded, lang)}</dd></div>
                <div><dt>{s.shopCard.brake}</dt><dd className={status.brake === "running" ? "go" : "stop"}>{s.shopCard.brakeStates[status.brake]}</dd></div>
              </dl>
            ) : (
              <p className="soft">{kaja ? s.shopCard.empty : s.shopCard.disconnected}</p>
            )}
          </div>
          <div className="card">
            <h3>{s.activity.title}</h3>
            {lines.length === 0 ? (
              <p className="soft">{s.activity.empty}</p>
            ) : (
              <ul className="log" aria-live="polite">
                {lines.map((l, i) => (
                  <li key={i} className={l.kind ?? ""}>
                    {l.text}{" "}
                    {l.tx && (
                      <a className="tx" href={`${EXPLORER}/transaction/${l.tx}`} target="_blank" rel="noreferrer">
                        {l.tx.slice(0, 8)}…
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}

function Advanced(props: {
  s: (typeof T)["es"];
  lang: Lang;
  providerKey: string;
  onKey: (key: string) => void;
  kaja: Kaja | null;
  shop: ShopFile | null;
  status: ShopStatus | null;
  busy: string | null;
  run: (id: null, task: (p: Progress) => Promise<void>) => Promise<void>;
  onShop: (s: ShopFile) => void;
  onStartOver: () => void;
  onError: (e: unknown) => void;
}) {
  const { s, providerKey, onKey, kaja, shop, status, busy, run, onShop, onStartOver, onError } = props;
  const a = s.advanced;
  const [draft, setDraft] = useState("");
  const applicable = status?.applyAfter !== undefined && Date.now() > status.applyAfter + 30_000;
  return (
    <details className="fold advanced" open={!KOIOS_PROXY && !providerKey && !kaja}>
      <summary>{a.title}</summary>
      <p>{providerKey ? a.usingKey : KOIOS_PROXY ? a.keyText : a.noProxyText}</p>
      <div className="row">
        <input className="grow" type="password" placeholder={a.keyPlaceholder} aria-label={a.keyPlaceholder} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button disabled={!draft.trim()} onClick={() => { onKey(draft.trim()); setDraft(""); }}>{a.useKey}</button>
        {providerKey && <button className="link" onClick={() => onKey("")}>{a.forgetKey}</button>}
      </div>
      {kaja && shop && status && status.brake !== "running" && (
        <>
          <p>{a.releaseText}</p>
          <div className="row">
            {status.brake === "paused" && (
              <button disabled={!!busy} onClick={() => run(null, (p) => kaja.proposeRelease(shop, p))}>{a.release}</button>
            )}
            {(status.brake === "proposed" || status.brake === "release proposed") && (
              <button disabled={!!busy || !applicable} onClick={() => run(null, (p) => kaja.applyPending(shop, p))}>
                {applicable
                  ? status.brake === "proposed" ? a.applyPause : a.applyRelease
                  : a.applyAfter(new Date((status.applyAfter ?? 0) + 30_000).toLocaleTimeString(props.lang === "es" ? "es-AR" : "en-US"))}
              </button>
            )}
          </div>
        </>
      )}
      <div className="row">
        {shop ? (
          <>
            <button
              className="secondary"
              onClick={() => {
                const url = URL.createObjectURL(new Blob([toJson(shop)], { type: "application/json" }));
                Object.assign(document.createElement("a"), { href: url, download: "kaja-shop.json" }).click();
                URL.revokeObjectURL(url);
              }}
            >
              {a.download}
            </button>
            <button className="link" onClick={onStartOver}>{a.startOver}</button>
          </>
        ) : (
          <label className="file">
            {a.open}
            <input
              type="file"
              accept="application/json"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  onShop(fromJson(await file.text()));
                } catch (error) {
                  onError(error);
                }
              }}
            />
          </label>
        )}
      </div>
      {!shop && <p className="soft">{a.openText}</p>}
    </details>
  );
}
