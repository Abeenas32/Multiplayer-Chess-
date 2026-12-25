import * as Menu from "@radix-ui/react-dropdown-menu";
import { UserMinus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Avatar } from "../components/ui/Avatar";
import { Button } from "../components/ui/Button";
import { Dialog } from "../components/ui/Dialog";
import { EmptyState, ErrorState, Skeleton } from "../components/ui/States";
import { useToast } from "../components/ui/toastContext";
import { useUser } from "../lib/api";
import { BUCKETS, isGuest, TIME_CONTROLS } from "../lib/format";
import { useCreateRoom, useFriendAction, useFriends, type Person } from "../lib/friends";
import { useUserId } from "../lib/session";

export default function FriendsPage() {
  const me = useUser(useUserId());
  const friends = useFriends();

  if (me.data && isGuest(me.data.username)) {
    return (
      <div className="page">
        <h1>Friends</h1>
        <EmptyState title="Friends need an account">
          <p className="muted">
            You're playing as a guest. Sign out and create an account to add friends. You can still{" "}
            <Link to="/play">play a friend with a link</Link>.
          </p>
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="page friends">
      <h1>Friends</h1>
      <AddFriend />
      {friends.data ? (
        <Lists {...friends.data} />
      ) : friends.isError ? (
        <ErrorState error={friends.error} onRetry={() => void friends.refetch()} />
      ) : (
        <Skeleton rows={3} label="Loading friends" />
      )}
    </div>
  );
}

function AddFriend() {
  const [username, setUsername] = useState("");
  const action = useFriendAction();
  const toast = useToast();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const name = username.trim();
    if (!name) return;
    action.mutate(
      { add: { username: name } },
      {
        onSuccess: (body) => {
          setUsername("");
          const { status } = body as { status: string };
          toast(status === "friends" ? `You and ${name} are friends` : `Request sent to ${name}`);
        },
      },
    );
  };
  return (
    <form className="field" onSubmit={submit}>
      <label htmlFor="friend-name">Add a friend by username</label>
      <div className="field-row">
        <input
          id="friend-name"
          value={username}
          maxLength={32}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setUsername(event.target.value)}
        />
        <Button type="submit" variant="primary" busy={action.isPending}>
          Send request
        </Button>
      </div>
    </form>
  );
}

function Lists({ friends, incoming, outgoing }: NonNullable<ReturnType<typeof useFriends>["data"]>) {
  const action = useFriendAction();
  const [leaving, setLeaving] = useState<Person | null>(null);
  const sorted = [...friends].sort((a, b) => Number(b.online) - Number(a.online));

  return (
    <>
      {incoming.length > 0 && (
        <section aria-labelledby="requests">
          <h2 id="requests">Friend requests</h2>
          <ul className="people">
            {incoming.map((person) => (
              <PersonRow key={person.id} person={person} note="Wants to be friends">
                <Button variant="primary" onClick={() => action.mutate({ accept: person.id })}>
                  Accept
                </Button>
                <Button onClick={() => action.mutate({ remove: person.id })}>Decline</Button>
              </PersonRow>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="friends">
        <h2 id="friends">Your friends</h2>
        {friends.length === 0 ? (
          <p className="muted">None yet. Add someone by username, or from their profile after a game.</p>
        ) : (
          <ul className="people">
            {sorted.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                note={
                  <span className="presence">
                    <span className={person.online ? "light light-on" : "light"} aria-hidden="true" />
                    {person.online ? "Online" : "Offline"}
                  </span>
                }
              >
                {person.online && <InviteMenu friend={person} />}
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove ${person.username}`}
                  onClick={() => setLeaving(person)}
                >
                  <UserMinus size={18} aria-hidden="true" />
                </button>
              </PersonRow>
            ))}
          </ul>
        )}
      </section>
      {outgoing.length > 0 && (
        <section aria-labelledby="sent">
          <h2 id="sent">Sent requests</h2>
          <ul className="people">
            {outgoing.map((person) => (
              <PersonRow key={person.id} person={person} note="Waiting for an answer">
                <Button onClick={() => action.mutate({ remove: person.id })}>Cancel request</Button>
              </PersonRow>
            ))}
          </ul>
        </section>
      )}
      <Dialog
        open={leaving !== null}
        onClose={() => setLeaving(null)}
        title={`Remove ${leaving?.username ?? ""}?`}
        description="You won't see when they're online or be able to invite them. We don't tell them."
      >
        <Button
          variant="danger"
          onClick={() => {
            if (leaving) action.mutate({ remove: leaving.id });
            setLeaving(null);
          }}
        >
          Remove friend
        </Button>
        <Button onClick={() => setLeaving(null)}>Keep</Button>
      </Dialog>
    </>
  );
}

function PersonRow({ person, note, children }: { person: Person; note: ReactNode; children: ReactNode }) {
  return (
    <li>
      <Avatar name={person.username} />
      <span className="person">
        <Link className="truncate" to={`/profile/${person.id}`}>
          {person.username}
        </Link>
        <span className="muted">{note}</span>
      </span>
      <span className="person-actions">{children}</span>
    </li>
  );
}

function InviteMenu({ friend }: { friend: Person }) {
  const create = useCreateRoom();
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <Button variant="primary" busy={create.isPending} aria-label={`Invite ${friend.username} to a game`}>
          Invite
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="menu" sideOffset={8} align="end" collisionPadding={12}>
          {BUCKETS.map((bucket) => (
            <Menu.Item
              key={bucket}
              className="menu-item"
              onSelect={() => create.mutate({ timeControl: bucket, friendId: friend.id })}
            >
              {TIME_CONTROLS[bucket].name} {TIME_CONTROLS[bucket].clock}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
