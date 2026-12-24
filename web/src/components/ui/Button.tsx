import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";

type Variant = "primary" | "secondary" | "ghost" | "danger";

interface Look {
  variant?: Variant;
  size?: "md" | "lg";
  icon?: ReactNode;
}

const look = ({ variant = "secondary", size = "md" }: Look, extra?: string): string =>
  ["btn", `btn-${variant}`, size === "lg" && "btn-lg", extra].filter(Boolean).join(" ");

export function Button({
  variant,
  size,
  icon,
  busy = false,
  className,
  children,
  disabled,
  ...rest
}: Look & ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button
      type="button"
      className={look({ variant, size }, className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <span className="spinner" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

export function ButtonLink({ variant, size, icon, className, children, ...rest }: Look & LinkProps) {
  return (
    <Link className={look({ variant, size }, className as string | undefined)} {...rest}>
      {icon}
      {children}
    </Link>
  );
}
