import Image from "next/image";
import { Link2, UserRoundPlus, WalletCards } from "lucide-react";
import logo from "../assets/logo.png";
import { landingContent } from "../content/landing";
import { Reveal } from "./ui/Section";

const flowIcons = [UserRoundPlus, Link2, WalletCards];

export function Affiliate() {
  const { affiliate } = landingContent;
  return (
    <section
      id="affiliate"
      className="section-shell section-block"
      aria-labelledby="affiliate-title"
    >
      <Reveal className="affiliate-panel">
        <div className="affiliate-copy">
          <p className="eyebrow">{affiliate.eyebrow}</p>
          <h2 id="affiliate-title">{affiliate.title}</h2>
          <p className="affiliate-description">{affiliate.description}</p>
          <ol className="affiliate-flow">
            {affiliate.flow.map((step, index) => {
              const Icon = flowIcons[index];
              return (
                <li key={step}>
                  <span>
                    <Icon size={18} aria-hidden="true" />
                  </span>
                  <p>{step}</p>
                </li>
              );
            })}
          </ol>
          <div className="eligibility-note">
            <h3>{affiliate.eligibilityTitle}</h3>
            <p>{affiliate.eligibility}</p>
          </div>
        </div>
        <div className="affiliate-details">
          <Image
            src={logo}
            alt="Learn 2 Trades logo"
            fill
            sizes="(max-width: 767px) 100vw, 50vw"
            className="affiliate-logo"
          />
        </div>
      </Reveal>
    </section>
  );
}
