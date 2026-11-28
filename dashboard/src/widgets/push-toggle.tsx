import { useMemo } from "preact/hooks";
import { browserPushDevice, type PushDevice, usePush } from "../push.js";

export interface PushToggleProps {
  /** This browser's Push by default; tests pass a fake. */
  device?: PushDevice | null;
}

const STATUS = {
  off: "Notifications are off for this device.",
  on: "Notifications are on for this device.",
  busy: "Working…",
  blocked: "Notifications are blocked for this site. Allow them in the browser's settings to turn them on.",
} as const;

/** Turns Push on or off for this device; nothing when the browser has no Push or `push` is off on the hub. */
export function PushToggle({ device }: PushToggleProps) {
  const resolved = useMemo(() => (device === undefined ? browserPushDevice() : device), [device]);
  const { state, error, turnOn, turnOff } = usePush(resolved);
  if (state === "hidden") return error ? <p class="error">{`Notifications: ${error}`}</p> : null;
  return (
    <div class="push" data-state={state}>
      <p class="push-status" aria-live="polite">
        {STATUS[state]}
      </p>
      {state !== "blocked" && (
        <button type="button" class="push-button" disabled={state === "busy"} onClick={state === "on" ? turnOff : turnOn}>
          {state === "on" ? "Turn off notifications" : "Turn on notifications"}
        </button>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  );
}
