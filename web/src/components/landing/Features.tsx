import { DoorOpen, History, PlugZap, Radio, Scale, Timer, Trophy, Users, type LucideIcon } from "lucide-react";

const FEATURES: { Icon: LucideIcon; title: string; text: string; planned?: boolean }[] = [
  { Icon: Radio, title: "Live play", text: "Moves reach your opponent as you make them. The server checks every one." },
  { Icon: Users, title: "Matched by rating", text: "Join the queue and get someone near your level. After 30 seconds, the search widens." },
  { Icon: Timer, title: "Three time controls", text: "Bullet at 1+0, blitz at 3+2, or rapid at 10+5." },
  { Icon: Scale, title: "One fair clock", text: "The server keeps time for both players, so a slow browser can't bend it." },
  { Icon: PlugZap, title: "Room for a bad connection", text: "Drop out and you have 30 seconds to come back to the same position." },
  { Icon: History, title: "Every game kept", text: "Step through finished games move by move, or take the PGN with you." },
  { Icon: Trophy, title: "A rating for each speed", text: "Glicko-2 ratings, a public profile, and a leaderboard for each time control." },
  { Icon: DoorOpen, title: "Private rooms", text: "Invite a friend with a link. You can't do this yet.", planned: true },
];

export function Features() {
  return (
    <section id="features" className="features">
      <h2>Built for the game, not around it</h2>
      <ul>
        {FEATURES.map(({ Icon, title, text, planned }) => (
          <li key={title}>
            <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
            <div>
              <h3>
                {title}
                {planned && <span className="tag">Planned</span>}
              </h3>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
