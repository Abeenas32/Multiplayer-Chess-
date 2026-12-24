import { ButtonLink } from "../components/ui/Button";

export function NotFoundPage() {
  return (
    <main className="message-page">
      <h1>Illegal move</h1>
      <p>There's no page at this address.</p>
      <ButtonLink variant="primary" to="/">
        Go to the home page
      </ButtonLink>
    </main>
  );
}
