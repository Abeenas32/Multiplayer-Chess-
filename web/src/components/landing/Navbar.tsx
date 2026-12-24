import * as Menu from "@radix-ui/react-dropdown-menu";
import { Menu as MenuIcon } from "lucide-react";
import { Link } from "react-router";
import { useUserId } from "../../lib/session";
import { Logo } from "../layout/Logo";
import { ButtonLink } from "../ui/Button";

const LINKS = [
  { hash: "#features", label: "Features" },
  { hash: "#how-it-works", label: "How it works" },
  { hash: "#preview", label: "The board" },
];

export function Navbar() {
  const signedIn = useUserId() !== null;
  return (
    <header className="navbar">
      <Logo />
      <nav aria-label="Main" className="navbar-links">
        {LINKS.map(({ hash, label }) => (
          <Link key={hash} to={hash}>
            {label}
          </Link>
        ))}
      </nav>
      <div className="navbar-actions">
        {signedIn ? (
          <ButtonLink variant="primary" to="/dashboard">
            Open app
          </ButtonLink>
        ) : (
          <>
            <ButtonLink variant="ghost" to="/login">
              Sign in
            </ButtonLink>
            <ButtonLink variant="primary" to="/register" className="navbar-register">
              Create account
            </ButtonLink>
          </>
        )}
        <Menu.Root modal={false}>
          <Menu.Trigger className="icon-btn navbar-menu" aria-label="Menu">
            <MenuIcon size={22} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu" align="end" sideOffset={8} collisionPadding={12}>
              {LINKS.map(({ hash, label }) => (
                <Menu.Item key={hash} className="menu-item" asChild>
                  <Link to={hash}>{label}</Link>
                </Menu.Item>
              ))}
              {!signedIn && (
                <Menu.Item className="menu-item" asChild>
                  <Link to="/register">Create account</Link>
                </Menu.Item>
              )}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </header>
  );
}
