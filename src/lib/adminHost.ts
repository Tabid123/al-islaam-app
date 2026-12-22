export const isAdminHost = () =>
  typeof window !== "undefined" &&
  (window.location.hostname === "admin.alislaam.app" ||
    window.location.hostname.startsWith("admin."));

export const adminHomePath = () => (isAdminHost() ? "/" : "/simple-admin");
export const adminLoginPath = () => (isAdminHost() ? "/" : "/admin/login");
