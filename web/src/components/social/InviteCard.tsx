import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { TIME_CONTROLS } from "../../lib/format";
import { declineRoom, useRoom } from "../../lib/friends";
import type { ServerMessage } from "../../lib/protocol";
import { activeGame } from "../../lib/storage";
import { Button } from "../ui/Button";

export type Invite = Extract<ServerMessage, { type: "room.invite" }>;

/** Not a dialog: it can arrive mid-game and must not cover the board or take the keyboard. */
export function InviteCard({ invite, onClose }: { invite: Invite; onClose: () => void }) {
  const navigate = useNavigate();
  const { code, from, timeControl } = invite;
  const room = useRoom(code);
  // Cancelled, expired, or answered in another tab
  const { pathname } = useLocation();
  const playing = activeGame.use() !== null && pathname.startsWith("/game/");
  const over = room.isError || Boolean(room.data?.gameId);
  useEffect(() => {
    if (over) onClose();
  }, [over, onClose]);

  const { name, clock } = TIME_CONTROLS[timeControl];
  return (
    <div className="invite" role="alert">
      <p>
        <strong>{from.username}</strong> invites you to a game
      </p>
      <p className="muted">
        {name} {clock}, unrated.{playing && " Finish your game to join."}
      </p>
      <div className="dialog-actions">
        <Button
          variant="primary"
          disabled={playing}
          onClick={() => {
            onClose();
            void navigate(`/room/${code}`, { state: { join: true } });
          }}
        >
          Join
        </Button>
        <Button
          onClick={() => {
            onClose();
            declineRoom(code).catch(() => {}); // already closed, so nothing to decline
          }}
        >
          Decline
        </Button>
      </div>
    </div>
  );
}
