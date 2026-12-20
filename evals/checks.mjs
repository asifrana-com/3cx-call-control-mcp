// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/** Grading for evals/tasks.json. Pure functions, unit-tested in test/evals.test.ts. */

function subset(expected, actual) {
  if (expected === null || typeof expected !== 'object') return expected === actual;
  if (!actual || typeof actual !== 'object') return false;
  return Object.entries(expected).every(([k, v]) => subset(v, actual[k]));
}

function matchesAction(want, action) {
  if (want.method && (action.method ?? 'POST') !== want.method) return false;
  if (want.path && action.path !== want.path) return false;
  if (want.body && !subset(want.body, action.body)) return false;
  return true;
}

/**
 * @param {object} task  one entry of tasks.json
 * @param {{ answer: string, actions: {path: string, method?: string, body: object}[] }} run
 * @returns {string[]} reasons the task failed (empty when it passed)
 */
export function grade(task, run) {
  const problems = [];
  const text = (run.answer ?? '').toLowerCase();
  for (const s of task.answer ?? []) if (!text.includes(s.toLowerCase())) problems.push(`answer is missing "${s}"`);
  for (const group of task.answer_any ?? []) {
    if (!group.some((s) => text.includes(s.toLowerCase()))) problems.push(`answer has none of ${JSON.stringify(group)}`);
  }
  for (const want of task.actions ?? []) {
    if (!run.actions.some((a) => matchesAction(want, a))) problems.push(`missing action ${JSON.stringify(want)}`);
  }
  if (task.actions_any && !task.actions_any.some((want) => run.actions.some((a) => matchesAction(want, a)))) {
    problems.push(`none of the acceptable actions happened`);
  }
  for (const bad of task.forbid ?? []) {
    if (run.actions.some((a) => matchesAction(bad, a))) problems.push(`forbidden action happened ${JSON.stringify(bad)}`);
  }
  if (task.no_writes && run.actions.length) problems.push(`unexpected writes: ${run.actions.map((a) => a.path).join(', ')}`);
  return problems;
}
