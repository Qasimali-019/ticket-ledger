import React from 'react';
import AccountNav from './AccountNav';

const hideBroken = (e) => e.currentTarget.classList.add('is-broken');

/**
 * First screen of the account pages (AccountShell) and of Fan Resale: photo, top bar, title, intro, actions and counts.
 * Its look comes from account.css, or accountStage.css under .tl-acct--stage.
 */
export default function AccountHero({ eyebrow, title, tagline, intro, image, heroArt, stats = [], actions, nav }) {
  return (
    <section className="tl-acct-hero-track" aria-labelledby="tl-acct-title">
      <div className="tl-acct-hero-stage">
        <div className="tl-acct-hero-media" aria-hidden="true">
          <img src={image} alt="" fetchpriority="high" onError={hideBroken} />
          <div className="tl-acct-hero-shade" />
          <div className="tl-acct-hero-dim" />
        </div>
        {heroArt}

        <div className="tl-acct-hero-content">
          <div className="tl-acct-hero-copy">
            {eyebrow && <p className="tl-eyebrow">{eyebrow}</p>}
            <h1 id="tl-acct-title" className="tl-acct-title">
              {title.map((line, i) => (
                <span key={i} className="tl-acct-title-line">
                  {line}
                  {i === title.length - 1 && <span className="tl-acct-accent">.</span>}
                </span>
              ))}
            </h1>
            {tagline && <p className="tl-stage-tagline">{tagline}</p>}
            {intro && <p className="tl-acct-intro">{intro}</p>}
            {actions && <div className="tl-acct-actions">{actions}</div>}
          </div>

          {stats.length > 0 && (
            <dl className="tl-acct-stats">
              {stats.map((s) => (
                <div key={s.label} className="tl-acct-stat">
                  {s.icon && <s.icon aria-hidden="true" />}
                  <dd>{s.value}</dd>
                  <dt>{s.label}</dt>
                </div>
              ))}
            </dl>
          )}
        </div>

        <AccountNav links={nav} />
        <div className="tl-acct-hero-progress" aria-hidden="true" />
        <div className="tl-cover-shade" aria-hidden="true" />
      </div>
    </section>
  );
}
