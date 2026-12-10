import { ExplodedSafe } from "./hero/ExplodedSafe";
import { type Lang, T, useLang } from "./i18n";
import { Tour } from "./Tour";

function Logo() {
  return (
    <svg viewBox="0 0 64 64" width="28" height="28" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#2B2F3D" />
      <rect x="14" y="18" width="36" height="30" rx="5" fill="none" stroke="#F2F2F5" strokeWidth="4" />
      <circle cx="32" cy="33" r="6" fill="#4FD1A8" stroke="#F2F2F5" strokeWidth="3" />
    </svg>
  );
}

function LangSwitch({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="lang" role="group" aria-label="Idioma / Language">
      {(["es", "en"] as const).map((l) => (
        <button key={l} className={l === lang ? "on" : ""} aria-pressed={l === lang} lang={l} onClick={() => setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export function Page() {
  const [lang, setLang] = useLang();
  const s = T[lang];
  return (
    <>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Kaja">
          <Logo />
          Kaja
        </a>
        <nav>
          <a className="hide-sm" href="#how">{s.nav.how}</a>
          <a className="hide-sm" href="#price">{s.nav.price}</a>
          <LangSwitch lang={lang} setLang={setLang} />
          <a className="button small primary" href="#try">{s.nav.try}</a>
        </nav>
      </header>
      <main id="top">
        <section className="hero">
          <div className="hero-text">
            <p className="eyebrow">{s.hero.eyebrow}</p>
            <h1>{s.hero.title}</h1>
            <p className="lede">{s.hero.lede}</p>
            <div className="row">
              <a className="button primary large" href="#try">{s.hero.cta}</a>
              <a className="button secondary large" href="#how">{s.hero.secondary}</a>
            </div>
            <p className="trust">{s.hero.trust}</p>
          </div>
          <div className="hero-visual" role="img" aria-label={s.hero.imageAlt} />
        </section>

        <section className="section" aria-labelledby="benefits-title">
          <h2 id="benefits-title" className="section-title">{s.benefits.title}</h2>
          <div className="cards three">
            {s.benefits.items.map((b, i) => (
              <article key={b.title} className="card benefit">
                <span className={`dot d${i}`} aria-hidden="true" />
                <h3>{b.title}</h3>
                <p>{b.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="how" className="section how" aria-labelledby="how-title">
          <div className="how-text">
            <h2 id="how-title" className="section-title">{s.how.title}</h2>
            <p className="lede">{s.how.lede}</p>
            <ol className="how-steps">
              {s.how.steps.map((st, i) => (
                <li key={st.title}>
                  <span className="num" aria-hidden="true">{i + 1}</span>
                  <div>
                    <h3>{st.title}</h3>
                    <p>{st.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <ExplodedSafe captions={s.how.captions} alt={s.how.imageAlt} />
        </section>

        <section id="price" className="section" aria-labelledby="price-title">
          <div className="card price">
            <div>
              <h2 id="price-title" className="section-title">{s.price.title}</h2>
              <p className="price-big">{s.price.big}</p>
              <p className="lede">{s.price.lede}</p>
              <p className="soft price-note">{s.price.pesos}</p>
            </div>
            <ul className="checks">
              {s.price.items.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </section>

        <Tour lang={lang} />
      </main>
      <footer className="footer">
        <p>
          {s.footer.text}{" "}
          <a href="https://github.com/maxi95bahiablanca-hue/Kaja" target="_blank" rel="noreferrer">{s.footer.source}</a>
        </p>
      </footer>
    </>
  );
}
