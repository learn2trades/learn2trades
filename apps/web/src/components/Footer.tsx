import Image from "next/image";
import { BriefcaseBusiness, Camera, Play } from "lucide-react";
import { Link } from "react-router-dom";
import logo from "../assets/logo.png";
import { landingContent } from "../content/landing";

const socialIcons = {
  Instagram: Camera,
  YouTube: Play,
  LinkedIn: BriefcaseBusiness,
};
const copyrightYear = new Date().getFullYear();

export function Footer() {
  const { footer } = landingContent;
  return (
    <footer className="site-footer">
      <div className="section-shell">
        <div className="footer-main">
          <div className="footer-brand">
            <Link className="brand" to="/" aria-label={`${landingContent.brand} home`}>
              <img src="/logo.svg" width="42" height="42" alt="" />
              <span>{landingContent.brand}</span>
            </Link>
            <p>{footer.description}</p>
            <div className="social-links">
              {footer.socialLabels.map((label) => {
                const Icon = socialIcons[label];
                return (
                  <a href="#" key={label} aria-label={label}>
                    <Icon size={18} aria-hidden="true" />
                  </a>
                );
              })}
            </div>
          </div>
          <div className="footer-logo">
            <Image
              src={logo}
              alt={`${landingContent.brand} logo`}
              fill
              sizes="(max-width: 767px) 100vw, 50vw"
              className="footer-logo__image"
              loading="eager"
            />
          </div>
        </div>
        <p className="footer-disclaimer">{footer.disclaimer}</p>
        <div className="footer-bottom">
          <p>
            © {copyrightYear} {landingContent.brand}. {footer.copyright}
          </p>
          <a href={`https://${landingContent.website}`} target="_blank" rel="noreferrer">
            {landingContent.website}
          </a>
        </div>
      </div>
    </footer>
  );
}
