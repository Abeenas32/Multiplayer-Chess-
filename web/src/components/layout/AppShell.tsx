import * as Menu from "@radix-ui/react-dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { History, House, LogOut, Settings, Swords, Trophy, User, Users } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { logout, useUser } from "../../lib/api";
import { isGuest } from "../../lib/format";
import { useFriends } from "../../lib/friends";
import { useUserId } from "../../lib/session";
import { socket, useSocketStatus } from "../../lib/socket";
import { activeGame } from "../../lib/storage";
import { InviteCard, type Invite } from "../social/InviteCard";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/toastContext";
import { Logo } from "./Logo";

const LINKS = [
  { to: "/dashboard", label: "Home", Icon: House },
  { to: "/play", label: "Play", Icon: Swords },
  { to: "/friends", label: "Friends", Icon: Users },
  { to: "/history", label: "Games", Icon: History },
  { to: "/leaderboard", label: "Leaderboard", Icon: Trophy },
];

export function AppShell() {
  const userId = useUserId()!;
  const user = useUser(userId);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const closeInvite = useCallback(() => setInvite(null), []);
  const toast = useToast();
  const waiting = useFriends().data?.incoming.length ?? 0;
  const username = user.data?.username ?? "";
  const path = useRef(pathname);
  useEffect(() => {
    path.current = pathname;
  }, [pathname]);

  // Being signed in anywhere on the site is what "online" means.
  useEffect(() => socket.acquire({ background: true }), []);

  // Updates sent while we were disconnected are gone, so look again.
  const connected = useSocketStatus() === "open";
  useEffect(() => {
    if (connected) void queryClient.invalidateQueries({ queryKey: ["friends"] });
  }, [connected, queryClient]);

  // A match can land just after leaving the queue. Its clock is already
  // running, so go to the board from wherever we are.
  useEffect(
    () =>
      socket.onMessage((message) => {
        if (message.type === "room.invite") {
          setInvite(message);
        } else if (message.type === "friends.changed") {
          void queryClient.invalidateQueries({ queryKey: ["friends"] });
          const { notice } = message;
          if (notice?.kind === "request") toast(`${notice.username} wants to be friends`);
          else if (notice) toast(`You and ${notice.username} are now friends`);
        } else if (message.type === "queue.matched") {
          setInvite(null);
          activeGame.set({ gameId: message.gameId, userId });
          // Going back from the game shouldn't land in a used room.
          const replace = path.current.startsWith("/room/");
          void navigate(`/game/${message.gameId}`, { replace, state: { live: true } });
        }
      }),
    [navigate, userId, queryClient, toast],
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
              {to === "/friends" && waiting > 0 && (
                <span className="count">
                  {waiting}
                  <span className="sr-only"> waiting</span>
                </span>
              )}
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
              <Menu.Item className="menu-item" onSelect={() => void navigate("/settings")}>
                <Settings size={16} aria-hidden="true" /> Settings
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
      {invite && <InviteCard key={invite.code} invite={invite} onClose={closeInvite} />}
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
