import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import SiteFooter from '../components/SiteFooter.jsx';
import StaffGate from '../components/StaffGate.jsx';
import StaffBar from '../components/StaffBar.jsx';
import UsageReportPanel from '../components/UsageReportPanel.jsx';
import Icon from '../components/Icon.jsx';

/*
 * Central admin: usage report (US-30).
 *
 * Per-office counts of items logged, released to owner, paid to finder and
 * held now, with CSV and PDF exports. get_usage_report re-checks the
 * central-admin role; StaffGate only decides what to draw.
 */
export default function AdminUsageReport() {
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
        <main id="main" className="admin-page">
          <Link className="back-link" to="/admin/offices">
            <Icon name="arrow_back" />
            Back to offices
          </Link>

          <div className="page-head">
            <h1 tabIndex={-1} ref={headingRef}>
              Usage report
            </h1>
            <p className="lead">
              Items logged, released to their owner, paid to the finder and
              held now, per office, for any date range. The report and its
              exports hold counts only: no claimant, finder or ID details.
            </p>
          </div>

          <StaffGate
            title="Admin sign-in required"
            message="The usage report is only available to the central admin."
            deniedTitle="Central admin only"
            deniedMessage="This report covers every office, so only the central admin can run it. Your office login still works on the counter pages."
            requireAdmin
            from="/admin/usage-report"
          >
            <>
              <StaffBar icon="admin_panel_settings" label="Central admin" />

              <section aria-label="Usage report">
                <UsageReportPanel />
              </section>
            </>
          </StaffGate>
        </main>
        <SiteFooter />
      </div>
    </>
  );
}
