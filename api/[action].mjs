import {
  handler, hasUsers, setup, login, resetOwner, MAXF,
  sync, logout, changePassword, manageUsers, verifyManager,
} from "../server/core.mjs";

// Menangani: /api/status /api/setup /api/login /api/reset-owner
//            /api/sync /api/logout /api/change-password /api/users /api/verify-manager
const h = handler({
  status: async () => ({ setup: await hasUsers(), maxf: MAXF }),
  setup: (b) => setup(b),
  login: (b) => login(b),
  "reset-owner": (b) => resetOwner(b),
  sync: (b, req) => sync(b, req),
  logout: (b, req) => logout(b, req),
  "change-password": (b, req) => changePassword(b, req),
  users: (b, req) => manageUsers(b, req),
  "verify-manager": (b, req) => verifyManager(b, req),
});

export const GET = h;
export const POST = h;
export const OPTIONS = h;
