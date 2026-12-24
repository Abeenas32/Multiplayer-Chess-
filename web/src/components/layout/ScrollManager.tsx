import { useEffect } from "react";
import { useLocation } from "react-router";

const TITLES: [prefix: string, title: string][] = [
  ["/login", "Sign in"],
  ["/register", "Create account"],
  ["/dashboard", "Home"],
  ["/play", "Play"],
  ["/game", "Game"],
  ["/history", "Your games"],
  ["/leaderboard", "Leaderboard"],
  ["/profile", "Profile"],
  ["/settings", "Settings"],
];

/** New pages start at the top, #anchors scroll to their section. */
export function ScrollManager() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    const title = TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1];
    document.title = title ? `${title} | Openfile Chess` : "Openfile Chess";
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}
