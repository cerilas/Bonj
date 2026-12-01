import { BrandLogo } from "../components/BrandLogo";
import { InstagramIcon } from "../components/InstagramIcon";
import "./coming-soon.css";

const instagramUrl = "https://www.instagram.com/bonjcakestory/";

export function MenuComingSoon() {
  return (
    <main className="cs-screen" aria-labelledby="cs-title">
      <div className="cs-orb cs-orb-a" aria-hidden="true" />
      <div className="cs-orb cs-orb-b" aria-hidden="true" />
      <div className="cs-orb cs-orb-c" aria-hidden="true" />
      <div className="cs-grain" aria-hidden="true" />

      <div className="cs-frame">
        <div className="cs-mark" aria-hidden="true">
          <span className="cs-ring cs-ring-outer" />
          <span className="cs-ring cs-ring-inner" />
          <BrandLogo className="cs-logo bonj-brand-logo--light" alt="" priority />
        </div>

        <span className="cs-chip">
          <i aria-hidden="true" />
          DİJİTAL MENÜ / HAZIRLANIYOR
        </span>

        <h1 id="cs-title">
          Yakında
          <br />
          <em>sizinle.</em>
        </h1>

        <p className="cs-lead">
          Dijital menümüzü sizin için özenle hazırlıyoruz.
          <br />
          Çok yakında bu QR kodla tüm lezzetlerimize buradan ulaşabileceksiniz.
        </p>

        <div className="cs-divider" aria-hidden="true">
          <span />
          <b>✦</b>
          <span />
        </div>

        <p className="cs-note">
          Bu arada servis için ekibimize hemen sorabilirsiniz;
          <br />
          size günün lezzetlerini memnuniyetle anlatırız.
        </p>

        <a className="cs-link" href={instagramUrl} target="_blank" rel="noreferrer">
          <InstagramIcon />
          <span>@bonjcakestory</span>
        </a>
      </div>

      <footer className="cs-footer">
        <span>BONJ CAKE STORY</span>
        <i aria-hidden="true" />
        <span>GAZİANTEP</span>
      </footer>
    </main>
  );
}
