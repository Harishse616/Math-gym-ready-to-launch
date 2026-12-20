"use strict";

window.quickSumReady.then(({ user, blocked }) => {
  if (blocked || !user) return;
  const form = document.getElementById("profile-form");
  const nameInput = document.getElementById("name");
  const emailInput = document.getElementById("email");
  const gradeInput = document.getElementById("grade");
  const feedback = document.getElementById("profile-feedback");
  const submitButton = document.getElementById("profile-submit");

  nameInput.value = user.name;
  emailInput.value = user.email;
  gradeInput.value = String(user.grade);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showStatus(feedback, "");
    submitButton.disabled = true;
    try {
      const result = await window.quickSumApi("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({ name: nameInput.value, grade: Number(gradeInput.value) }),
      });
      nameInput.value = result.user.name;
      showStatus(feedback, "Profile updated. Your earlier progress is unchanged.");
    } catch (error) {
      showStatus(feedback, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });
});
