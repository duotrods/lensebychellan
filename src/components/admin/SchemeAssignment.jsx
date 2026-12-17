import { useState, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "react-hot-toast";
import { firestoreService } from "../../services/firestoreService";
import { useAuth } from "../../hooks/useAuth";
import { SCHEMES, THIRD_PARTY_SCHEMES } from "../../utils/schemes";
import StaffSchemeAssignment from "./lenseAssist/StaffSchemeAssignment";
import LogoutConfirmModal from "../layout/LogoutConfirmModal";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faBuilding,
  faPlus,
  faTrashCan,
  faRotateRight,
  faUser,
  faBoxArchive,
  faBoxOpen,
  faChevronLeft,
  faChevronRight,
  faTowerBroadcast,
  faVideoSlash,
  faTableCellsLarge,
  faUsers,
  faIdBadge,
} from "@fortawesome/free-solid-svg-icons";

const ROLE_CONFIG = {
  client: { label: "Client", color: "teal", icon: faUser },
  liveoperator: { label: "Live Operator", color: "blue", icon: faTowerBroadcast },
  cctvfaultoperator: { label: "CCTV Operator", color: "pink", icon: faVideoSlash },
};

const SchemeAssignment = () => {
  const { userProfile } = useAuth();
  const [activeTab, setActiveTab] = useState("assignments");

  // --- Client Assignments tab state ---
  const [roleFilter, setRoleFilter] = useState("client");
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);
  const [formData, setFormData] = useState({ schemeId: "", schemeName: "" });
  const [currentPage, setCurrentPage] = useState(1);
  const [actionLoading, setActionLoading] = useState(false);
  const [pendingRemove, setPendingRemove] = useState(null); // { user, schemeId }
  const [pendingArchive, setPendingArchive] = useState(null); // user to archive or unarchive
  const usersPerPage = 10;

  // Cursor for each page, per role: cursorsRef.current[role][i] is the lastDoc
  // needed to fetch page i + 1. cursorsRef.current[role][0] is always null.
  const cursorsRef = useRef({});

  const usersQuery = useQuery({
    queryKey: ["schemeAssignmentUsers", roleFilter, currentPage],
    queryFn: () => {
      cursorsRef.current[roleFilter] ??= [null];
      const cursor = cursorsRef.current[roleFilter][currentPage - 1] ?? null;
      return firestoreService.getAllUsersPaginated(usersPerPage, cursor, roleFilter);
    },
  });

  useEffect(() => {
    if (usersQuery.data?.lastDoc) {
      cursorsRef.current[roleFilter] ??= [null];
      cursorsRef.current[roleFilter][currentPage] = usersQuery.data.lastDoc;
    }
  }, [usersQuery.data, roleFilter, currentPage]);

  useEffect(() => {
    if (usersQuery.isError) {
      console.error("Failed to load users:", usersQuery.error);
      toast.error("Failed to load users");
    }
  }, [usersQuery.isError, usersQuery.error]);

  const countsQuery = useQuery({
    queryKey: ["userCounts"],
    queryFn: () => firestoreService.getUsersCountByRole(),
  });

  const users = usersQuery.data?.users ?? [];
  const hasMore = usersQuery.data?.hasMore ?? false;
  const loading = usersQuery.isFetching || countsQuery.isFetching;
  const totalCount = countsQuery.data?.[roleFilter] ?? 0;

  const handleRoleFilterChange = (role) => {
    setRoleFilter(role);
    setCurrentPage(1);
  };

  // --- Scheme Overview tab: lazy — only fetched once the tab is opened ---
  const overviewQuery = useQuery({
    queryKey: ["schemeOverviewUsers"],
    queryFn: async () => {
      const [clientResult, liveOpResult, cctvOpResult,
             tpOpResult, tpClientResult, tpLiveOpResult, tpCCTVOpResult] = await Promise.all([
        firestoreService.getAllUsersPaginated(100, null, "client"),
        firestoreService.getAllUsersPaginated(100, null, "liveoperator"),
        firestoreService.getAllUsersPaginated(100, null, "cctvfaultoperator"),
        firestoreService.getAllUsersPaginated(100, null, "thirdpartystaff"),
        firestoreService.getAllUsersPaginated(100, null, "thirdpartyclient"),
        firestoreService.getAllUsersPaginated(100, null, "thirdpartyliveoperator"),
        firestoreService.getAllUsersPaginated(100, null, "thirdpartycctvoperator"),
      ]);
      return [
        ...clientResult.users,
        ...liveOpResult.users,
        ...cctvOpResult.users,
        ...tpOpResult.users,
        ...tpClientResult.users,
        ...tpLiveOpResult.users,
        ...tpCCTVOpResult.users,
      ];
    },
    enabled: activeTab === "overview",
  });

  useEffect(() => {
    if (overviewQuery.isError) {
      console.error("Failed to load scheme overview:", overviewQuery.error);
      toast.error("Failed to load scheme overview");
    }
  }, [overviewQuery.isError, overviewQuery.error]);

  const overviewUsers = overviewQuery.data ?? [];
  const overviewLoading = overviewQuery.isFetching;

  const handleTabChange = (tab) => {
    setActiveTab(tab);
    if (tab === "cctv") {
      handleRoleFilterChange("cctvfaultoperator");
    }
    if (tab === "assignments") {
      handleRoleFilterChange("client");
    }
  };

  const handleAssignScheme = async (e) => {
    e.preventDefault();
    if (!formData.schemeId || !formData.schemeName) {
      toast.error("Please select a scheme");
      return;
    }
    if (!selectedUser) {
      toast.error("No user selected");
      return;
    }
    setActionLoading(true);
    try {
      await firestoreService.assignSchemeToUser(
        selectedUser.uid,
        formData.schemeId,
        formData.schemeName,
        userProfile.uid
      );
      toast.success(`Scheme ${formData.schemeId} assigned to ${selectedUser.displayName}`);
      setFormData({ schemeId: "", schemeName: "" });
      setShowAssignModal(false);
      setSelectedUser(null);
      usersQuery.refetch();
    } catch (error) {
      console.error("Failed to assign scheme:", error);
      if (error.code === "firestore/already-exists") {
        toast.error("Scheme already assigned to this user");
      } else {
        toast.error(error.message || "Failed to assign scheme");
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleRemoveScheme = async () => {
    const { user, schemeId } = pendingRemove;
    setActionLoading(true);
    try {
      await firestoreService.removeSchemeFromUser(user.uid, schemeId, userProfile.uid);
      toast.success(`Scheme ${schemeId} removed from ${user.displayName}`);
      usersQuery.refetch();
    } catch (error) {
      console.error("Failed to remove scheme:", error);
      if (error.code === "firestore/invalid-operation") {
        toast.error("Cannot remove the only scheme from a user");
      } else {
        toast.error(error.message || "Failed to remove scheme");
      }
    } finally {
      setActionLoading(false);
      setPendingRemove(null);
    }
  };

  const isThirdPartyRole = (role) =>
    ["thirdpartystaff", "thirdpartyclient", "thirdpartyliveoperator", "thirdpartycctvoperator"].includes(role);

  // Internal clients may also be assigned third-party schemes so they can view that scheme's reports.
  const canAssignTpSchemes = (role) => role === "client" || isThirdPartyRole(role);

  const handleSchemeSelect = (e) => {
    let allSchemes;
    if (isThirdPartyRole(selectedUser?.role)) {
      allSchemes = THIRD_PARTY_SCHEMES;
    } else if (canAssignTpSchemes(selectedUser?.role)) {
      allSchemes = [...SCHEMES, ...THIRD_PARTY_SCHEMES];
    } else {
      allSchemes = SCHEMES;
    }
    const selectedScheme = allSchemes.find((s) => s.id === e.target.value);
    if (selectedScheme) {
      setFormData({ schemeId: selectedScheme.id, schemeName: selectedScheme.fullName });
    }
  };

  const openAssignModal = (user) => {
    setSelectedUser(user);
    setFormData({ schemeId: "", schemeName: "" });
    setShowAssignModal(true);
  };

  const handleArchiveUser = async (user) => {
    setActionLoading(true);
    try {
      await firestoreService.archiveUser(user.uid, userProfile.uid);
      toast.success(`User ${user.displayName} archived successfully`);
      usersQuery.refetch();
    } catch (error) {
      console.error("Failed to archive user:", error);
      toast.error(error.message || "Failed to archive user");
    } finally {
      setActionLoading(false);
    }
  };

  const handleUnarchiveUser = async (user) => {
    setActionLoading(true);
    try {
      await firestoreService.unarchiveUser(user.uid, userProfile.uid);
      toast.success(`User ${user.displayName} unarchived successfully`);
      usersQuery.refetch();
    } catch (error) {
      console.error("Failed to unarchive user:", error);
      toast.error(error.message || "Failed to unarchive user");
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmArchive = async () => {
    await (pendingArchive.isArchived ? handleUnarchiveUser : handleArchiveUser)(pendingArchive);
    setPendingArchive(null);
  };

  const totalPages = Math.ceil(totalCount / usersPerPage);

  const handleNextPage = () => {
    if (hasMore) setCurrentPage((p) => p + 1);
  };

  const handlePrevPage = () => {
    if (currentPage > 1) setCurrentPage((p) => p - 1);
  };

  // Group overview users by scheme for the Scheme Overview tab
  const schemeOverview = SCHEMES.map((scheme) => {
    const usersInScheme = overviewUsers.filter(
      (u) =>
        (u.schemeIds && u.schemeIds.includes(scheme.id)) ||
        u.schemeId === scheme.id
    );
    return {
      scheme,
      clients: usersInScheme.filter((u) => u.role === "client"),
      liveOperators: usersInScheme.filter((u) => u.role === "liveoperator"),
      cctvOperators: usersInScheme.filter((u) => u.role === "cctvfaultoperator"),
    };
  }).filter((s) => s.clients.length + s.liveOperators.length + s.cctvOperators.length > 0);

  return (
    <div>
      <div className="flex items-center justify-between mb-8">
        <div>
          <h2 className="text-2xl font-bold text-gray-800">Scheme Assignment</h2>
          <p className="text-gray-600 mt-1">Manage scheme access for users</p>
        </div>
        <button
          onClick={() => {
            if (activeTab === "overview") {
              overviewQuery.refetch();
            } else {
              usersQuery.refetch();
              countsQuery.refetch();
            }
          }}
          disabled={loading || overviewLoading}
          className="flex items-center gap-2 px-4 py-2 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
        >
          <FontAwesomeIcon icon={faRotateRight} className={`w-4 h-4 ${loading || overviewLoading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-6 border-b">
        <button
          onClick={() => handleTabChange("assignments")}
          className={`flex items-center gap-2 px-4 py-2 font-medium text-sm border-b-2 transition-colors ${
            activeTab === "assignments"
              ? "border-teal-500 text-teal-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
          }`}
        >
          <FontAwesomeIcon icon={faUsers} className="w-4 h-4" />
          Client Assignments
        </button>
        <button
          onClick={() => handleTabChange("cctv")}
          className={`flex items-center gap-2 px-4 py-2 font-medium text-sm border-b-2 transition-colors ${
            activeTab === "cctv"
              ? "border-orange-500 text-orange-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
          }`}
        >
          <FontAwesomeIcon icon={faVideoSlash} className="w-4 h-4" />
          CCTV Operator Assignments
        </button>
        <button
          onClick={() => handleTabChange("staff")}
          className={`flex items-center gap-2 px-4 py-2 font-medium text-sm border-b-2 transition-colors ${
            activeTab === "staff"
              ? "border-violet-500 text-violet-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
          }`}
        >
          <FontAwesomeIcon icon={faIdBadge} className="w-4 h-4" />
          Staff Assignments
        </button>
        <button
          onClick={() => handleTabChange("overview")}
          className={`flex items-center gap-2 px-4 py-2 font-medium text-sm border-b-2 transition-colors ${
            activeTab === "overview"
              ? "border-teal-500 text-teal-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
          }`}
        >
          <FontAwesomeIcon icon={faTableCellsLarge} className="w-4 h-4" />
          Scheme Overview
        </button>
      </div>

      {/* ── CLIENT ASSIGNMENTS TAB ── */}
      {(activeTab === "assignments" || activeTab === "cctv") && (
        <>
          {/* Role filter toggle */}
          <div className="flex gap-2 mb-5">
            {activeTab === "assignments" ? (
              <>
                <button
                  onClick={() => handleRoleFilterChange("client")}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    roleFilter === "client"
                      ? "bg-teal-500 text-white"
                      : "bg-white border border-gray-300 text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <FontAwesomeIcon icon={faUser} className="w-4 h-4" />
                  Clients
                </button>
                <button
                  onClick={() => handleRoleFilterChange("thirdpartyclient")}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    roleFilter === "thirdpartyclient"
                      ? "bg-violet-500 text-white"
                      : "bg-white border border-gray-300 text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <FontAwesomeIcon icon={faUsers} className="w-4 h-4" />
                  Third Party Clients
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => handleRoleFilterChange("cctvfaultoperator")}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    roleFilter === "cctvfaultoperator"
                      ? "bg-orange-500 text-white"
                      : "bg-white border border-gray-300 text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <FontAwesomeIcon icon={faVideoSlash} className="w-4 h-4" />
                  CCTV Operators
                </button>
                <button
                  onClick={() => handleRoleFilterChange("thirdpartycctvoperator")}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    roleFilter === "thirdpartycctvoperator"
                      ? "bg-pink-500 text-white"
                      : "bg-white border border-gray-300 text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  <FontAwesomeIcon icon={faVideoSlash} className="w-4 h-4" />
                  Third Party CCTV Operators
                </button>
              </>
            )}
          </div>

          {/* Stats */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <div className="bg-white rounded-lg shadow p-4">
              <p className="text-sm text-gray-500 mb-1">
                {roleFilter === "thirdpartyclient" ? "Total Third Party Clients"
                  : roleFilter === "cctvfaultoperator" ? "Total CCTV Operators"
                  : roleFilter === "thirdpartycctvoperator" ? "Total Third Party CCTV Operators"
                  : "Total Clients"}
              </p>
              <p className="text-2xl font-bold text-gray-800">{totalCount}</p>
            </div>
            <div className="bg-white rounded-lg shadow p-4">
              <p className="text-sm text-gray-500 mb-1">Multi-Scheme Users (Current Page)</p>
              <p className="text-2xl font-bold text-teal-600">
                {users.filter((u) => u.schemeIds?.length > 1).length}
              </p>
            </div>
            <div className="bg-white rounded-lg shadow p-4">
              <p className="text-sm text-gray-500 mb-1">Assignments (Current Page)</p>
              <p className="text-2xl font-bold text-blue-600">
                {users.reduce((total, u) => total + (u.schemeIds?.length || 0), 0)}
              </p>
            </div>
          </div>

          {/* Users Table */}
          <div className="bg-white rounded-lg shadow overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">User</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Company</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Assigned Schemes</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Active Scheme</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {loading && users.length === 0 ? (
                    <tr>
                      <td colSpan="6" className="px-6 py-12 text-center">
                        <div className="flex flex-col items-center justify-center">
                          <FontAwesomeIcon icon={faRotateRight} className="w-8 h-8 text-gray-400 animate-spin mb-2" />
                          <p className="text-gray-500">Loading users...</p>
                        </div>
                      </td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan="6" className="px-6 py-12 text-center">
                        <div className="flex flex-col items-center justify-center">
                          <FontAwesomeIcon icon={faUser} className="w-12 h-12 text-gray-300 mb-2" />
                          <p className="text-gray-500">No users found</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    users.map((user) => {
                      // Normalise: CCTV operators from signup only have schemeId (singular)
                      const effectiveSchemeIds =
                        user.schemeIds?.length > 0
                          ? user.schemeIds
                          : user.schemeId
                          ? [user.schemeId]
                          : [];
                      return (
                      <tr key={user.uid} className="hover:bg-gray-50">
                        <td className="px-6 py-4">
                          <div>
                            <p className="font-medium text-gray-800">{user.displayName}</p>
                            <p className="text-sm text-gray-500">{user.email}</p>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <p className="text-gray-800">{user.company || "N/A"}</p>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-wrap gap-2">
                            {effectiveSchemeIds.length > 0 ? (
                              effectiveSchemeIds.map((sid) => (
                                <div
                                  key={sid}
                                  className="flex items-center gap-1 px-2 py-1 bg-teal-50 text-teal-700 rounded text-sm"
                                >
                                  <FontAwesomeIcon icon={faBuilding} className="w-3 h-3" />
                                  <span>{user.schemeNames?.[sid] || sid}</span>
                                  {effectiveSchemeIds.length > 1 && user.schemeIds?.includes(sid) && (
                                    <button
                                      onClick={() => setPendingRemove({ user, schemeId: sid })}
                                      disabled={actionLoading || loading}
                                      className="ml-1 hover:text-red-600 transition-colors"
                                      title="Remove scheme"
                                    >
                                      <FontAwesomeIcon icon={faTrashCan} className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              ))
                            ) : (
                              <span className="text-gray-400 text-sm">No schemes</span>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-1 text-sm">
                            <FontAwesomeIcon icon={faBuilding} className="w-4 h-4 text-blue-500" />
                            <span className="font-medium text-blue-700">
                              {user.activeSchemeId || user.schemeId || "None"}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          {user.isArchived ? (
                            <span className="inline-flex items-center gap-1 px-2 py-1 bg-gray-100 text-gray-700 rounded-full text-xs font-medium">
                              <FontAwesomeIcon icon={faBoxArchive} className="w-3 h-3" />
                              Archived
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-1 bg-green-100 text-green-700 rounded-full text-xs font-medium">
                              Active
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2">
                            {!user.isArchived && (
                              <button
                                onClick={() => openAssignModal(user)}
                                disabled={actionLoading || loading}
                                className="flex items-center gap-1 px-3 py-1 bg-teal-500 hover:bg-teal-600 text-white rounded text-sm transition-colors"
                              >
                                <FontAwesomeIcon icon={faPlus} className="w-4 h-4" />
                                Assign
                              </button>
                            )}
                            {user.isArchived ? (
                              <button
                                onClick={() => setPendingArchive(user)}
                                disabled={actionLoading || loading}
                                className="flex items-center gap-1 px-3 py-1 bg-blue-500 hover:bg-blue-600 text-white rounded text-sm transition-colors"
                              >
                                <FontAwesomeIcon icon={faBoxOpen} className="w-4 h-4" />
                                Unarchive
                              </button>
                            ) : (
                              <button
                                onClick={() => setPendingArchive(user)}
                                disabled={actionLoading || loading}
                                className="flex items-center gap-1 px-3 py-1 bg-gray-500 hover:bg-gray-600 text-white rounded text-sm transition-colors"
                              >
                                <FontAwesomeIcon icon={faBoxArchive} className="w-4 h-4" />
                                Archive
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between p-4 border-t">
                <p className="text-sm text-gray-600">
                  Showing page {currentPage} of {totalPages} ({totalCount} total {
                    roleFilter === "thirdpartyclient" ? "third party clients"
                    : roleFilter === "cctvfaultoperator" ? "CCTV operators"
                    : roleFilter === "thirdpartycctvoperator" ? "third party CCTV operators"
                    : "clients"
                  })
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handlePrevPage}
                    disabled={currentPage === 1}
                    className="btn btn-sm btn-outline"
                  >
                    <FontAwesomeIcon icon={faChevronLeft} className="w-4 h-4" />
                  </button>
                  <span className="text-sm font-medium">
                    Page {currentPage} of {totalPages}
                  </span>
                  <button
                    onClick={handleNextPage}
                    disabled={!hasMore || currentPage === totalPages}
                    className="btn btn-sm btn-outline"
                  >
                    <FontAwesomeIcon icon={faChevronRight} className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* ── STAFF ASSIGNMENTS TAB ── */}
      {activeTab === "staff" && <StaffSchemeAssignment />}

      {/* ── SCHEME OVERVIEW TAB ── */}
      {activeTab === "overview" && (
        <div>
          {overviewLoading ? (
            <div className="flex flex-col items-center justify-center py-16">
              <FontAwesomeIcon icon={faRotateRight} className="w-8 h-8 text-gray-400 animate-spin mb-2" />
              <p className="text-gray-500">Loading scheme overview...</p>
            </div>
          ) : schemeOverview.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16">
              <FontAwesomeIcon icon={faBuilding} className="w-12 h-12 text-gray-300 mb-2" />
              <p className="text-gray-500">No users assigned to any scheme yet</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {schemeOverview.map(({ scheme, clients, liveOperators, cctvOperators }) => (
                <div key={scheme.id} className="bg-white rounded-lg shadow overflow-hidden">
                  {/* Scheme Header */}
                  <div className="bg-teal-600 px-5 py-4">
                    <div className="flex items-center gap-2">
                      <FontAwesomeIcon icon={faBuilding} className="w-5 h-5 text-teal-200" />
                      <div>
                        <p className="font-bold text-white text-lg leading-tight">{scheme.id}</p>
                        <p className="text-teal-100 text-sm">{scheme.shortName} · {scheme.contractor}</p>
                      </div>
                    </div>
                    <div className="flex gap-4 mt-3 text-xs text-teal-100">
                      <span>{clients.length} client{clients.length !== 1 ? "s" : ""}</span>
                      <span>{liveOperators.length} live operator{liveOperators.length !== 1 ? "s" : ""}</span>
                      <span>{cctvOperators.length} CCTV operator{cctvOperators.length !== 1 ? "s" : ""}</span>
                    </div>
                  </div>

                  {/* Users by role */}
                  <div className="divide-y divide-gray-100">
                    {[
                      { role: "client", users: clients, label: "Clients", Icon: faUser, badgeClass: "bg-teal-100 text-teal-700" },
                      { role: "liveoperator", users: liveOperators, label: "Live Operators", Icon: faTowerBroadcast, badgeClass: "bg-blue-100 text-blue-700" },
                      { role: "cctvfaultoperator", users: cctvOperators, label: "CCTV Operators", Icon: faVideoSlash, badgeClass: "bg-pink-100 text-pink-700" },
                    ].map(({ role, users: roleUsers, label, Icon, badgeClass }) => (
                      roleUsers.length > 0 && (
                        <div key={role} className="px-5 py-3">
                          <p className="flex items-center gap-1 text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                            <FontAwesomeIcon icon={Icon} className="w-3 h-3" />
                            {label}
                          </p>
                          <div className="space-y-1.5">
                            {roleUsers.map((u) => (
                              <div key={u.uid} className="flex items-center justify-between">
                                <div>
                                  <p className="text-sm font-medium text-gray-800">{u.displayName}</p>
                                  <p className="text-xs text-gray-500">{u.email}</p>
                                </div>
                                <div className="flex items-center gap-2">
                                  {u.isArchived && (
                                    <span className="text-xs px-2 py-0.5 bg-gray-100 text-gray-500 rounded-full">Archived</span>
                                  )}
                                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badgeClass}`}>
                                    {u.company || ROLE_CONFIG[role]?.label || role}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Assign Scheme Modal */}
      {showAssignModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-md">
            <h3 className="text-xl font-bold text-gray-800 mb-4">
              Assign Scheme to {selectedUser?.displayName}
            </h3>
            <form onSubmit={handleAssignScheme}>
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Select Scheme
                </label>
                <select
                  value={formData.schemeId}
                  onChange={handleSchemeSelect}
                  className="select select-bordered w-full bg-white border-gray-300"
                  required
                >
                  <option value="">Choose a scheme...</option>
                  {/* Internal schemes — shown for everyone except third-party roles */}
                  {!isThirdPartyRole(selectedUser?.role) &&
                    SCHEMES.map((scheme) => (
                      <option
                        key={scheme.id}
                        value={scheme.id}
                        disabled={selectedUser?.schemeIds?.includes(scheme.id)}
                      >
                        {scheme.fullName}{selectedUser?.schemeIds?.includes(scheme.id) ? " (Already assigned)" : ""}
                      </option>
                    ))}
                  {/* Third-party schemes — for third-party roles and internal clients */}
                  {canAssignTpSchemes(selectedUser?.role) &&
                    Object.entries(
                      THIRD_PARTY_SCHEMES.reduce((groups, s) => {
                        const key = s.company || "Other";
                        if (!groups[key]) groups[key] = [];
                        groups[key].push(s);
                        return groups;
                      }, {})
                    ).map(([company, schemes]) => (
                      <optgroup key={company} label={company}>
                        {schemes.map((scheme) => (
                          <option
                            key={scheme.id}
                            value={scheme.id}
                            disabled={selectedUser?.schemeIds?.includes(scheme.id)}
                          >
                            {scheme.fullName} ({scheme.id}){selectedUser?.schemeIds?.includes(scheme.id) ? " — Already assigned" : ""}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                </select>
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => { setShowAssignModal(false); setSelectedUser(null); }}
                  className="px-4 py-2 bg-gray-200 hover:bg-gray-300 rounded-lg transition-colors"
                  disabled={actionLoading || loading}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-teal-500 hover:bg-teal-600 text-white rounded-lg transition-colors flex items-center gap-2"
                  disabled={actionLoading || loading}
                >
                  {loading ? (
                    <>
                      <FontAwesomeIcon icon={faRotateRight} className="w-4 h-4 animate-spin" />
                      Assigning...
                    </>
                  ) : (
                    <>
                      <FontAwesomeIcon icon={faPlus} className="w-4 h-4" />
                      Assign Scheme
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pendingArchive && (
        <LogoutConfirmModal
          icon={pendingArchive.isArchived ? faBoxOpen : faBoxArchive}
          title={pendingArchive.isArchived ? "Unarchive user?" : "Archive user?"}
          message={pendingArchive.isArchived
            ? `${pendingArchive.displayName} will be able to log in again.`
            : `${pendingArchive.displayName} will not be able to log in.`}
          confirmLabel={pendingArchive.isArchived ? "Unarchive" : "Archive"}
          busyLabel={pendingArchive.isArchived ? "Unarchiving..." : "Archiving..."}
          onConfirm={handleConfirmArchive}
          onCancel={() => setPendingArchive(null)}
        />
      )}

      {pendingRemove && (
        <LogoutConfirmModal
          icon={faTrashCan}
          title="Remove scheme?"
          message={`Are you sure you want to remove ${pendingRemove.user.schemeNames?.[pendingRemove.schemeId] || pendingRemove.schemeId} from ${pendingRemove.user.displayName}?`}
          confirmLabel="Remove"
          busyLabel="Removing..."
          onConfirm={handleRemoveScheme}
          onCancel={() => setPendingRemove(null)}
        />
      )}
    </div>
  );
};

export default SchemeAssignment;
