import {mountBottomNavigation} from './bottom-navigation.mjs';
export function mountMobileShell({ getTools, icon, toast }) {
  const nav = document.querySelector("#mobile-nav");
  const bottomBar=mountBottomNavigation({getTools,icon,toast});
  let authenticated = false,
    allowZoom = false,
    installPrompt = null,
    animation;
  const checkbox = document.querySelector("#allow-zoom");
  const install = document.querySelector("#install-app");
  const help = document.querySelector("#install-help");
  try {
    allowZoom = localStorage.getItem("desktop.allowPinchZoom") === "true";
  } catch {}
  function applyZoom() {
    checkbox.checked = allowZoom;
    document.querySelector("#settings-mobile-preview").textContent = allowZoom
      ? "Pinch zoom enabled"
      : "Pinch zoom off";
    document.documentElement.classList.toggle("allow-zoom", allowZoom);
    document.querySelector('meta[name="viewport"]').content = allowZoom
      ? "width=device-width, initial-scale=1, viewport-fit=cover"
      : "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover";
  }
  applyZoom();
  checkbox.addEventListener("change", () => {
    allowZoom = checkbox.checked;
    try {
      localStorage.setItem("desktop.allowPinchZoom", String(allowZoom));
    } catch {}
    applyZoom();
  });
  for (const type of ["gesturestart", "gesturechange"])
    document.addEventListener(
      type,
      (event) => {
        if (!allowZoom) event.preventDefault();
      },
      { passive: false },
    );
  document.addEventListener(
    "touchmove",
    (event) => {
      if (!allowZoom && event.touches.length > 1) event.preventDefault();
    },
    { passive: false },
  );
  // Keyboard: only browsers whose keyboard covers the page (iOS: the visual viewport shrinks, the window doesn't) get the app
  // squeezed into the visible area. Where the page itself resizes (Android Chrome, kiosk web views) nothing is done here:
  // squeezing again there pushed the box to the top and flashed on every keystroke (Dec 26). Closing always releases it,
  // and one late re-check catches a close the browser reports late or never.
  let recheck = 0, lastField = null, tallest = 0, shrunk = false;
  const root = document.documentElement;
  // Focusing a box scrolls the containers above it to bring it into view, even ones the user can't scroll (overflow
  // hidden), so after the keyboard closes the box stayed up with no way back down (Dec 26). Put them back on close.
  const unstick = () => {
    if (root.classList.contains("allow-zoom")) return;
    for (let el = lastField?.parentElement; el && el !== root; el = el.parentElement) {
      if (el.scrollTop && /hidden|clip/.test(getComputedStyle(el).overflowY)) el.scrollTop = 0;
    }
    if (window.scrollY) window.scrollTo(0, 0);
  };
  const keyboardUp = () => {
    const viewport = window.visualViewport;
    const typing = document.activeElement?.matches('input,textarea,select,[contenteditable="true"]');
    return Boolean(viewport && typing && window.innerHeight - viewport.height > 120);
  };
  function keyboard() {
    const viewport = window.visualViewport, opened = keyboardUp(), was = document.body.classList.contains("keyboard-open");
    const field = document.activeElement?.matches('input,textarea,select,[contenteditable="true"]') ? document.activeElement : null;
    if (field) lastField = field;
    const vh = viewport?.height ?? window.innerHeight; tallest = Math.max(tallest, vh);
    if (vh < tallest - 120) shrunk = true;
    else if (shrunk) { shrunk = false; unstick(); } // keyboard went away (back button keeps focus)
    if (!field && lastField) { unstick(); lastField = null; } // left the box (Send, tap away)
    if (opened !== was) document.body.classList.toggle("keyboard-open", opened);
    if (opened) {
      root.style.setProperty("--visible-height", `${viewport.height}px`);
      // iOS slides the visible area down when the keyboard opens; follow it so the app (messages + box) stays in view.
      if (window.scrollY) window.scrollTo(0, 0);
      root.style.setProperty("--vv-top", `${Math.max(0, viewport.offsetTop)}px`);
      clearTimeout(recheck); recheck = setTimeout(() => { if (!keyboardUp() && document.body.classList.contains("keyboard-open")) keyboard(); }, 400);
    } else if (was) {
      root.style.removeProperty("--visible-height"); root.style.removeProperty("--vv-top");
      if (window.scrollY && !root.classList.contains("allow-zoom")) window.scrollTo(0, 0); // don't leave the page slid up
    }
  }
  window.visualViewport?.addEventListener("resize", keyboard);
  window.visualViewport?.addEventListener("scroll", keyboard);
  window.addEventListener("resize", keyboard);
  window.addEventListener("orientationchange", () => { tallest = 0; shrunk = false; setTimeout(keyboard, 300); });
  document.addEventListener("focusin", keyboard);
  document.addEventListener("focusout", () => requestAnimationFrame(keyboard));
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
    install.hidden = false;
    help.textContent = "Install Desktop to launch it in its own app window.";
  });
  window.addEventListener("appinstalled", () => {
    install.hidden = true;
    installPrompt = null;
    help.textContent = "Desktop is installed.";
  });
  install.addEventListener("click", async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    install.disabled = true;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } finally {
      install.hidden = true;
      install.disabled = false;
    }
  });
  if (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone
  ) {
    help.textContent = "Desktop is running as an app.";
    install.hidden = true;
  }
  return {
    setAuthenticated(value) {
      authenticated = value;
      nav.hidden = !authenticated;
    },
    render(view,noteViews) {bottomBar.render(view,noteViews);},
    pinButton(tool) {return bottomBar.pinButton(tool);},
    transition() {
      if (
        document.documentElement.dataset.motion === "reduced" ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return;
      const main = document.querySelector("#main-content");
      animation?.cancel();
      animation = main.animate?.(
        [
          { opacity: 0.6, transform: "translateY(5px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 150, easing: "ease-out" },
      );
    },
  };
}
