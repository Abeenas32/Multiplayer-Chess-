import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { BUCKETS, TIME_CONTROLS } from "../../lib/format";
import { useCreateRoom } from "../../lib/friends";
import type { Bucket } from "../../lib/protocol";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";

/** Accepts the code or the whole link. */
const codeIn = (text: string): string | null =>
  /^(?:.*\/room\/)?([2-9A-HJKMNP-Z]{6})\/?$/i.exec(text.trim())?.[1]?.toUpperCase() ?? null;

export function PlayFriend() {
  const [bucket, setBucket] = useState<Bucket>("blitz");
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState(false);
  const create = useCreateRoom();
  const navigate = useNavigate();

  const join = (event: FormEvent): void => {
    event.preventDefault();
    const code = codeIn(text);
    setWrong(!code);
    if (code) void navigate(`/room/${code}`);
  };

  return (
    <section className="play-friend" aria-labelledby="play-friend">
      <h2 id="play-friend">Play a friend</h2>
      <div className="play-friend-row">
        <Segmented
          legend="Time control"
          name="room-time"
          value={bucket}
          options={BUCKETS.map((value) => ({
            value,
            label: `${TIME_CONTROLS[value].name} ${TIME_CONTROLS[value].clock}`,
          }))}
          onChange={setBucket}
        />
        <Button variant="primary" busy={create.isPending} onClick={() => create.mutate({ timeControl: bucket })}>
          Create room
        </Button>
      </div>
      <form className="field" onSubmit={join} noValidate>
        <label htmlFor="room-code">Have a room code?</label>
        <div className="field-row">
          <input
            id="room-code"
            value={text}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={wrong}
            aria-describedby={wrong ? "room-code-note" : undefined}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit">Go to room</Button>
        </div>
        {wrong && (
          <p id="room-code-note" className="form-error">
            Codes have 6 letters and numbers, like K7QM2P.
          </p>
        )}
      </form>
    </section>
  );
}
