import { Route, Routes } from 'react-router-dom';
import Landing from './pages/Landing.jsx';
import SearchResults from './pages/SearchResults.jsx';
import ReportLost from './pages/ReportLost.jsx';
import ReportFound from './pages/ReportFound.jsx';
import CloseLostReport from './pages/CloseLostReport.jsx';
import StaffIntake from './pages/StaffIntake.jsx';
import StaffItems from './pages/StaffItems.jsx';
import StaffLogin from './pages/StaffLogin.jsx';
import AdminOffices from './pages/AdminOffices.jsx';
import AdminLoginHistory from './pages/AdminLoginHistory.jsx';
import AdminSynonyms from './pages/AdminSynonyms.jsx';
import AdminUsageReport from './pages/AdminUsageReport.jsx';
import ItemDetails from './pages/ItemDetails.jsx';
import Offices from './pages/Offices.jsx';
import Terms from './pages/Terms.jsx';
import RoutePlaceholder from './pages/RoutePlaceholder.jsx';

/*
 * Route table. "/", "/search", "/report/lost", "/report/found",
 * "/close-report", "/offices", "/terms", "/staff/login", "/staff/intake",
 * "/staff/items", "/admin/offices", "/admin/login-history",
 * "/admin/usage-report" and "/items/:id" are built.
 * The remaining paths are linked from the landing page and render a placeholder
 * until their features land.
 */
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/search" element={<SearchResults />} />
      <Route path="/browse" element={<SearchResults browse />} />
      <Route path="/items/:id" element={<ItemDetails />} />
      <Route path="/report/lost" element={<ReportLost />} />
      <Route path="/report/found" element={<ReportFound />} />
      <Route path="/close-report" element={<CloseLostReport />} />
      <Route path="/offices" element={<Offices />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/staff/intake" element={<StaffIntake />} />
      <Route path="/staff/items" element={<StaffItems />} />
      <Route path="/admin/offices" element={<AdminOffices />} />
      <Route path="/admin/login-history" element={<AdminLoginHistory />} />
      <Route path="/admin/synonyms" element={<AdminSynonyms />} />
      <Route path="/admin/usage-report" element={<AdminUsageReport />} />
      <Route path="/staff/login" element={<StaffLogin />} />
      <Route
        path="*"
        element={
          <RoutePlaceholder
            title="Page not found"
            message="We couldn't find that page. Head back to the search to look for an item."
          />
        }
      />
    </Routes>
  );
}
