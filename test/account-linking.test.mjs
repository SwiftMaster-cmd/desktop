import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  summarizeAuthProviders,
  validateLinkPassword,
  runAccountLinkAction,
} from "../public/account-linking.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("summarizeAuthProviders covers signed-out, Google-only, password-only, and linked states", () => {
  const out = summarizeAuthProviders(null);
  assert.equal(out.signedIn, false);
  assert.equal(out.previewText, "Sign-in and access");

  const googleOnly = summarizeAuthProviders({
    uid: "u1",
    email: "owner@gmail.com",
    providerData: [{ providerId: "google.com", email: "owner@gmail.com" }],
  });
  assert.equal(googleOnly.signedIn, true);
  assert.equal(googleOnly.hasGoogle, true);
  assert.equal(googleOnly.hasPassword, false);
  assert.equal(googleOnly.linkedBoth, false);
  assert.equal(googleOnly.previewText, "Google only · add password");

  const passOnly = summarizeAuthProviders({
    uid: "u2",
    email: "manual@example.com",
    providerData: [{ providerId: "password", email: "manual@example.com" }],
  });
  assert.equal(passOnly.hasGoogle, false);
  assert.equal(passOnly.hasPassword, true);
  assert.equal(passOnly.previewText, "Password only · link Google");

  const both = summarizeAuthProviders({
    uid: "u1",
    email: "owner@gmail.com",
    providerData: [
      { providerId: "google.com", email: "owner@gmail.com" },
      { providerId: "password", email: "owner@gmail.com" },
    ],
  });
  assert.equal(both.linkedBoth, true);
  assert.equal(both.previewText, "Google + Password synced");
});

test("validateLinkPassword enforces email, length, and matching confirmation", () => {
  assert.throws(
    () => validateLinkPassword({ email: "not-an-email", password: "longpassword123", confirmPassword: "longpassword123" }),
    /valid email/i,
  );
  assert.throws(
    () => validateLinkPassword({ email: "owner@gmail.com", password: "short", confirmPassword: "short" }),
    /10–256/,
  );
  assert.throws(
    () => validateLinkPassword({ email: "owner@gmail.com", password: "longpassword123", confirmPassword: "differentpassword" }),
    /don’t match/i,
  );
  const ok = validateLinkPassword({
    email: " owner@gmail.com ",
    password: "strong-password-123",
    confirmPassword: "strong-password-123",
  });
  assert.deepEqual(ok, { email: "owner@gmail.com", password: "strong-password-123" });
});

test("runAccountLinkAction links Google from a manual account and explains credential-already-in-use", async () => {
  const passOnly = summarizeAuthProviders({
    uid: "u2",
    email: "manual@example.com",
    providerData: [{ providerId: "password", email: "manual@example.com" }],
  });

  const linked = await runAccountLinkAction({
    state: passOnly,
    mode: "link-google",
    api: {
      linkGoogle: async () =>
        summarizeAuthProviders({
          uid: "u2",
          email: "manual@example.com",
          providerData: [
            { providerId: "password", email: "manual@example.com" },
            { providerId: "google.com", email: "owner@gmail.com" },
          ],
        }),
    },
  });
  assert.equal(linked.linkedBoth, true);

  await assert.rejects(
    () =>
      runAccountLinkAction({
        state: passOnly,
        mode: "link-google",
        api: {
          linkGoogle: async () => {
            const err = new Error("Already in use");
            err.code = "auth/credential-already-in-use";
            throw err;
          },
        },
      }),
    /Add manual password login in Settings → Account/i,
  );
});

test("runAccountLinkAction links and updates password with automatic Google reauth retry", async () => {
  const googleOnly = summarizeAuthProviders({
    uid: "u1",
    email: "owner@gmail.com",
    providerData: [{ providerId: "google.com", email: "owner@gmail.com" }],
  });

  let attempts = 0;
  let reauthed = 0;
  const afterLink = await runAccountLinkAction({
    state: googleOnly,
    mode: "link-password",
    email: "owner@gmail.com",
    password: "my-new-password-123",
    confirmPassword: "my-new-password-123",
    api: {
      linkPassword: async () => {
        attempts++;
        if (attempts === 1) {
          const err = new Error("Recent login required");
          err.code = "auth/requires-recent-login";
          throw err;
        }
        return summarizeAuthProviders({
          uid: "u1",
          email: "owner@gmail.com",
          providerData: [
            { providerId: "google.com", email: "owner@gmail.com" },
            { providerId: "password", email: "owner@gmail.com" },
          ],
        });
      },
      reauthWithGoogle: async () => {
        reauthed++;
      },
    },
  });
  assert.equal(attempts, 2);
  assert.equal(reauthed, 1);
  assert.equal(afterLink.linkedBoth, true);

  let updated = 0;
  await runAccountLinkAction({
    state: afterLink,
    mode: "update-password",
    password: "updated-password-456",
    confirmPassword: "updated-password-456",
    api: {
      updatePassword: async () => {
        updated++;
        return afterLink;
      },
    },
  });
  assert.equal(updated, 1);
});

test("Settings markup and Firebase client wire account linking cleanly", async () => {
  const [html, app, fb] = await Promise.all([
    readFile(resolve(root, "public/index.html"), "utf8"),
    readFile(resolve(root, "public/app.mjs"), "utf8"),
    readFile(resolve(root, "client/firebase.mjs"), "utf8"),
  ]);
  assert.ok(html.includes('id="account-settings"'));
  assert.ok(html.includes('id="account-linking"'));
  assert.ok(app.includes("mountAccountLinking"));
  assert.ok(app.includes("linkGoogleAccount"));
  assert.ok(app.includes("linkPasswordAccount"));
  assert.ok(fb.includes("export async function linkGoogleAccount"));
  assert.ok(fb.includes("export async function linkPasswordAccount"));
  assert.ok(fb.includes("export async function updatePasswordAccount"));
  assert.ok(fb.includes("linkWithCredential"));
  assert.ok(fb.includes("linkWithPopup"));
});
