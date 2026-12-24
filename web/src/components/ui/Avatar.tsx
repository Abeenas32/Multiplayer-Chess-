/** Players have no uploaded pictures, so the initial stands in. */
export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">
      {(name.replace(/^guest_/, "")[0] ?? "?").toUpperCase()}
    </span>
  );
}
