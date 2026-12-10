// The guided tour: a visitor with one preprod wallet plays the shop's owner,
// and a manager key made in this browser plays the manager. Eight steps, each
// one real transaction (or a real refusal by the chain's rules). The chain
// code loads only when the visitor connects.
import { useCallback, useEffect, useRef, useState } from "react";

import type { Kaja, ShopStatus } from "./engine";
import { explain, tusdText } from "./explain";
import { fromJson, loadShop, saveShop, type ShopFile, toJson } from "./shopFile";

const EXPLORER = "https://preprod.cardanoscan.io";
const TUSD = 1_000_000n;
const STORE_KEY = "kaja.provider-key.v1";
const TOUR_KEY = "kaja.tour.v1";
/** Set when the site serves Koios from its own origin (see the README's Hosting): no key needed. */
const KOIOS_PROXY = Boolean((import.meta.env.VITE_KOIOS_URL ?? "").trim()) || import.meta.env.DEV;

type Cip30 = { name?: string; icon?: string; enable: () => Promise<never> };
type Line = { text: string; tx?: string; kind?: "error" | "refused" };
type StepId = "tusd" | "shop" | "fund" | "pay" | "overspend" | "brake" | "braked" | "close";
type Result = { tx?: string; refusal?: string };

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
    // Storage refused: the tour lasts for this visit only.
  }
};

const installed = (): [string, Cip30][] =>
  Object.entries((window as unknown as { cardano?: Record<string, Cip30> }).cardano ?? {}).filter(
    ([, w]) => typeof w?.enable === "function",
  );

function TxLink({ tx }: { tx: string }) {
  return (
    <a className="tx" href={`${EXPLORER}/transaction/${tx}`} target="_blank" rel="noreferrer">
      {tx.slice(0, 10)}…
    </a>
  );
}

export function Tour() {
  const [kaja, setKaja] = useState<Kaja | null>(null);
  const [wallets, setWallets] = useState<[string, Cip30][]>([]);
  const [providerKey, setProviderKey] = useState(() => read(STORE_KEY) ?? "");
  const [keyDraft, setKeyDraft] = useState("");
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
  const rules = useRef<Record<string, string>>({});

  // Wallet extensions inject themselves a moment after the page loads.
  useEffect(() => {
    setWallets(installed());
    const t = setTimeout(() => setWallets(installed()), 1200);
    return () => clearTimeout(t);
  }, []);

  const say = (line: Line) => setLines((l) => [line, ...l].slice(0, 30));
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
    setBusy("Connecting");
    try {
      const { Kaja } = await import("./engine");
      setKaja(await Kaja.connect(cip30, providerKey));
    } catch (error) {
      say({ text: explain(error), kind: "error" });
    } finally {
      setBusy(null);
    }
  }

  /** Run a step; the last transaction it made, if any, is the step's result. */
  async function run(label: string, task: (progress: (l: Line) => void) => Promise<Result | void>, id?: StepId) {
    setBusy(label);
    let lastTx: string | undefined;
    try {
      const result = await task((l) => {
        if (l.tx) lastTx = l.tx;
        say(l);
      });
      if (id) mark(id, result ?? { tx: lastTx });
    } catch (error) {
      say({ text: `${label}: ${explain(error, rules.current)}`, kind: "error" });
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  /** A step whose point is that the chain refuses: done when a pocket rule refuses it. */
  async function expectRefusal(label: string, id: StepId, attempt: () => Promise<void>) {
    setBusy(label);
    try {
      await attempt();
      say({ text: `${label}: the chain accepted it, which this step did not expect.`, kind: "error" });
    } catch (error) {
      const why = explain(error, rules.current);
      if (why.startsWith("Refused on chain")) {
        mark(id, { refusal: why });
        say({ text: `${label}: ${why}`, kind: "refused" });
      } else {
        say({ text: `${label}: ${why}`, kind: "error" });
      }
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  const useKey = () => {
    write(STORE_KEY, keyDraft.trim() || null);
    setProviderKey(keyDraft.trim());
    setKeyDraft("");
    setKaja(null);
  };

  const startOver = () => {
    saveShop(null);
    write(TOUR_KEY, null);
    setShop(null);
    setDone({});
    setStatus(null);
  };

  const can = (id: StepId) => !busy && kaja !== null && !done[id];
  const pocketOpen = status?.pocketOpen ?? true;
  const steps: { id: StepId; title: string; text: string; action?: React.ReactNode; locked: boolean }[] = [
    {
      id: "tusd",
      title: "Get test dollars",
      text: "Mint 1,000 tUSD, Kaja's test stablecoin. Anyone can; it is worth nothing.",
      locked: !kaja,
      action: (
        <button disabled={!can("tusd")} onClick={() => run("Get tUSD", (p) => kaja!.getTusd(p), "tusd")}>
          Get 1,000 tUSD
        </button>
      ),
    },
    {
      id: "shop",
      title: "Create your shop",
      text: "A safe only you can move, and a pocket for a manager with a 50 tUSD daily cap and one supplier. The manager's key is made in this browser. About ten approvals; most of the 200 tADA it locks comes back in step 8.",
      locked: !done.tusd,
      action: (
        <button
          disabled={!can("shop") || !done.tusd}
          onClick={() =>
            run(
              "Create the shop",
              async (p) => {
                const created = await kaja!.createShop(p, { cap: 50n * TUSD, deposit: 300n * TUSD });
                saveShop(created);
                setShop(created);
              },
              "shop",
            )
          }
        >
          {read("kaja.shop-draft.v1") ? "Continue creating the shop" : "Create the shop"}
        </button>
      ),
    },
    {
      id: "fund",
      title: "Fill the manager's pocket",
      text: "Move 100 tUSD from the safe into the pocket, in one transaction, and give the manager 10 tADA for network fees.",
      locked: !done.shop,
      action: (
        <button disabled={!can("fund") || !shop} onClick={() => run("Fill the pocket", (p) => kaja!.fundPocket(shop!, 100n * TUSD, p), "fund")}>
          Move 100 tUSD
        </button>
      ),
    },
    {
      id: "pay",
      title: "The manager pays a supplier",
      text: "30 tUSD to the listed supplier, signed by the manager alone. The 1 % protocol fee is counted.",
      locked: !done.fund,
      action: (
        <button disabled={!can("pay") || !shop} onClick={() => run("Pay 30 tUSD", (p) => kaja!.pay(shop!, "manager", 30n * TUSD, p), "pay")}>
          Pay 30 tUSD as the manager
        </button>
      ),
    },
    {
      id: "overspend",
      title: "The manager tries to overspend",
      text: "30 tUSD more today would pass the 50 tUSD cap. The app does not stop it: the chain does.",
      locked: !done.pay,
      action: (
        <button
          disabled={!can("overspend") || !shop}
          onClick={() => expectRefusal("Pay 30 tUSD more", "overspend", () => kaja!.pay(shop!, "manager", 30n * TUSD, () => {}))}
        >
          Try 30 tUSD more
        </button>
      ),
    },
    {
      id: "brake",
      title: "Pull the brake",
      text: "One transaction from the owner stops every payment from the pocket at once.",
      locked: !done.overspend,
      action: (
        <button className="danger" disabled={!can("brake") || !shop} onClick={() => run("Pull the brake", (p) => kaja!.pullBrake(shop!, p), "brake")}>
          Pull the brake
        </button>
      ),
    },
    {
      id: "braked",
      title: "The manager tries again",
      text: "Even 5 tUSD, well within the cap, is refused while the brake is on.",
      locked: !done.brake,
      action: (
        <button
          disabled={!can("braked") || !shop}
          onClick={() => expectRefusal("Pay 5 tUSD", "braked", () => kaja!.pay(shop!, "manager", 5n * TUSD, () => {}))}
        >
          Try 5 tUSD
        </button>
      ),
    },
    {
      id: "close",
      title: "Close the pocket",
      text: "The owner can always take everything back: the pocket's tUSD, and the ADA its rules held.",
      locked: !done.braked,
      action: (
        <button disabled={!can("close") || !shop || !pocketOpen} onClick={() => run("Close the pocket", (p) => kaja!.closePocket(shop!, p), "close")}>
          Close and take everything back
        </button>
      ),
    },
  ];
  const current = steps.find((s) => !done[s.id] && !s.locked)?.id;

  return (
    <section id="try" className="tour" aria-labelledby="try-title">
      <div className="section-head">
        <p className="eyebrow">Guided tour · about 15 minutes</p>
        <h2 id="try-title">Run a shop on preprod</h2>
        <p className="muted">You play the owner with your wallet; Kaja plays the manager. Every step is a real transaction on Cardano's test network.</p>
      </div>

      <div className="tour-grid">
        <ol className="steps">
          <li className={`step ${kaja ? "done" : "current"}`}>
            <div className="step-num" aria-hidden="true">{kaja ? "✓" : 1}</div>
            <div className="step-body">
              <h3>Connect a wallet</h3>
              {kaja ? (
                <p className="muted">
                  Connected <a href={`${EXPLORER}/address/${kaja.address}`} target="_blank" rel="noreferrer">{kaja.address.slice(0, 14)}…{kaja.address.slice(-6)}</a>
                  {balances && <> · {(Number(balances.ada) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 })} tADA · {tusdText(balances.tusd)}</>}
                </p>
              ) : (
                <>
                  <p className="muted">
                    Lace or Eternl, set to <b>preprod</b>, with some tADA from the{" "}
                    <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">faucet</a> (about 250).
                  </p>
                  <div className="row">
                    {wallets.length === 0 && <p className="note">No Cardano wallet found in this browser.</p>}
                    {wallets.map(([key, w]) => (
                      <button key={key} className="primary" disabled={!!busy} onClick={() => connect(w)}>
                        {busy === "Connecting" ? "Connecting…" : `Connect ${w.name ?? key}`}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <details className="access" open={!KOIOS_PROXY && !providerKey && !kaja}>
                <summary>Chain access {providerKey ? "· your key" : KOIOS_PROXY ? "· Koios, no key needed" : "· Koios"}</summary>
                {KOIOS_PROXY ? (
                  <p className="muted small">
                    This site reads the chain through Koios, with no key. Optional: use your own preprod key from{" "}
                    <a href="https://blockfrost.io" target="_blank" rel="noreferrer">Blockfrost</a> or{" "}
                    <a href="https://demeter.run" target="_blank" rel="noreferrer">Demeter</a> instead; it stays in this browser.
                  </p>
                ) : (
                  <p className="muted small">
                    Without a key the app asks Koios, whose public preprod endpoint does not answer browsers at the moment. Paste a free
                    preprod key from <a href="https://blockfrost.io" target="_blank" rel="noreferrer">Blockfrost</a> or{" "}
                    <a href="https://demeter.run" target="_blank" rel="noreferrer">Demeter</a>: it stays in this browser, never in the site.
                  </p>
                )}
                <div className="row">
                  <input className="grow" type="password" placeholder="preprod key" aria-label="Provider key" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} />
                  <button disabled={!keyDraft.trim()} onClick={useKey}>Use this key</button>
                  {providerKey && (
                    <button className="link" onClick={() => { write(STORE_KEY, null); setProviderKey(""); setKaja(null); }}>
                      Forget it
                    </button>
                  )}
                </div>
              </details>
            </div>
          </li>
          {steps.map((s, i) => {
            const result = done[s.id];
            const state = result ? "done" : s.id === current ? "current" : "locked";
            return (
              <li key={s.id} className={`step ${state}`}>
                <div className="step-num" aria-hidden="true">{result ? "✓" : i + 2}</div>
                <div className="step-body">
                  <h3>{s.title}</h3>
                  <p className="muted">{s.text}</p>
                  {result?.tx && <p className="ok">Done · <TxLink tx={result.tx} /></p>}
                  {result?.refusal && <p className="refused">{result.refusal}</p>}
                  {state === "current" && <div className="row">{s.action}</div>}
                  {state === "current" && busy && <p className="busy" role="status">{busy}…</p>}
                </div>
              </li>
            );
          })}
        </ol>

        <aside className="side">
          <div className="card">
            <h3>Your shop</h3>
            {status && shop ? (
              <dl className="stats">
                <div><dt>Safe</dt><dd>{tusdText(status.safeTusd)}</dd></div>
                <div><dt>Manager's pocket</dt><dd>{status.pocketOpen ? tusdText(status.pocketTusd) : "closed"}</dd></div>
                <div>
                  <dt>Left today</dt>
                  <dd>{tusdText(status.leftToday)} <small>of {tusdText(status.cap)}</small></dd>
                  <div className="meter" aria-hidden="true"><span style={{ transform: `scaleX(${Number(status.leftToday) / Number(status.cap || 1n)})` }} /></div>
                </div>
                <div><dt>Fee owed</dt><dd>{tusdText(status.feeOwed)}</dd></div>
                <div><dt>Brake</dt><dd className={status.brake === "running" ? "go" : "stop"}>{status.brake}</dd></div>
              </dl>
            ) : (
              <p className="muted small">{kaja ? "No shop yet: it appears here after step 3." : "Connect a wallet to start."}</p>
            )}
          </div>
          <div className="card">
            <h3>Activity</h3>
            {lines.length === 0 ? (
              <p className="muted small">Each transaction shows up here with a link to the explorer.</p>
            ) : (
              <ul className="log" aria-live="polite">
                {lines.map((l, i) => (
                  <li key={i} className={l.kind ?? ""}>
                    {l.text} {l.tx && <TxLink tx={l.tx} />}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {kaja && shop && <MoreActions kaja={kaja} shop={shop} status={status} busy={busy} run={run} onStartOver={startOver} />}
          {!shop && <OpenShopFile onShop={(s) => { saveShop(s); setShop(s); }} onError={(e) => say({ text: explain(e), kind: "error" })} />}
        </aside>
      </div>
    </section>
  );
}

function MoreActions(props: {
  kaja: Kaja;
  shop: ShopFile;
  status: ShopStatus | null;
  busy: string | null;
  run: (label: string, task: (p: (l: Line) => void) => Promise<Result | void>) => Promise<void>;
  onStartOver: () => void;
}) {
  const { kaja, shop, status, busy, run, onStartOver } = props;
  const applicable = status?.applyAfter !== undefined && Date.now() > status.applyAfter + 30_000;
  return (
    <details className="card more">
      <summary>More for the owner</summary>
      {status && status.brake !== "running" && (
        <div className="row">
          {status.brake === "paused" && (
            <button disabled={!!busy} onClick={() => run("Propose the release", (p) => kaja.proposeRelease(shop, p))}>Propose the release</button>
          )}
          {(status.brake === "proposed" || status.brake === "release proposed") && (
            <button disabled={!!busy || !applicable} onClick={() => run("Apply", (p) => kaja.applyPending(shop, p))}>
              {applicable ? (status.brake === "proposed" ? "Apply the pause" : "Apply the release") : `Can apply after ${new Date((status.applyAfter ?? 0) + 30_000).toLocaleTimeString()}`}
            </button>
          )}
        </div>
      )}
      <p className="muted small">Releasing the brake takes a proposal and, a few minutes later, applying it: stopping is quick, resuming is deliberate.</p>
      <div className="row">
        <button
          className="secondary"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([toJson(shop)], { type: "application/json" }));
            Object.assign(document.createElement("a"), { href: url, download: "kaja-shop.json" }).click();
            URL.revokeObjectURL(url);
          }}
        >
          Download the shop file
        </button>
        <button className="link" onClick={onStartOver}>Start over with a new shop</button>
      </div>
    </details>
  );
}

function OpenShopFile({ onShop, onError }: { onShop: (s: ShopFile) => void; onError: (e: unknown) => void }) {
  return (
    <details className="card more">
      <summary>Open a shop file</summary>
      <p className="muted small">A manager with their own wallet opens the file the owner downloaded, and pays from the pocket.</p>
      <input
        type="file"
        accept="application/json"
        aria-label="Shop file"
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
    </details>
  );
}
