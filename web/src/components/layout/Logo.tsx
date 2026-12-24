import { Link } from "react-router";

export function Logo({ to = "/" }: { to?: string }) {
  return (
    <Link to={to} className="logo">
      <svg viewBox="0 0 18 18" width="22" height="22" aria-hidden="true">
        <path d="M0 0h6v18H0zM12 0h6v6h-6zM12 12h6v6h-6z" fill="currentColor" />
        <path d="M6 6h6v6H6z" fill="var(--accent)" />
      </svg>
      Openfile
    </Link>
  );
}
