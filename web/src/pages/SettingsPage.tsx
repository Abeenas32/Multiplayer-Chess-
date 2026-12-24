import * as Switch from "@radix-ui/react-switch";
import { MiniBoard } from "../components/chess/MiniBoard";
import { Segmented } from "../components/ui/Segmented";
import { OPERA_GAME } from "../game/operaGame";
import { BOARD_THEMES, settings, type Settings } from "../lib/storage";

type Toggle = "legalMoves" | "coordinates" | "animations" | "autoQueen";

const TOGGLES: { key: Toggle; label: string; help: string }[] = [
  { key: "legalMoves", label: "Show legal moves", help: "Mark where the selected piece can go." },
  { key: "coordinates", label: "Show coordinates", help: "Letters and numbers along the board's edge." },
  { key: "animations", label: "Animate pieces", help: "Slide pieces to their new square." },
  { key: "autoQueen", label: "Always promote to a queen", help: "Skip the choice when a pawn reaches the end." },
];

export default function SettingsPage() {
  const current = settings.use();
  const update = (change: Partial<Settings>): void => settings.set({ ...current, ...change });

  return (
    <div className="page settings">
      <h1>Settings</h1>
      <p className="muted">These are saved in this browser.</p>
      <section aria-labelledby="board-colors" className="setting-theme">
        <div>
          <h2 id="board-colors">Board colors</h2>
          <Segmented
            legend="Board colors"
            name="theme"
            value={current.boardTheme}
            onChange={(boardTheme) => update({ boardTheme })}
            options={BOARD_THEMES.map((value) => ({
              value,
              label: value[0]!.toUpperCase() + value.slice(1),
            }))}
          />
        </div>
        <MiniBoard fen={OPERA_GAME[11]!.fen} />
      </section>
      <section aria-labelledby="board-behavior">
        <h2 id="board-behavior">Board behavior</h2>
        {TOGGLES.map(({ key, label, help }) => (
          <div key={key} className="setting">
            <label htmlFor={key}>
              {label}
              <span className="muted">{help}</span>
            </label>
            <Switch.Root
              id={key}
              className="switch"
              checked={current[key]}
              onCheckedChange={(checked) => update({ [key]: checked })}
            >
              <Switch.Thumb className="switch-thumb" />
            </Switch.Root>
          </div>
        ))}
      </section>
    </div>
  );
}
