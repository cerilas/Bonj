"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandLogo } from "./BrandLogo";
import { InstagramIcon } from "./InstagramIcon";
import { UiIcon } from "./UiIcon";

const mapsUrl = "https://maps.app.goo.gl/zGng6AQrbFTsMjuQ7";

const mapsEmbedUrl =
  "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3183.7!2d37.3215849!3d37.0568173!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x1531e5eae4d63fa7%3A0xe6278ba63ac6e8b3!2sBonj%20-%20Bahar%20%C3%87olak!5e0!3m2!1str!2str!4v1734550000000!5m2!1str!2str";

const instagramUrl = "https://www.instagram.com/bonjcakestory/";

const menuLinks = [
  ["Menü", "/#menu"],
  ["Brunch", "/#brunch"],
  ["Catering", "/catering"],
  ["Hikâyemiz", "/#hikaye"],
  ["Mekân", "/#mekan"],
  ["İletişim", "/iletisim"],
  ["Sepet", "/sepet"],
] as const;

const legalLinks = [
  ["Gizlilik Politikası", "/yasal/gizlilik-politikasi"],
  ["KVKK Aydınlatma Metni", "/yasal/kvkk-aydinlatma-metni"],
  ["Üyelik ve Kullanıcı Sözleşmesi", "/yasal/uyelik-ve-kullanici-sozlesmesi"],
  ["Mesafeli Satış Sözleşmesi", "/yasal/mesafeli-satis-sozlesmesi"],
  ["Ön Bilgilendirme Formu", "/yasal/on-bilgilendirme-formu"],
  ["İptal ve İade Politikası", "/yasal/iptal-ve-iade-politikasi"],
  ["Teslimat Koşulları", "/yasal/teslimat-kosullari"],
  ["Personel Kullanım Sözleşmesi", "/yasal/personel-kullanim-sozlesmesi"],
  ["Personel KVKK Aydınlatma Metni", "/yasal/personel-kvkk-aydinlatma-metni"],
  ["Çerez Politikası", "/yasal/cerez-politikasi"],
] as const;

const discoveryLinks = [
  "Gaziantep San Sebastian",
  "Gaziantep San Sebastian Cheesecake",
  "Gaziantep San Sebastian Sipariş",
  "Gaziantep Cheesecake",
  "Gaziantep Cheesecake Sipariş",
  "Gaziantep Lotus Cheesecake",
  "Gaziantep Frambuaz Cheesecake",
  "Gaziantep Antep Fıstıklı Cheesecake",
  "Gaziantep Kafe",
  "Gaziantep Kafeler",
  "Şehitkamil Kafe",
  "Gaziantep Kahvaltı",
  "Gaziantep Kahvaltı Mekanları",
  "Şehitkamil Kahvaltı",
  "Gaziantep Brunch",
  "Şehitkamil Brunch",
  "Gaziantep Kruvasan",
  "Gaziantep Avokadolu Kruvasan",
  "Gaziantep Kahve",
  "Gaziantep Kahveci",
  "Gaziantep Üçüncü Nesil Kahve",
  "Gaziantep Espresso",
  "Gaziantep Latte",
  "Gaziantep Filtre Kahve",
  "Gaziantep Soğuk Kahve",
  "Gaziantep Cold Brew",
  "Gaziantep Iced Latte",
  "Gaziantep Matcha Latte",
  "Gaziantep Tatlı",
  "Gaziantep Tatlıcı",
  "Gaziantep Pasta",
  "Gaziantep Limonata",
  "Gaziantep Catering",
  "Gaziantep Catering Firması",
  "Gaziantep Kurumsal Catering",
  "Gaziantep Etkinlik Catering",
  "Gaziantep Kurumsal İkram",
  "Gaziantep Doğum Günü Pastası",
  "Gaziantep Özel Gün Pastası",
  "Gaziantep Butik Pasta",
] as const;

export function PublicFooter() {
  const pathname = usePathname();

  if (pathname.startsWith("/admin") || pathname.startsWith("/garson") || pathname.startsWith("/musteri-ekrani")) return null;

  const isAuthOrPortal = pathname === "/giris" || pathname === "/hesabim";

  return (
    <>
      {!isAuthOrPortal && (
        <section className="public-location" aria-labelledby="public-location-title">
        <div className="public-location-heading">
          <div>
            <span>bonj / GAZİANTEP</span>
            <h2 id="public-location-title">Bizi bul.</h2>
          </div>
          <div className="public-location-address">
            <p><strong>Bonj - Bahar Çolak</strong><br />15 Temmuz, 148045 Nolu Sokak No:19<br />27000 Şehitkamil/Gaziantep</p>
            <a href={mapsUrl} target="_blank" rel="noreferrer">Yol tarifi al <i aria-hidden="true"><UiIcon name="arrow-up-right" /></i></a>
          </div>
        </div>

        <div className="public-location-map">
          <iframe
            src={mapsEmbedUrl}
            title="Bonj - Bahar Çolak Google Maps konumu"
            allowFullScreen
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      </section>
      )}

      <footer className="public-site-footer">
      <div className="public-footer-top">
        <section className="public-footer-brand" aria-label="Bonj Cake Story">
          <Link href="/" aria-label="Bonj Cake Story ana sayfa"><BrandLogo className="public-footer-logo" alt="" /></Link>
          <p>Gaziantep’te cheesecake, güçlü kahve, gün boyu brunch ve özenli tatlı ritüelleri.</p>
          <a className="public-footer-address" href={mapsUrl} target="_blank" rel="noreferrer">
            Bonj - Bahar Çolak · 15 Temmuz, 148045 Nolu Sokak No:19, 27000 Şehitkamil/Gaziantep <i aria-hidden="true"><UiIcon name="arrow-up-right" /></i>
          </a>
          <a className="public-footer-phone" href="tel:+9050764477985">0507 644 79 85</a>
          <a className="public-footer-instagram" href={instagramUrl} target="_blank" rel="noreferrer" aria-label="Bonj Cake Story Instagram hesabı">
            <InstagramIcon /><span>@bonjcakestory</span><i aria-hidden="true"><UiIcon name="arrow-up-right" /></i>
          </a>
        </section>

        <nav className="public-footer-column" aria-label="Bonj sayfaları">
          <h2>Keşfet</h2>
          {menuLinks.map(([label, href]) => <Link href={href} key={label}>{label}</Link>)}
        </nav>

        <nav className="public-footer-column" aria-label="Yasal metinler">
          <h2>Yasal Metinler</h2>
          {legalLinks.map(([label, href]) => <Link href={href} key={label}>{label}</Link>)}
        </nav>

        <section className="public-footer-column public-footer-contact">
          <h2>İletişim</h2>
          <Link href="/iletisim">İş birlikleri</Link>
          <Link href="/catering">Catering talebi</Link>
          <Link href="/iletisim">Soru ve cevap</Link>
          <Link href="/iletisim">Öneri ve şikâyet</Link>
          <a href={mapsUrl} target="_blank" rel="noreferrer">Yol tarifi <UiIcon name="arrow-up-right" /></a>
          <a href="tel:+9050764477985">Hemen ara</a>
          <a href={instagramUrl} target="_blank" rel="noreferrer">Instagram <UiIcon name="arrow-up-right" /></a>
        </section>
      </div>

      <section className="public-footer-discovery" aria-labelledby="footer-discovery-title">
        <div>
          <span>GAZİANTEP / KEŞFET</span>
          <h2 id="footer-discovery-title">Aradığın tat, Bonj’da.</h2>
        </div>
        <nav aria-label="Gaziantep ürün ve hizmet aramaları">
          {discoveryLinks.map((label) => (
            <Link href={label.includes("Catering") || label.includes("Kurumsal İkram") ? "/catering" : "/menu"} key={label}>{label}</Link>
          ))}
        </nav>
      </section>

      <div className="public-footer-bottom">
        <span>© {new Date().getFullYear()} Bonj Cake Story. Tüm hakları saklıdır.</span>
        <div><a href={instagramUrl} target="_blank" rel="noreferrer"><InstagramIcon /> @bonjcakestory</a><Link href="/menu">Dijital menü <UiIcon name="arrow-up-right" /></Link></div>
      </div>
      </footer>
    </>
  );
}
