import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { RequireAuth } from "./components/layout/RequireAuth";
import { ScrollManager } from "./components/layout/ScrollManager";
import { LandingPage } from "./pages/LandingPage";
import { NotFoundPage } from "./pages/NotFoundPage";

const AuthPage = lazy(() => import("./pages/AuthPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const PlayPage = lazy(() => import("./pages/PlayPage"));
const FriendsPage = lazy(() => import("./pages/FriendsPage"));
const RoomPage = lazy(() => import("./pages/RoomPage"));
const GamePage = lazy(() => import("./pages/GamePage"));
const HistoryPage = lazy(() => import("./pages/HistoryPage"));
const LeaderboardPage = lazy(() => import("./pages/LeaderboardPage"));
const ProfilePage = lazy(() => import("./pages/ProfilePage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));

export function App() {
  return (
    <ErrorBoundary>
      <ScrollManager />
      <Suspense fallback={<div className="page-loading" role="status" aria-label="Loading page" />}>
        <Routes>
          <Route index element={<LandingPage />} />
          <Route path="login" element={<AuthPage key="login" mode="login" />} />
          <Route path="register" element={<AuthPage key="register" mode="register" />} />
          <Route element={<RequireAuth />}>
            <Route element={<AppShell />}>
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="play" element={<PlayPage />} />
              <Route path="game/:gameId" element={<GamePage />} />
              <Route path="friends" element={<FriendsPage />} />
              <Route path="room/:code" element={<RoomPage />} />
              <Route path="history" element={<HistoryPage />} />
              <Route path="leaderboard" element={<LeaderboardPage />} />
              <Route path="profile/:userId" element={<ProfilePage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
