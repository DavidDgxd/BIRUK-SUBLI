import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import SiteFooter from '../components/SiteFooter.jsx';
import Icon from '../components/Icon.jsx';
import { TERMS_UPDATED_LABEL, TERMS_VERSION } from '../lib/terms.js';

/* Public terms and handling rules (US-39). Mounted at /terms. */
export default function Terms() {
  const headingRef = useRef(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <div className="shell">
        <SiteHeader />
        <main id="main" className="terms-page">
          <Link className="back-link" to="/">
            <Icon name="arrow_back" />
            Back to search
          </Link>

          <div className="page-head">
            <h1 tabIndex={-1} ref={headingRef}>
              Terms and handling rules
            </h1>
            <p className="terms__meta">
              Version {TERMS_VERSION} · Last updated {TERMS_UPDATED_LABEL}
            </p>
            <p className="lead">
              These terms explain what happens to an item you turn in at a
              participating office, and to the information you give us.
            </p>
          </div>

          <article className="terms">
            <section className="terms__section">
              <h2>What we collect</h2>
              <p>
                When an item is logged, the office that receives it records:
              </p>
              <ul>
                <li>the item&rsquo;s name, description, category and photos;</li>
                <li>where it is stored and when it was received;</li>
                <li>
                  the finder&rsquo;s name and contact details, if they give
                  them;
                </li>
                <li>for cash, the amount and the finder&rsquo;s details;</li>
                <li>
                  the name of the staff member who received or released the
                  item, and the version of these terms that was accepted.
                </li>
              </ul>
            </section>

            <section className="terms__section">
              <h2>Who can see it</h2>
              <p>
                Staff at the office that holds the item can see the full record,
                including the private verification notes used to confirm an
                owner&rsquo;s claim.
              </p>
              <p>
                The public listing shows only the item&rsquo;s name, category,
                photos and the office holding it. It never shows the
                verification notes, the finder&rsquo;s contact details, or the
                ID reference used at release.
              </p>
            </section>

            <section className="terms__section">
              <h2>How long we keep it</h2>
              <p>
                Under Office Circular D_SEC No. 05, s. 2025, counters hold
                general items for 30 days and valuables such as electronics and
                wallets for 90 days. After the holding period, unclaimed items
                are donated, recycled or disposed of. Government IDs and other
                sensitive items are returned to the issuing authority, and
                perishables are disposed of right away. Staff apply these
                periods at the counter.
              </p>
              <p>
                An item&rsquo;s record is kept while the item is in custody and
                for as long as the University&rsquo;s records rules require
                after it is released, transferred or disposed of. Finder contact
                details are used only to process a claim or a cash reward, and
                they are not published.
              </p>
            </section>

            <section className="terms__section">
              <h2>Cash</h2>
              <p>
                There is no minimum cash amount. Staff record the exact amount
                at intake, and ₱1,000 or more is flagged as high value
                automatically.
              </p>
              <p>
                Unclaimed cash goes to the finder six months after the date it
                was received (Civil Code, Art. 719). Before six months have
                passed, the owner can claim it subject to the one-tenth (1/10)
                finder reward (Civil Code, Art. 720).
              </p>
            </section>

            <section className="terms__section">
              <h2>How items are handled and released</h2>
              <ul>
                <li>
                  Staff log the item at the counter and store it at the office
                  that received it.
                </li>
                <li>
                  To collect an item, the owner, or someone authorised by them,
                  must describe it and show a valid ID. Staff record the
                  claimant&rsquo;s name and the last four characters of the ID
                  reference.
                </li>
                <li>
                  Some items can only be released to the owner in person at the
                  counter.
                </li>
                <li>
                  Items that are not claimed may be transferred to another
                  office or donated, recycled or disposed of following
                  University rules.
                </li>
                <li>Cash is handled under the rules above.</li>
              </ul>
            </section>

            <section className="terms__section">
              <h2>If these terms change</h2>
              <p>
                We may update these terms. The version and last-updated date at
                the top of this page change, and a new intake records the
                version the officer accepted.
              </p>
            </section>

            <section className="terms__section">
              <h2>Questions</h2>
              <p>
                Ask at the office that holds the item, or see the{' '}
                <Link to="/offices">office directory</Link> for counter hours
                and contact details.
              </p>
            </section>
          </article>
        </main>
        <SiteFooter />
      </div>
    </>
  );
}
