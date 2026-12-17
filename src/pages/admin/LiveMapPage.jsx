import { lazy, Suspense, useState } from "react";
import { Navigate } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faMapLocationDot, faSpinner } from "@fortawesome/free-solid-svg-icons";
import AdminSidebarLayout from "../../components/layout/AdminSidebarLayout";
import StaffSidebarLayout from "../../components/layout/StaffSidebarLayout";
import { useAuth } from "../../hooks/useAuth";
import { getViewerSchemeScope } from "../../utils/schemes";
import { USER_ROLES } from "../../utils/constants";

// Leaflet is only needed on this page — keep it out of the main bundle.
const ResponderMap = lazy(() => import("../../components/admin/ResponderMap"));

// Shared by admin and internal staff.
const LiveMapPage = () => {
  const { userProfile, role } = useAuth();
  const [count, setCount] = useState(0);
  const isStaff = role === USER_ROLES.STAFF;
  const Layout = isStaff ? StaffSidebarLayout : AdminSidebarLayout;

  // The map shows M3 operators: only staff with M3 access (never demo accounts).
  if (isStaff && !getViewerSchemeScope(userProfile).includes("M3")) {
    return <Navigate to="/unauthorized" replace />;
  }

  return (
    <Layout>
      <div className="rounded-xl bg-white p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-2">
          <FontAwesomeIcon icon={faMapLocationDot} className="text-teal-500" />
          <h2 className="text-lg font-semibold text-gray-800">
            Operators En Route (M3)
          </h2>
          <span className="ml-auto rounded-full bg-teal-50 px-3 py-1 text-sm font-medium text-teal-600">
            {count} sharing location
          </span>
        </div>
        <Suspense
          fallback={
            <div className="flex h-96 items-center justify-center sm:h-144">
              <FontAwesomeIcon icon={faSpinner} spin className="text-teal-500" />
            </div>
          }
        >
          <ResponderMap onCount={setCount} />
        </Suspense>
      </div>
    </Layout>
  );
};

export default LiveMapPage;
