import { ExplodedSafe } from "./hero/ExplodedSafe";
import { Tour } from "./Tour";

const RULES = [
  { title: "A daily cap", text: "Each pocket can pay out so much a day, counted in the stablecoin itself. Tomorrow the budget starts again." },
  { title: "Suppliers only", text: "The pocket pays only addresses the owner listed. The manager cannot send it to anyone else, not even to themselves." },
  { title: "A brake", text: "One transaction from the owner stops every pocket at once. Taking everything back is always one more." },
];

export function Page() {
  return (
    <>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Kaja, home">
          <svg viewBox="0 0 64 64" width="28" height="28" aria-hidden="true">
            <rect width="64" height="64" rx="14" fill="#2B2F3D" />
            <rect x="14" y="18" width="36" height="30" rx="5" fill="none" stroke="#EEF0F5" strokeWidth="4" />
            <circle cx="32" cy="33" r="6" fill="#4FD1A8" stroke="#EEF0F5" strokeWidth="3" />
          </svg>
          Kaja
        </a>
        <nav>
          <a href="#how">How it works</a>
          <a className="button small" href="#try">Try it</a>
        </nav>
      </header>
      <main id="top">
        <section className="intro" aria-labelledby="intro-title">
          <p className="eyebrow">On Cardano · preprod test network</p>
          <h1 id="intro-title">Your manager pays suppliers. The chain keeps the rules.</h1>
          <p className="lede">
            Kaja is a shop's digital safe. Each manager gets a pocket with a daily cap, a list of suppliers and a brake the
            owner can pull. Nobody holds the money but the shop.
          </p>
          <div className="row">
            <a className="button primary" href="#try">Try it on preprod</a>
            <a className="button secondary" href="#how">How it works</a>
          </div>
          <p className="scroll-hint" aria-hidden="true">Scroll to open the safe ↓</p>
        </section>
        <ExplodedSafe />
        <section id="how" className="how" aria-labelledby="how-title">
          <div className="section-head">
            <p className="eyebrow">For shops with staff</p>
            <h2 id="how-title">Pay without being there, without handing over the keys</h2>
            <p className="muted">
              Today the owner of a shop pays every supplier personally, or gives someone the bank login. With Kaja, the money
              sits in the shop's own safe on Cardano, and each manager pays from a pocket inside rules the chain enforces.
            </p>
          </div>
          <div className="rules">
            {RULES.map((r) => (
              <article key={r.title} className="card rule">
                <h3>{r.title}</h3>
                <p className="muted">{r.text}</p>
              </article>
            ))}
          </div>
          <p className="fee">Kaja charges 1 % of what leaves a pocket in a payment, and nothing else. No subscription.</p>
        </section>
        <Tour />
      </main>
      <footer className="footer">
        <p>
          Kaja runs on Cardano's preprod test network with test money. Its contracts are not audited.{" "}
          <a href="https://github.com/maxi95bahiablanca-hue/Kaja" target="_blank" rel="noreferrer">Source on GitHub</a>
        </p>
      </footer>
    </>
  );
}
