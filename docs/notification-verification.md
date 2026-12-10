# Notification proof

The push service accepting a request does not prove that a phone displayed it. Each
notification attempt now carries an opaque receipt identity. After the service
worker's `showNotification` succeeds, it reports that identity and whether the app
was in front. Opening reports a separate receipt. Offline receipts are kept on the
device and retried on another push or when the app reconnects.

`node scripts/verify-notifications.mjs` is read-only. It shows registered device
labels and recent delivery stages without printing subscriptions or receipt tokens.

To test the actual running build against one enabled phone:

```
node scripts/verify-notifications.mjs --send-test --expected-build BUILD_ID --device DEVICE_ID
```

Use the exact completed `dist/build-ready.json` id. The command refuses an older
running build, waits for that device to become inactive, sends one test push, then
waits for its correlated background `shown` receipt. Acceptance alone, another
device's receipt, foreground display and a timeout all remain unverified. This
proves the background worker's display call succeeded; it cannot prove the user
heard an alert or that system Focus settings allowed it to appear prominently.

Changes are checked with failure/retry, stale-presence, receipt, restart and
offline-queue regression tests. Those checks do not replace the live device proof.
Do not describe a staged build or an HTTP 201 as verified notification delivery.
