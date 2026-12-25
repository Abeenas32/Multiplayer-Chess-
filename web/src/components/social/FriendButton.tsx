import { Check, Clock, UserPlus } from "lucide-react";
import { useUser } from "../../lib/api";
import { isGuest } from "../../lib/format";
import { useFriendAction, useFriends, type Person } from "../../lib/friends";
import { useUserId } from "../../lib/session";
import { Button } from "../ui/Button";

/** Add someone from their profile or after a game. Nothing for guests or yourself. */
export function FriendButton({ player }: { player: Person }) {
  const userId = useUserId();
  const me = useUser(userId);
  const { data } = useFriends();
  const action = useFriendAction();
  if (!me.data || !data || player.id === userId || isGuest(player.username)) return null;

  const isPlayer = ({ id }: Person): boolean => id === player.id;
  if (data.friends.some(isPlayer)) {
    return (
      <Button disabled icon={<Check size={18} aria-hidden="true" />}>
        Friends
      </Button>
    );
  }
  if (data.outgoing.some(isPlayer)) {
    return (
      <Button disabled icon={<Clock size={18} aria-hidden="true" />}>
        Request sent
      </Button>
    );
  }
  const asked = data.incoming.some(isPlayer);
  return (
    <Button
      icon={<UserPlus size={18} aria-hidden="true" />}
      busy={action.isPending}
      onClick={() => action.mutate(asked ? { accept: player.id } : { add: { userId: player.id } })}
    >
      {asked ? "Accept friend request" : "Add friend"}
    </Button>
  );
}
