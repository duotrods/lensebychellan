/* eslint-disable no-undef */
// Who may see live operator locations: admins and internal staff. Third party
// and demo-scheme accounts never get them. Pure, so it is unit-tested from src/.
const isDemo = (user) =>
  (user.schemeIds || []).includes("DMO1") || user.schemeId === "DMO1";

const canViewResponders = (user) => {
  if (!user || user.isArchived) return false;
  return user.role === "admin" || (user.role === "staff" && !isDemo(user));
};

module.exports = { canViewResponders };
