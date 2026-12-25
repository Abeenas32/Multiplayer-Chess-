import { useMutation } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router";
import { ConnectionNotice } from "../components/layout/ConnectionNotice";
import { Button, ButtonLink } from "../components/ui/Button";
import { EmptyState, ErrorState } from "../components/ui/States";
import { useToast } from "../components/ui/toastContext";
import { TIME_CONTROLS } from "../lib/format";
import { closeRoom, joinRoom, useRoom, type Room } from "../lib/friends";
import { ApiError, errorText } from "../lib/http";
import { useUserId } from "../lib/session";
import { socket, useSocketStatus } from "../lib/socket";

export default function RoomPage() {
  const code = (useParams().code ?? "").toUpperCase();
  return <RoomLoader key={code} code={code} />;
}

function RoomLoader({ code }: { code: string }) {
  const userId = useUserId();
  const room = useRoom(code);

  // The game starts over this connection, so this page has to own it.
  useEffect(() => socket.acquire(), []);

  if (room.data?.gameId) return <Navigate to={`/game/${room.data.gameId}`} replace />;
  if (room.error instanceof ApiError && room.error.status < 500 && room.error.status !== 429) {
    const full = room.error.code === "room_full";
    return (
      <div className="page">
        <EmptyState title={full ? "Someone else already joined" : "This room is closed"}>
          <p className="muted">
            {full
              ? "A room has space for two players."
              : "Rooms last 30 minutes and work once. Check the code, or ask for a new link."}
          </p>
          <ButtonLink variant="primary" to="/play">
            Play something else
          </ButtonLink>
        </EmptyState>
      </div>
    );
  }
  if (room.data) {
    return (
      <div className="page room">
        <ConnectionNotice />
        {room.data.host.id === userId ? (
          <Waiting room={room.data} />
        ) : (
          <Joining room={room.data} refresh={() => void room.refetch()} />
        )}
      </div>
    );
  }
  if (room.isError) return <ErrorState error={room.error} onRetry={() => void room.refetch()} />;
  return <div className="page-loading" role="status" aria-label="Opening room" />;
}

const Terms = ({ room }: { room: Room }) => {
  const { name, clock } = TIME_CONTROLS[room.timeControl];
  return (
    <p className="muted">
      {name} {clock}, unrated. Colours are random.
    </p>
  );
};

function Waiting({ room }: { room: Room }) {
  const navigate = useNavigate();
  const toast = useToast();
  const invited = Boolean((useLocation().state as { invited?: boolean } | null)?.invited);
  const link = `${window.location.origin}/room/${room.code}`;
  const leave = useCallback(() => void navigate(invited ? "/friends" : "/play", { replace: true }), [navigate, invited]);
  const cancel = useMutation({ mutationFn: () => closeRoom(room.code), onSettled: leave });

  useEffect(
    () =>
      socket.onMessage((message) => {
        if (message.type !== "room.declined" || message.code !== room.code) return;
        toast(`${message.username} can't play right now`);
        leave();
      }),
    [room.code, toast, leave],
  );

  return (
    <>
      <h1>{invited ? "Invite sent" : "Your room is ready"}</h1>
      <Terms room={room} />
      <p className="room-code">{room.code}</p>
      <div className="field">
        <label htmlFor="room-link">{invited ? "They can also use this link" : "Send this link to a friend"}</label>
        <div className="field-row">
          <input id="room-link" readOnly value={link} onFocus={(event) => event.target.select()} />
          <Button
            variant="primary"
            icon={<Copy size={18} aria-hidden="true" />}
            onClick={() =>
              void navigator.clipboard.writeText(link).then(
                () => toast("Link copied"),
                () => toast("Your browser blocked copying. Select the link instead."),
              )
            }
          >
            Copy link
          </Button>
        </div>
      </div>
      <p role="status" className="room-status">
        <span className="spinner" aria-hidden="true" />
        Keep this page open. The game starts when they join.
      </p>
      <div>
        <Button busy={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel room
        </Button>
      </div>
    </>
  );
}

function Joining({ room, refresh }: { room: Room; refresh: () => void }) {
  const ready = useSocketStatus() === "open";
  const accepted = Boolean((useLocation().state as { join?: boolean } | null)?.join);
  const { mutate, isPending, isSuccess, error } = useMutation({
    mutationFn: () => joinRoom(room.code),
    onSettled: refresh,
  });

  // They already pressed Join on the invite.
  const asked = useRef(false);
  useEffect(() => {
    if (!accepted || !ready || asked.current) return;
    asked.current = true;
    mutate();
  }, [accepted, ready, mutate]);

  return (
    <>
      <h1>{room.host.username} invites you to a game</h1>
      <Terms room={room} />
      {error && (
        <p className="form-error" role="alert">
          {errorText(error)}
        </p>
      )}
      {!room.hostOnline && (
        <p role="status">{room.host.username} isn't here right now. You can join when they're back.</p>
      )}
      <div>
        <Button
          variant="primary"
          size="lg"
          busy={isPending || isSuccess}
          disabled={!ready || !room.hostOnline}
          onClick={() => mutate()}
        >
          Join game
        </Button>
      </div>
    </>
  );
}
