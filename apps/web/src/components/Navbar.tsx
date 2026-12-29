import { Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { landingContent } from "../content/landing";
import { useScrolled } from "../hooks/useScrolled";
import { ActionLink } from "./ui/button";
import { fetchSession } from "../site-pages/AccountPages";

export function Navbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [memberUserId, setMemberUserId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState("");
  const scrolled = useScrolled();
  const location = useLocation();
  const closeMenu = () => setMenuOpen(false);

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then((session) => {
        if (!active) return;
        setSessionError("");
        setMemberUserId(session?.role === "member" ? session.loginId : null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setMemberUserId(null);
        setSessionError(
          error instanceof Error ? error.message : "Unable to load the member User ID",
        );
      });
    return () => {
      active = false;
    };
  }, [location.key]);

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
          {memberUserId ? (
            <span className="brand-user-id" aria-label={`User ID ${memberUserId}`}>
              {memberUserId}
            </span>
          ) : null}
          {sessionError ? (
            <span className="brand-user-id" role="status">
              User ID unavailable
            </span>
          ) : null}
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
