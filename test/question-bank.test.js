"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const questionBank = require("../public/question-bank");

test("question bank contains only parsed questions from the uploaded PDF", () => {
  const operations = {
    "+": { name: "add", answer: (left, right) => left + right },
    "-": { name: "subtract", answer: (left, right) => left - right },
    x: { name: "multiply", answer: (left, right) => left * right },
    "÷": { name: "divide", answer: (left, right) => left / right },
  };
  const counts = { add: 0, subtract: 0, multiply: 0, divide: 0 };

  assert.equal(questionBank.length, 499);
  for (const question of questionBank) {
    const match = /^(\d+)([+\-x÷])(\d+)$/.exec(question.prompt);
    assert.ok(match, `Unexpected prompt: ${question.prompt}`);
    const [, firstText, symbol, secondText] = match;
    const first = Number(firstText);
    const second = Number(secondText);
    const operation = operations[symbol];
    assert.equal(question.operation, operation.name);
    assert.equal(question.answer, operation.answer(first, second));
    assert.ok(Number.isInteger(question.sourcePage) && question.sourcePage >= 1 && question.sourcePage <= 12);
    counts[question.operation] += 1;
  }

  assert.deepEqual(counts, { add: 72, subtract: 54, multiply: 163, divide: 210 });
});
