"use strict";

window.quickSumReady.then(({ user }) => {
  if (user) {
    window.location.replace("/");
    return;
  }

  const loginForm = document.getElementById("login-form");
  const signupForm = document.getElementById("signup-form");
  const form = loginForm || signupForm;
  if (!form) return;

  const feedback = document.getElementById("auth-feedback");
  const submitButton = document.getElementById("auth-submit");
  const isSignup = Boolean(signupForm);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showStatus(feedback, "");
    submitButton.disabled = true;
    const formData = new FormData(form);
    const body = isSignup
      ? {
          name: formData.get("name"),
          email: formData.get("email"),
          password: formData.get("password"),
          grade: Number(formData.get("grade")),
        }
      : {
          email: formData.get("email"),
          password: formData.get("password"),
        };

    try {
      const result = await window.quickSumApi(isSignup ? "/api/signup" : "/api/login", {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (isSignup && result.confirmationRequired) {
        showStatus(feedback, "Check your email to confirm your account, then sign in.");
        submitButton.disabled = false;
        return;
      }
      window.location.replace("/");
    } catch (error) {
      showStatus(feedback, error.message, true);
      submitButton.disabled = false;
    }
  });
});
