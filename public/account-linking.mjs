// Account sign-in linking: lets one Firebase account (same UID & data) accept both Google and Email/Password sign-in.
export function summarizeAuthProviders(user) {
  if (!user) {
    return {
      signedIn: false,
      uid: null,
      email: "",
      hasGoogle: false,
      hasPassword: false,
      linkedBoth: false,
      googleEmail: "",
      passwordEmail: "",
      providers: [],
      previewText: "Sign-in and access",
    };
  }
  const list = Array.isArray(user.providerData) ? user.providerData : [];
  const providers = [...new Set(list.map((p) => p?.providerId).filter(Boolean))];
  const googleEntry = list.find((p) => p?.providerId === "google.com") ?? null;
  const passwordEntry = list.find((p) => p?.providerId === "password") ?? null;
  const hasGoogle = Boolean(googleEntry);
  const hasPassword = Boolean(passwordEntry);
  const linkedBoth = hasGoogle && hasPassword;
  const email = String(user.email || googleEntry?.email || passwordEntry?.email || "").trim();
  const previewText = linkedBoth
    ? "Google + Password synced"
    : hasGoogle
      ? "Google only · add password"
      : hasPassword
        ? "Password only · link Google"
        : "Sign-in and access";
  return {
    signedIn: true,
    uid: user.uid ?? null,
    email,
    hasGoogle,
    hasPassword,
    linkedBoth,
    googleEmail: String(googleEntry?.email || "").trim(),
    passwordEmail: String(passwordEntry?.email || "").trim(),
    providers,
    previewText,
  };
}

export function validateLinkPassword({ email = "", password = "", confirmPassword = "", requireEmail = true } = {}) {
  const cleanEmail = String(email).trim();
  if (requireEmail && (!cleanEmail || cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))) {
    throw new Error("Enter a valid email address.");
  }
  const pass = String(password);
  if (pass.length < 10 || pass.length > 256) {
    throw new Error("Use a password with 10–256 characters.");
  }
  if (pass !== String(confirmPassword)) {
    throw new Error("The passwords don’t match.");
  }
  return { email: cleanEmail, password: pass };
}

function errorCodeOf(error) {
  return String(error?.code ?? "")
    .replace(/^auth\//, "")
    .toLowerCase()
    .replaceAll("_", "-");
}

export async function runAccountLinkAction({ state, mode, email = "", password = "", confirmPassword = "", api }) {
  if (!state?.signedIn) throw new Error("Sign in to manage linked login methods.");
  if (mode === "link-google") {
    if (state.hasGoogle) throw new Error("Google is already linked to this account.");
    try {
      return await api.linkGoogle();
    } catch (error) {
      const code = errorCodeOf(error);
      if (code === "credential-already-in-use" || code === "email-already-in-use") {
        throw new Error(
          "That Google account already has its own Desktop data. To sync both logins to your Google data, sign in with Google once (in Chrome or on your laptop) and use Add manual password login in Settings → Account.",
        );
      }
      throw error;
    }
  }
  if (mode === "link-password") {
    if (state.hasPassword) throw new Error("Manual email & password login is already linked.");
    const creds = validateLinkPassword({ email, password, confirmPassword, requireEmail: true });
    try {
      return await api.linkPassword(creds);
    } catch (error) {
      if (errorCodeOf(error) === "requires-recent-login" && state.hasGoogle && api.reauthWithGoogle) {
        await api.reauthWithGoogle();
        return await api.linkPassword(creds);
      }
      throw error;
    }
  }
  if (mode === "update-password") {
    if (!state.hasPassword) throw new Error("Add a manual password login first.");
    const { password: nextPassword } = validateLinkPassword({ password, confirmPassword, requireEmail: false });
    try {
      return await api.updatePassword({ password: nextPassword });
    } catch (error) {
      if (errorCodeOf(error) === "requires-recent-login" && state.hasGoogle && api.reauthWithGoogle) {
        await api.reauthWithGoogle();
        return await api.updatePassword({ password: nextPassword });
      }
      throw error;
    }
  }
  throw new Error("Unknown account linking action.");
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountAccountLinking({
  root,
  previewEl = null,
  getState,
  linkGoogle,
  linkPassword,
  updatePassword,
  busy = async (button, work) => {
    if (button) button.disabled = true;
    try {
      return await work();
    } finally {
      if (button) button.disabled = false;
    }
  },
}) {
  if (!root) return { refresh: async () => {} };
  let current = summarizeAuthProviders(null);
  let statusText = "";
  let statusTone = "";

  function setStatus(text, tone = "") {
    statusText = text;
    statusTone = tone;
    const statusEl = root.querySelector(".account-link-status");
    if (statusEl) {
      statusEl.textContent = text;
      statusEl.dataset.tone = tone;
      statusEl.hidden = !text;
    }
  }

  function render() {
    root.hidden = !current.signedIn;
    if (previewEl) previewEl.textContent = current.previewText;
    root.replaceChildren();
    if (!current.signedIn) return;

    const header = el("div", "account-link-head");
    const who = el("div", "account-link-who");
    who.append(
      el("span", "account-link-label", "Signed in as"),
      el("strong", "account-link-email", current.email || "Desktop account"),
    );
    const pills = el("div", "account-link-pills");
    const gPill = el("span", "account-link-pill", current.hasGoogle ? "Google · Linked" : "Google · Off");
    gPill.dataset.linked = String(current.hasGoogle);
    const pPill = el("span", "account-link-pill", current.hasPassword ? "Password · Linked" : "Password · Off");
    pPill.dataset.linked = String(current.hasPassword);
    pills.append(gPill, pPill);
    header.append(who, pills);
    root.append(header);

    if (current.linkedBoth) {
      const synced = el(
        "p",
        "account-link-synced",
        `Google (${current.googleEmail || current.email}) and manual password (${current.passwordEmail || current.email}) both open this exact account and stay synced.`,
      );
      root.append(synced);
    }

    if (!current.hasGoogle) {
      const box = el("div", "account-link-box");
      box.append(
        el("strong", "account-link-title", "Link with Google"),
        el(
          "p",
          "muted",
          "Connect a Google login so both sign-ins open this same account. If your Google account already has your Desktop data, sign in with Google in Chrome once and add a password login there instead.",
        ),
      );
      const actions = el("div", "settings-actions");
      const btn = el("button", "button primary", "Link with Google");
      btn.type = "button";
      btn.id = "account-link-google";
      btn.addEventListener("click", async () => {
        setStatus("");
        try {
          current = await busy(btn, () =>
            runAccountLinkAction({
              state: current,
              mode: "link-google",
              api: { linkGoogle },
            }),
          );
          render();
          setStatus("Google linked. Both logins now sync to this account.", "ok");
        } catch (error) {
          setStatus(error.message || "Could not link Google.", "error");
        }
      });
      actions.append(btn);
      box.append(actions);
      root.append(box);
    }

    if (!current.hasPassword) {
      const form = el("form", "account-link-box account-link-form");
      form.id = "account-link-password-form";
      form.append(
        el("strong", "account-link-title", "Add manual password login"),
        el(
          "p",
          "muted",
          "Set an email + password for this same Google account so Web Kiosk and manual login share all your existing data.",
        ),
      );

      const emailLabel = el("label", "organizer-field", "Manual login email");
      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.id = "account-link-email";
      emailInput.autocomplete = "email";
      emailInput.maxLength = 254;
      emailInput.required = true;
      emailInput.value = current.email;
      emailLabel.append(emailInput);

      const passLabel = el("label", "organizer-field", "Password (10+ characters)");
      const passInput = document.createElement("input");
      passInput.type = "password";
      passInput.id = "account-link-password";
      passInput.autocomplete = "new-password";
      passInput.minLength = 10;
      passInput.maxLength = 256;
      passInput.required = true;
      passLabel.append(passInput);

      const confirmLabel = el("label", "organizer-field", "Confirm password");
      const confirmInput = document.createElement("input");
      confirmInput.type = "password";
      confirmInput.id = "account-link-confirm";
      confirmInput.autocomplete = "new-password";
      confirmInput.minLength = 10;
      confirmInput.maxLength = 256;
      confirmInput.required = true;
      confirmLabel.append(confirmInput);

      const actions = el("div", "settings-actions");
      const saveBtn = el("button", "button primary", "Save password login");
      saveBtn.type = "submit";
      saveBtn.id = "account-link-password-save";
      actions.append(saveBtn);

      form.append(emailLabel, passLabel, confirmLabel, actions);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        setStatus("");
        try {
          current = await busy(saveBtn, () =>
            runAccountLinkAction({
              state: current,
              mode: "link-password",
              email: emailInput.value,
              password: passInput.value,
              confirmPassword: confirmInput.value,
              api: { linkPassword },
            }),
          );
          passInput.value = "";
          confirmInput.value = "";
          render();
          setStatus("Manual password login linked. Sign in with this email + password in Web Kiosk.", "ok");
        } catch (error) {
          setStatus(error.message || "Could not add password login.", "error");
        }
      });
      root.append(form);
    } else if (updatePassword) {
      const details = el("details", "account-link-update");
      details.append(el("summary", "", "Change manual password"));
      const form = el("form", "account-link-form");
      form.id = "account-update-password-form";

      const passLabel = el("label", "organizer-field", "New password (10+ characters)");
      const passInput = document.createElement("input");
      passInput.type = "password";
      passInput.id = "account-update-password";
      passInput.autocomplete = "new-password";
      passInput.minLength = 10;
      passInput.maxLength = 256;
      passInput.required = true;
      passLabel.append(passInput);

      const confirmLabel = el("label", "organizer-field", "Confirm new password");
      const confirmInput = document.createElement("input");
      confirmInput.type = "password";
      confirmInput.id = "account-update-confirm";
      confirmInput.autocomplete = "new-password";
      confirmInput.minLength = 10;
      confirmInput.maxLength = 256;
      confirmInput.required = true;
      confirmLabel.append(confirmInput);

      const actions = el("div", "settings-actions");
      const saveBtn = el("button", "button secondary", "Update password");
      saveBtn.type = "submit";
      saveBtn.id = "account-update-password-save";
      actions.append(saveBtn);

      form.append(passLabel, confirmLabel, actions);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        setStatus("");
        try {
          current = await busy(saveBtn, () =>
            runAccountLinkAction({
              state: current,
              mode: "update-password",
              password: passInput.value,
              confirmPassword: confirmInput.value,
              api: { updatePassword },
            }),
          );
          passInput.value = "";
          confirmInput.value = "";
          render();
          setStatus("Manual password updated.", "ok");
        } catch (error) {
          setStatus(error.message || "Could not update password.", "error");
        }
      });
      details.append(form);
      root.append(details);
    }

    const statusEl = el("p", "account-link-status", statusText);
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");
    statusEl.dataset.tone = statusTone;
    statusEl.hidden = !statusText;
    root.append(statusEl);
  }

  async function refresh() {
    try {
      current = await getState();
    } catch {
      current = summarizeAuthProviders(null);
    }
    render();
    return current;
  }

  return { refresh, render };
}
