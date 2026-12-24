import type { ReactNode } from "react";
import { errorText } from "../../lib/http";
import { Button } from "./Button";

export function Skeleton({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div className="skeletons" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton" />
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="empty" role="alert">
      <p className="empty-title">{errorText(error)}</p>
      <Button onClick={onRetry}>Try again</Button>
    </div>
  );
}
