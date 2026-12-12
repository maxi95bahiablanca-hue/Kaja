// The site: what Kaja is, for whom, how it is used and what it costs. Nothing
// technical here: that lives in the repository, linked from the footer.
import { type Lang, T, useLang } from "./i18n";

const REPO = "https://github.com/maxi95bahiablanca-hue/Kaja";
const APP = "/app.html";

function Logo() {
  return (
    <svg viewBox="0 0 64 64" width="28" height="28" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#15161A" />
      <rect x="14" y="18" width="36" height="30" rx="5" fill="none" stroke="#FFFFFF" strokeWidth="4" />
      <circle cx="32" cy="33" r="6" fill="#0E8F61" stroke="#FFFFFF" strokeWidth="3" />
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

/**
 * A phone-sized picture with a fixed box, so the page never jumps while it
 * loads. Today a real capture of the app; tomorrow any image of that size.
 */
function Phone({ src, alt, eager }: { src: string; alt: string; eager?: boolean }) {
  return (
    <figure className="phone">
      <img src={src} alt={alt} width={300} height={649} loading={eager ? "eager" : "lazy"} decoding="async" />
    </figure>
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
          <a className="button small primary" href={APP}>{s.nav.enter}</a>
        </nav>
      </header>
      <main id="top">
        <section className="hero">
          <div className="hero-text">
            <h1>{s.hero.title}</h1>
            <p className="lede">{s.hero.lede}</p>
            <div className="row">
              <a className="button primary large" href={APP}>{s.hero.cta}</a>
              <a className="button secondary large" href="#video">{s.hero.secondary}</a>
            </div>
            <p className="trust">{s.hero.trust}</p>
          </div>
          <Phone src="/shots/owner.webp" alt={s.hero.shotAlt} eager />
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
            <p className="soon">{s.how.soon}</p>
          </div>
          <div className="phones">
            <Phone src="/shots/manager.webp" alt={s.how.managerAlt} />
            <Phone src="/shots/pay.webp" alt={s.how.payAlt} />
          </div>
        </section>

        <section id="video" className="section" aria-labelledby="video-title">
          <h2 id="video-title" className="section-title">{s.video.title}</h2>
          <div className="video-slot" role="img" aria-label={s.video.soon}>
            <span>{s.video.soon}</span>
          </div>
        </section>

        <section id="price" className="section" aria-labelledby="price-title">
          <div className="card price">
            <div>
              <h2 id="price-title" className="section-title">{s.price.title}</h2>
              <p className="price-big">{s.price.big}</p>
              <p className="lede">{s.price.lede}</p>
            </div>
            <ul className="checks">
              {s.price.items.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="section final" aria-labelledby="final-title">
          <h2 id="final-title" className="section-title">{s.final.title}</h2>
          <p className="lede">{s.final.text}</p>
          <a className="button primary large" href={APP}>{s.final.cta}</a>
        </section>
      </main>
      <footer className="footer">
        <p>
          {s.footer.text}{" "}
          <a href={REPO} target="_blank" rel="noreferrer">{s.footer.dev}</a>
        </p>
      </footer>
    </>
  );
}
