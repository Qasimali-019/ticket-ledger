import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useNavigationType } from 'react-router-dom';
import HomeHeader from '../home/HomeHeader';
import SiteFooter from '../home/SiteFooter';
import AccountHero from './AccountHero';
import { initAccountMotion, refreshAccountMotion } from './accountMotion';
import '../home/home.css';
import './account.css';

// Dialogs render here: above the header and every stacked section, but still inside the themed root
const PortalContext = createContext(null);

/** Renders page dialogs into the shell's top layer (see PortalContext). */
export function AccountPortal({ children }) {
  const el = useContext(PortalContext);
  return el ? createPortal(<div className="tl-acct-skin">{children}</div>, el) : null;
}

/**
 * Shared layout for the customer account pages, in the homepage theme: fixed header and menu, a pinned
 * intro whose photo settles into a frame while scrolling, then content sections that each slide up over
 * the one before (see stackSections), and the site footer.
 *
 * `children` should be <AccountSection> elements. `contentKey` changes whenever the page's content changes
 * height (data loaded, filter switched) so the scroll scenes are re-measured and new cards revealed.
 * `nav` replaces the customer account links in the top bar (pass [] for none). `className` scopes one page's own
 * look, `tagline` is a bold line under the title, `heroArt` is decoration over the hero photo, and a stat may carry an `icon`.
 */
export default function AccountShell({ eyebrow, title, tagline, intro, image, stats = [], actions, contentKey, nav, className = '', heroArt, scrollScenes = true, children }) {
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const rootRef = useRef(null);
  const pageRef = useRef(null);
  const [portalEl, setPortalEl] = useState(null);

  useLayoutEffect(() => {
    const mm = initAccountMotion(rootRef.current, { scenes: scrollScenes });
    return () => mm.revert();
  }, [scrollScenes]);

  // A fresh visit starts at the top of the intro; back/forward keep the browser's restored position
  useEffect(() => {
    if (navigationType !== 'POP') window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => refreshAccountMotion(rootRef.current));
    return () => cancelAnimationFrame(frame);
  }, [contentKey]);

  return (
    <PortalContext.Provider value={portalEl}>
    <div ref={rootRef} className={`tl-home tl-acct ${className}`.trim()}>
      <HomeHeader pageRef={pageRef} onCategories={() => navigate('/events')} />

      <div ref={pageRef}>
        <AccountHero eyebrow={eyebrow} title={title} tagline={tagline} intro={intro} image={image} heroArt={heroArt} stats={stats} actions={actions} nav={nav} />

        {children}

        <SiteFooter />
      </div>
      <div ref={setPortalEl} className="tl-acct-layer" />
    </div>
    </PortalContext.Provider>
  );
}

/**
 * One stacked content section. `tone="light"` switches the header logo to its dark version while the
 * section is under it. Interactive content inside is never transformed (dialogs stay anchored).
 */
export function AccountSection({ id, kicker, title, aside, tone = 'dark', className = '', children }) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section
      id={id}
      className={`tl-acct-section tl-acct-section--${tone} ${className}`}
      aria-labelledby={headingId}
      data-acct-section
      {...(tone === 'light' ? { 'data-header-light': '' } : {})}
    >
      {(kicker || title || aside) && (
        <div className="tl-acct-section-head" data-acct-head>
          <div>
            {kicker && <p className="tl-eyebrow">{kicker}</p>}
            {title && <h2 id={headingId} className="tl-acct-section-title">{title}</h2>}
          </div>
          {aside && <div className="tl-acct-section-aside">{aside}</div>}
        </div>
      )}
      <div className="tl-acct-skin">{children}</div>
      <div className="tl-cover-shade" aria-hidden="true" />
    </section>
  );
}
