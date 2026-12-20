"use strict";

const ROUND_SECONDS = 60;
const questionBank = Array.isArray(window.mathGymQuestionBank) ? window.mathGymQuestionBank : [];
const timeDisplay = document.getElementById("time");
const scoreDisplay = document.getElementById("score");
const attemptedDisplay = document.getElementById("attempted");
const problemDisplay = document.getElementById("problem");
const promptDisplay = document.getElementById("prompt");
const feedbackDisplay = document.getElementById("feedback");
const answerInput = document.getElementById("answer");
const answerForm = document.getElementById("answer-form");
const submitButton = document.getElementById("submit");
const startButton = document.getElementById("start");
const timerProgress = document.getElementById("timer-progress");
const progressTrack = document.querySelector(".timer-track");
const globalStatus = document.getElementById("global-status");

let secondsLeft = ROUND_SECONDS;
let score = 0;
let attempted = 0;
let correctAnswer = 0;
let currentOperation = "add";
let currentStreak = 0;
let bestStreak = 0;
let operationBreakdown = null;
let timerId = null;
let startedAt = 0;
let gradeAtStart = 5;
let isRunning = false;
let unsavedRound = null;
let questionDeck = [];

function shuffleQuestionDeck() {
  questionDeck = [...questionBank];
  for (let index = questionDeck.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [questionDeck[index], questionDeck[swapIndex]] = [questionDeck[swapIndex], questionDeck[index]];
  }
}

function makeQuestion() {
  const question = questionDeck.pop();
  if (!question) {
    void finishRound(false, true);
    return;
  }

  currentOperation = question.operation;
  correctAnswer = question.answer;
  problemDisplay.textContent = `${question.prompt} = ?`;
  answerInput.value = "";
  answerInput.focus();
}

function updateTimer() {
  timeDisplay.textContent = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  timerProgress.style.width = `${(secondsLeft / ROUND_SECONDS) * 100}%`;
  timerProgress.classList.toggle("low", secondsLeft <= 10);
  progressTrack.setAttribute("aria-valuenow", String(secondsLeft));
}

async function saveRound() {
  if (!unsavedRound) return;
  startButton.disabled = true;
  startButton.textContent = "Saving…";
  window.quickSumStatus(feedbackDisplay, "Saving your challenge…");
  try {
    await window.quickSumApi("/api/rounds", {
      method: "POST",
      body: JSON.stringify(unsavedRound),
    });
    unsavedRound = null;
    window.quickSumStatus(feedbackDisplay, "Challenge saved to your progress.");
    startButton.textContent = "Try again";
  } catch (error) {
    window.quickSumStatus(feedbackDisplay, `${error.message} Your challenge is still here to retry.`, true);
    startButton.textContent = "Retry save";
  } finally {
    startButton.disabled = false;
  }
}

async function finishRound(timedOut = false, bankComplete = false) {
  if (!isRunning) return;
  clearInterval(timerId);
  timerId = null;
  isRunning = false;
  answerInput.disabled = true;
  submitButton.disabled = true;
  if (timedOut) {
    secondsLeft = 0;
    updateTimer();
  }
  problemDisplay.textContent = timedOut ? "Time’s up!" : "Round finished!";
  promptDisplay.textContent = timedOut
    ? "Your one-minute round is complete."
    : bankComplete
      ? "You have answered every question in your uploaded bank."
      : "Your round is saved to your progress.";
  unsavedRound = {
    idempotencyKey: crypto.randomUUID(),
    grade: gradeAtStart,
    score,
    attempted,
    bestStreak,
    operationBreakdown,
    durationSeconds: Math.max(1, Math.min(ROUND_SECONDS, Math.round((Date.now() - startedAt) / 1000))),
  };
  await saveRound();
}

function startRound() {
  secondsLeft = ROUND_SECONDS;
  score = 0;
  attempted = 0;
  currentStreak = 0;
  bestStreak = 0;
  operationBreakdown = {
    add: { correct: 0, attempted: 0 },
    subtract: { correct: 0, attempted: 0 },
    multiply: { correct: 0, attempted: 0 },
    divide: { correct: 0, attempted: 0 },
  };
  scoreDisplay.textContent = "0";
  attemptedDisplay.textContent = "0";
  updateTimer();
  window.quickSumStatus(feedbackDisplay, "");
  const readyState = window.quickSumReady;
  readyState.then(({ user }) => {
    if (!user || isRunning) return;
    gradeAtStart = user.grade;
    startedAt = Date.now();
    isRunning = true;
    promptDisplay.textContent = "Solve as many as you can";
    answerInput.disabled = false;
    submitButton.disabled = false;
    startButton.textContent = "Finish round";
    shuffleQuestionDeck();
    makeQuestion();
    timerId = setInterval(() => {
      secondsLeft = Math.max(0, ROUND_SECONDS - Math.floor((Date.now() - startedAt) / 1000));
      updateTimer();
      if (secondsLeft === 0) finishRound(true);
    }, 250);
  });
}

window.quickSumReady.then(({ user, blocked }) => {
  if (blocked || !user) return;
  if (questionBank.length === 0) {
    startButton.disabled = true;
    window.quickSumStatus(globalStatus, "The uploaded question bank could not be loaded. Refresh and try again.", true);
    return;
  }
  document.getElementById("welcome").textContent = `Ready, ${user.name}? Let’s get quicker.`;

  answerForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!isRunning || answerInput.value.trim() === "") return;
    attempted += 1;
    attemptedDisplay.textContent = String(attempted);
    operationBreakdown[currentOperation].attempted += 1;

    if (Number(answerInput.value) === correctAnswer) {
      score += 1;
      operationBreakdown[currentOperation].correct += 1;
      currentStreak += 1;
      bestStreak = Math.max(bestStreak, currentStreak);
      scoreDisplay.textContent = String(score);
      window.quickSumStatus(feedbackDisplay, "Correct! Keep it up.");
    } else {
      currentStreak = 0;
      window.quickSumStatus(feedbackDisplay, "Not quite—try the next one.", true);
    }
    makeQuestion();
  });

  startButton.addEventListener("click", () => {
    if (isRunning) {
      finishRound();
    } else if (unsavedRound) {
      saveRound();
    } else {
      startRound();
    }
  });
});
