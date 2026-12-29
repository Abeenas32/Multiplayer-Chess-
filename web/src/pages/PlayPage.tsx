import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { QuickPlay } from "../components/dashboard/QuickPlay";
import { ResumeBanner } from "../components/dashboard/ResumeBanner";
import { ConnectionNotice } from "../components/layout/ConnectionNotice";
import { KnightSearch } from "../components/chess/KnightSearch";
import { PlayFriend } from "../components/social/PlayFriend";
import { Button } from "../components/ui/Button";
import { isBucket, TIME_CONTROLS } from "../lib/format";
import type { Bucket } from "../lib/protocol";
import { useUserId } from "../lib/session";
import { socket, useSocketStatus } from "../lib/socket";

const JOIN_DELAY_MS = 250;

export default function PlayPage() {
  const start = (useLocation().state as { start?: unknown } | null)?.start;
  const [searching, setSearching] = useState<Bucket | null>(isBucket(start) ? start : null);
  const [problem, setProblem] = useState<string | null>(null);
  const navigate = useNavigate();
  const userId = useUserId()!;

  // Forget the request, so refreshing doesn't silently queue again.
  useEffect(() => {
    if (start) void navigate("/play", { replace: true, state: null });
  }, [start, navigate]);

  const search = (bucket: Bucket): void => {
    setProblem(null);
    setSearching(bucket);
  };

  return (
    <div className="page play">
      {searching ? (
        <Searching
          bucket={searching}
          onCancel={() => setSearching(null)}
          onFail={(text) => {
            setProblem(text);
            setSearching(null);
          }}
        />
      ) : (
        <>
          <h1>Choose a time control</h1>
          <ResumeBanner userId={userId} />
          {problem && (
            <p className="form-error" role="alert">
              {problem}
            </p>
          )}
          <QuickPlay onPlay={search} />
          <p className="muted">
            These games are rated. We look for someone close to your rating first, then widen the
            search after 30 seconds.
          </p>
          <PlayFriend />
        </>
      )}
    </div>
  );
}

function Searching({
  bucket,
  onCancel,
  onFail,
}: {
  bucket: Bucket;
  onCancel: () => void;
  onFail: (text: string) => void;
}) {
  const status = useSocketStatus();
  const [seconds, setSeconds] = useState(0);

  useEffect(() => socket.acquire(), []);

  useEffect(() => {
    const started = performance.now();
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 500);
    return () => clearInterval(timer);
  }, []);

  // Queue on connect and again after a reconnect. The server keeps you queued
  // when a socket drops, so always leave on the way out. The short delay keeps
  // a quick cancel from overtaking its own join on the server.
  useEffect(() => {
    if (status !== "open") return;
    let joined = false;
    const leave = (): void => {
      if (joined) socket.send({ type: "queue.leave" });
    };
    const timer = setTimeout(() => {
      joined = socket.send({ type: "queue.join", timeControl: bucket });
    }, JOIN_DELAY_MS);
    window.addEventListener("pagehide", leave);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [status, bucket]);

  useEffect(
    () =>
      socket.onMessage((message) => {
        if (message.type !== "error") return;
        if (message.code === "rate_limit_exceeded") onFail("Too many searches. Wait a minute, then try again.");
        else if (message.code === "in_game") onFail(message.message);
        else if (message.code === "queue_join_failed") onFail("Couldn't join the queue. Try again.");
      }),
    [onFail],
  );

  const { name, clock } = TIME_CONTROLS[bucket];
  return (
    <div className="searching">
      <KnightSearch />
      <h1>Finding an opponent</h1>
      <p className="muted" role="status">
        {name} {clock}.{" "}
        {seconds < 30 ? "Looking for someone near your rating." : "Now looking at a wider range of ratings."}
      </p>
      <p className="search-time" role="timer">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </p>
      <ConnectionNotice />
      <Button size="lg" onClick={onCancel}>
        Cancel search
      </Button>
    </div>
  );
}
