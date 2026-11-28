# Push through Web Push, registered by one write endpoint

The hub sends a Push when Items newly raise Attention, from any Source, so the user need not keep the dashboard open. The phone is often off the tailnet (8 days at a stretch when this was decided), so a channel that only works inside the tailnet would miss most of them. Pushes go out as Web Push to the installed PWA: Chrome delivers through Google's push service, but the payload is encrypted end to end (VAPID, aes128gcm), so the push service sees only an opaque blob and its timing. The payload names the Items (title and Status), since a Push that cannot be acted on without opening it is half as useful, and nothing more sensitive is stored to leak.

Registering a device stores its push subscription, which makes `POST` and `DELETE /api/push/subscription` the API's first non-GET routes. They sit behind the same Host guard, accept only `Content-Type: application/json` (a cross-origin page cannot send that without a preflight, which the hub never answers), and write only push subscriptions, through the hub process, the store's one writer. Nothing else in `/api` writes, and no route reaches a Source, the vault or the calendar.

## Considered Options

- **ntfy on the tailnet.** Nothing leaves the tailnet, but it delivers nothing while the phone is off it.
- **ntfy.sh.** Plain text to a third party.
- **Content-free Pushes** ("something needs you"). Leaks less timing context, but every Push costs a tap to read.
- **Registering through the CLI** (paste the subscription into `manao push add`). Keeps the API GET-only, but is clumsy from a phone.

## Consequences

manao now sends two things off the hub host: the Digest and Pushes. The API is no longer GET-only; any further write route needs its own decision, and agent writes still need the permissions and audit design.
