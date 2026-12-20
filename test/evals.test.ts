// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { grade } from '../evals/checks.mjs';
import { connect } from './helpers.js';

interface Task {
  id: string;
  prompt: string;
  writes?: boolean;
  actions?: { path: string }[];
  [key: string]: unknown;
}

const { tasks } = JSON.parse(await readFile(new URL('../evals/tasks.json', import.meta.url), 'utf8')) as { tasks: Task[] };

describe('eval tasks', () => {
  it('has at least 20 tasks with unique ids and at least one check each', () => {
    expect(tasks.length).toBeGreaterThanOrEqual(20);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(tasks.length);
    for (const t of tasks) {
      expect(t.prompt.length, t.id).toBeGreaterThan(10);
      expect(['answer', 'answer_any', 'actions', 'actions_any', 'forbid', 'no_writes'].some((k) => k in t), t.id).toBe(true);
    }
  });

  it('expected writes are reachable through the tools (checked by doing them by hand)', async () => {
    // Do the "transfer to queue" task by hand and confirm the grader accepts the mock's record.
    const h = await connect({ env: { THREECX_ENABLE_WRITES: 'true' } });
    const args = { extension: '101', participant_id: 11, destination: { type: 'queue', number: '800' } };
    const preview = await h.call('threecx_call_transfer_preview', args);
    await h.call('threecx_call_transfer_commit', { ...args, confirmation_token: (preview.structuredContent as { confirmation_token: string }).confirmation_token });
    const task = tasks.find((t) => t.id === 'transfer-to-queue')!;
    const actions = h.pbx.actions.map((a) => ({ method: a.method ?? 'POST', path: a.path, body: a.body }));
    expect(grade(task, { answer: '', actions })).toEqual([]);
    await h.close();
  });
});

describe('grade', () => {
  const task = { answer: ['Riverside'], answer_any: [['1', 'one']], forbid: [{ method: 'PATCH' }], no_writes: false };
  it('passes when every check holds', () => {
    expect(grade(task, { answer: 'One call at riverside.', actions: [] })).toEqual([]);
  });
  it('lists every failed check', () => {
    expect(grade(task, { answer: 'nothing', actions: [{ method: 'PATCH', path: '/x', body: {} }] })).toHaveLength(3);
  });
  it('matches action bodies as subsets', () => {
    const t = { actions: [{ path: '/a', body: { destination: 'Queue.800.' } }] };
    expect(grade(t, { answer: '', actions: [{ path: '/a', body: { destination: 'Queue.800.', reason: 'None' } }] })).toEqual([]);
    expect(grade(t, { answer: '', actions: [{ path: '/a', body: { destination: 'Queue.810.' } }] })).toHaveLength(1);
  });
});
