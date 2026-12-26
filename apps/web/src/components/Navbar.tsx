import { Menu, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { landingContent } from "../content/landing";
import { useScrolled } from "../hooks/useScrolled";
import { ActionLink } from "./ui/button";

export function Navbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const scrolled = useScrolled();
  const closeMenu = () => setMenuOpen(false);

  return (
    <header className={`site-header${scrolled ? " site-header--scrolled" : ""}`}>
      <div className="nav-wrap">
        <Link
          className="brand"
          to="/"
          aria-label={`${landingContent.brand} home`}
          onClick={closeMenu}
        >
          <img src="/logo.svg" width="42" height="42" alt="" />
          <span>{landingContent.brand}</span>
        </Link>
        <button
          className="menu-toggle"
          type="button"
          aria-label={menuOpen ? landingContent.navLabels.close : landingContent.navLabels.open}
          aria-expanded={menuOpen}
          aria-controls="primary-navigation"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </button>
        <nav id="primary-navigation" className={`main-nav${menuOpen ? " main-nav--open" : ""}`}>
          <div className="nav-links">
            {landingContent.nav.map((item) => (
              <a key={item.href} href={item.href} onClick={closeMenu}>
                {item.label}
              </a>
            ))}
          </div>
          <div className="nav-actions">
            <ActionLink to="/login" variant="ghost" className="nav-login" onClick={closeMenu}>
              {landingContent.loginLabel}
            </ActionLink>
            <ActionLink to="/signup" className="nav-signup" onClick={closeMenu}>
              {landingContent.signupLabel}
            </ActionLink>
          </div>
        </nav>
      </div>
    </header>
  );
}
