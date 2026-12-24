import { Navigate, Outlet, useLocation } from "react-router";
import { useUserId } from "../../lib/session";

export function RequireAuth() {
  const userId = useUserId();
  const { pathname } = useLocation();
  return userId ? <Outlet /> : <Navigate to="/login" replace state={{ from: pathname }} />;
}
