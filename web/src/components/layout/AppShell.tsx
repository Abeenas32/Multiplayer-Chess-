import * as Menu from "@radix-ui/react-dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { History, House, LogOut, Settings, Swords, Trophy, User } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { logout, useUser } from "../../lib/api";
import { isGuest } from "../../lib/format";
import { useUserId } from "../../lib/session";
import { socket } from "../../lib/socket";
import { activeGame } from "../../lib/storage";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Logo } from "./Logo";

const LINKS = [
  { to: "/dashboard", label: "Home", Icon: House },
  { to: "/play", label: "Play", Icon: Swords },
  { to: "/history", label: "Games", Icon: History },
  { to: "/leaderboard", label: "Leaderboard", Icon: Trophy },
  { to: "/settings", label: "Settings", Icon: Settings },
];

export function AppShell() {
  const userId = useUserId()!;
  const user = useUser(userId);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const username = user.data?.username ?? "";

  // A match can land just after leaving the queue. Its clock is already
  // running, so go to the board from wherever we are.
  useEffect(
    () =>
      socket.onMessage((message) => {
        if (message.type !== "queue.matched") return;
        activeGame.set({ gameId: message.gameId, userId });
        void navigate(`/game/${message.gameId}`, { state: { live: true } });
      }),
    [navigate, userId],
  );

  const signOut = async (): Promise<void> => {
    setConfirming(false);
    socket.disconnect();
    await logout();
    queryClient.clear();
    void navigate("/");
  };

  return (
    <div className={`shell ${pathname.startsWith("/game/") ? "in-game" : ""}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="sidebar">
        <Logo to="/dashboard" />
        <nav aria-label="Main">
          {LINKS.map(({ to, label, Icon }) => (
            <NavLink key={to} to={to}>
              <Icon size={20} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <Menu.Root modal={false}>
          <Menu.Trigger className="account" aria-label={`Account: ${username}`}>
            <Avatar name={username} size={32} />
            <span className="truncate">{username}</span>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="menu" sideOffset={8} collisionPadding={12}>
              <Menu.Item className="menu-item" onSelect={() => void navigate(`/profile/${userId}`)}>
                <User size={16} aria-hidden="true" /> Profile
              </Menu.Item>
              <Menu.Item
                className="menu-item"
                onSelect={() => (isGuest(username) ? setConfirming(true) : void signOut())}
              >
                <LogOut size={16} aria-hidden="true" /> Sign out
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </header>
      <main id="main" tabIndex={-1}>
        <Suspense fallback={<div className="page-loading" role="status" aria-label="Loading page" />}>
          <div key={pathname} className="page-enter">
            <Outlet />
          </div>
        </Suspense>
      </main>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Sign out of this guest account?"
        description="Guest accounts have no password, so you won't be able to get back in. Your rating and games will be out of reach."
      >
        <Button variant="danger" onClick={() => void signOut()}>
          Sign out
        </Button>
        <Button onClick={() => setConfirming(false)}>Stay signed in</Button>
      </Dialog>
    </div>
  );
}
