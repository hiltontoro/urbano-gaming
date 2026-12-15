// Recovery holds no durable proof. Reloading or leaving requires verifying a new code.
// It uses UrbanoAuth's isolated, memory-only client, never the browser's current Gaming identity.
(() => {
  const request = document.getElementById("password-request");
  const verify = document.getElementById("password-verify");
  const save = document.getElementById("password-save");
  const status = document.getElementById("password-status");
  const restart = document.getElementById("password-restart");
  const done = document.getElementById("password-done");
  let busy = false;
  const message = (key, fallback, error = false) => {
    status.textContent = urbanoAuthText(key, fallback);
    status.dataset.error = String(error);
  };
  const failure = (result) => message(result.messageKey, result.message, true);
  function setBusy(value) {
    busy = value;
    document.querySelectorAll("button,input").forEach((el) => { el.disabled = value; });
  }
  function clearInputs() {
    document.getElementById("recovery-code").value = "";
    document.getElementById("new-password").value = "";
    document.getElementById("confirm-password").value = "";
  }
  function reset() {
    UrbanoAuth.cancelPasswordRecovery();
    clearInputs();
    request.hidden = false; verify.hidden = true; save.hidden = true; restart.hidden = true; done.hidden = true;
    status.textContent = "";
  }
  request.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = await UrbanoAuth.requestPasswordRecovery(document.getElementById("recovery-email").value);
      if (result.status === "error") { failure(result); return; }
      request.hidden = true; verify.hidden = false; restart.hidden = false;
      message("passwordEntry.sent", "If an account exists for that email, you'll receive a recovery code. Enter it here.");
    } finally { setBusy(false); }
  });
  verify.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = await UrbanoAuth.verifyPasswordRecovery(document.getElementById("recovery-code").value);
      clearInputs();
      if (result.status === "error") { failure(result); return; }
      verify.hidden = true; save.hidden = false;
      message("passwordEntry.chooseNew", "Email verified. Choose your new password.");
    } finally { setBusy(false); }
  });
  save.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const first = document.getElementById("new-password");
    const second = document.getElementById("confirm-password");
    if (first.value !== second.value) { clearInputs(); message("passwordEntry.mismatch", "Passwords do not match.", true); return; }
    setBusy(true);
    try {
      const result = await UrbanoAuth.setRecoveredPassword(first.value);
      clearInputs();
      if (result.status === "error") { failure(result); return; }
      save.hidden = true; restart.hidden = true; done.hidden = false;
      message("passwordEntry.saved", "Password saved. You can now log in with your email and password.");
    } finally { clearInputs(); setBusy(false); }
  });
  restart.addEventListener("click", reset);
  window.addEventListener("pagehide", () => { UrbanoAuth.cancelPasswordRecovery(); clearInputs(); });
  window.addEventListener("pageshow", (event) => { if (event.persisted) reset(); });
})();
