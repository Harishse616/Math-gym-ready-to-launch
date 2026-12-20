"use strict";

async function apiRequest(url, options = {}) {
  const headers = { ...options.headers };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: "same-origin",
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    if (response.ok) throw new Error("The server returned an unreadable response.");
  }
  if (!response.ok) {
    const error = new Error(payload.error || "The request could not be completed.");
    error.status = response.status;
    throw error;
  }
  return payload;
}

function showStatus(element, message, isError = false) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("error", isError);
}

window.quickSumApi = apiRequest;
window.quickSumStatus = showStatus;
window.quickSumReady = (async () => {
  const guestNav = document.getElementById("guest-nav");
  const userNav = document.getElementById("user-nav");
  const status = document.getElementById("global-status");
  const logoutButton = document.getElementById("logout-button");
  let user = null;
  let needsSignIn = false;

  try {
    const result = await apiRequest("/api/me");
    user = result.user;
    needsSignIn = !user;
  } catch (error) {
    needsSignIn = error.status === 401;
    if (error.status !== 401) showStatus(status, error.message, true);
  }

  if (guestNav) guestNav.classList.toggle("hidden", Boolean(user));
  if (userNav) userNav.classList.toggle("hidden", !user);

  if (document.body.dataset.authRequired === "true" && needsSignIn) {
    window.location.replace("/login.html");
    return { user: null, blocked: true };
  }

  if (logoutButton) {
    logoutButton.addEventListener("click", async () => {
      logoutButton.disabled = true;
      try {
        await apiRequest("/api/logout", { method: "POST", body: "{}" });
        window.location.replace("/login.html");
      } catch (error) {
        logoutButton.disabled = false;
        showStatus(status, error.message, true);
      }
    });
  }

  return { user, blocked: false };
})();
