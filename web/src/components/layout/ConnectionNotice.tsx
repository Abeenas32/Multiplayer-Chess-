import { socket, useSocketStatus } from "../../lib/socket";
import { Button } from "../ui/Button";

export function ConnectionNotice() {
  const status = useSocketStatus();
  if (status === "reconnecting") {
    return (
      <div className="notice notice-warn" role="alert">
        <span className="spinner" aria-hidden="true" />
        Connection lost. Reconnecting.
      </div>
    );
  }
  if (status === "replaced") {
    return (
      <div className="notice notice-warn" role="alert">
        <span>You opened Openfile in another tab or device, so this one is paused.</span>
        <Button onClick={() => socket.takeOver()}>Continue here</Button>
      </div>
    );
  }
  return null;
}
