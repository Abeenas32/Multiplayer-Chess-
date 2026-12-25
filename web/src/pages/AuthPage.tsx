import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { MiniBoard } from "../components/chess/MiniBoard";
import { Logo } from "../components/layout/Logo";
import { Button } from "../components/ui/Button";
import { login, playAsGuest, register } from "../lib/api";
import { ApiError, errorText } from "../lib/http";
import { useUserId } from "../lib/session";
import { OPERA_GAME } from "../game/operaGame";

const RULES: [test: RegExp, text: string][] = [
  [/^.{8,128}$/, "8 characters or more"],
  [/[a-z]/, "a lowercase letter"],
  [/[A-Z]/, "an uppercase letter"],
  [/\d/, "a number"],
  [/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/, "a symbol"],
];

/** Mirrors the backend's registerBodySchema; the server still has the last word. */
function validate(username: string, password: string, registering: boolean) {
  const errors: { username?: string; password?: string } = {};
  if (username.length < 3 || username.length > 32) errors.username = "Use 3 to 32 characters.";
  else if (registering && !/^\w+$/.test(username)) {
    errors.username = "Use letters, numbers and underscores only.";
  }
  if (registering) {
    const missing = RULES.filter(([test]) => !test.test(password)).map(([, text]) => text);
    if (missing.length) errors.password = `Still needs ${missing.join(", ")}.`;
  } else if (password.length < 8) errors.password = "Passwords have at least 8 characters.";
  return errors;
}

export default function AuthPage({ mode }: { mode: "login" | "register" }) {
  const registering = mode === "register";
  const userId = useUserId();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<ReturnType<typeof validate>>({});
  const account = useMutation({
    mutationFn: () => (registering ? register(username, password) : login(username, password)),
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.code === "username_taken") setErrors({ username: "That username is taken." });
      else setErrors({ username: error.fields.username?.[0], password: error.fields.password?.[0] });
    },
  });
  const guest = useMutation({ mutationFn: playAsGuest });

  // Runs after signing in too: the session change re-renders this page.
  if (userId) return <Navigate to={from ?? "/dashboard"} replace />;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validate(username, password, registering);
    setErrors(found);
    if (!found.username && !found.password) account.mutate();
  };

  const failure = guest.error ?? account.error;
  const shownInField = failure instanceof ApiError && (errors.username || errors.password);

  return (
    <div className="auth">
      <main className="auth-main">
        <Logo />
        <div className="auth-form">
          <h1>{registering ? "Create your account" : "Sign in"}</h1>
          {from?.startsWith("/room/") && (
            <p>You're invited to a game. Play as a guest to join straight away.</p>
          )}
          <form onSubmit={submit} noValidate>
            <Field
              name="username"
              label="Username"
              value={username}
              onChange={setUsername}
              error={errors.username}
              autoComplete="username"
            />
            <Field
              name="password"
              label="Password"
              type="password"
              value={password}
              onChange={setPassword}
              error={errors.password}
              hint={registering ? "At least 8 characters, with upper and lower case, a number and a symbol." : undefined}
              autoComplete={registering ? "new-password" : "current-password"}
            />
            {failure && !shownInField && (
              <p className="form-error" role="alert">
                {errorText(failure)}
              </p>
            )}
            <Button type="submit" variant="primary" size="lg" busy={account.isPending}>
              {registering ? "Create account" : "Sign in"}
            </Button>
          </form>
          <Button size="lg" busy={guest.isPending} onClick={() => guest.mutate()}>
            Play as a guest
          </Button>
          <p className="muted">
            {registering ? "Already have an account? " : "New here? "}
            <Link to={registering ? "/login" : "/register"} state={{ from }}>
              {registering ? "Sign in" : "Create an account"}
            </Link>
          </p>
        </div>
      </main>
      <div className="auth-art">
        <MiniBoard fen={OPERA_GAME.at(-1)!.fen} />
      </div>
    </div>
  );
}

function Field({
  name,
  label,
  error,
  hint,
  onChange,
  ...rest
}: {
  name: string;
  label: string;
  error?: string;
  hint?: string;
  value: string;
  type?: string;
  autoComplete: string;
  onChange: (value: string) => void;
}) {
  const note = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={Boolean(error)}
        aria-describedby={note ? `${name}-note` : undefined}
        onChange={(event) => onChange(event.target.value)}
        {...rest}
      />
      {note && (
        <p id={`${name}-note`} className={error ? "form-error" : "muted"}>
          {note}
        </p>
      )}
    </div>
  );
}
