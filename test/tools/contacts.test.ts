// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { connect, errorOf, structured, type Harness } from '../helpers.js';

const WRITES = { THREECX_ENABLE_WRITES: 'true' };
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('threecx_contact_create', () => {
  it('adds a contact with mapped fields', async () => {
    h = await connect({ env: WRITES });
    const r = structured<{ contact: { id: number; phones: { mobile: string } }; summary: string }>(
      await h.call('threecx_contact_create', { first_name: 'Robin', last_name: 'Example', company: 'Lakeside Dental', mobile: '+1 555 0123', email: 'robin@lakeside.example' }),
    );
    expect(r.contact.phones.mobile).toBe('+1 555 0123');
    expect(r.summary).toMatch(/Added #\d+ Robin Example, Lakeside Dental/);
    expect(h.pbx.actions.at(-1)).toMatchObject({
      method: 'POST',
      body: { FirstName: 'Robin', LastName: 'Example', CompanyName: 'Lakeside Dental', PhoneNumber: '+1 555 0123', Email: 'robin@lakeside.example' },
    });
  });

  it('refuses a duplicate phone number and names the existing contact', async () => {
    h = await connect({ env: WRITES });
    const e = errorOf(await h.call('threecx_contact_create', { first_name: 'Dana', business: '(555) 0100' }));
    expect(e.cause).toContain('#1 Dana Example, Riverside Café');
    expect(e.next_step).toMatch(/contact_id 1/);
    expect(h.pbx.actions).toHaveLength(0);
    const ok = await h.call('threecx_contact_create', { first_name: 'Dana', business: '(555) 0100', allow_duplicate: true });
    expect(ok.isError).toBeFalsy();
  });

  it('refuses a duplicate email', async () => {
    h = await connect({ env: WRITES });
    expect(errorOf(await h.call('threecx_contact_create', { first_name: 'J', email: 'JAMIE@example.com' })).cause).toContain('#4 Jamie Placeholder');
  });

  it('needs a name and a way to reach them', async () => {
    h = await connect({ env: WRITES });
    expect(errorOf(await h.call('threecx_contact_create', { mobile: '+1 555 0123' })).cause).toMatch(/name or company/);
    expect(errorOf(await h.call('threecx_contact_create', { first_name: 'Robin' })).cause).toMatch(/phone number or an email/);
    expect((await h.call('threecx_contact_create', { first_name: 'Robin', email: 'not-an-email' })).isError).toBe(true);
  });
});

describe('threecx_contact_update', () => {
  it('changes only given fields and reports before and after', async () => {
    h = await connect({ env: WRITES });
    const r = structured<{ changed: { field: string; before?: string; after?: string }[] }>(
      await h.call('threecx_contact_update', { contact_id: 2, mobile: '+1 555 0144', department: '', title: undefined }),
    );
    expect(r.changed).toEqual([
      { field: 'department', before: 'Orders' },
      { field: 'mobile', after: '+1 555 0144' },
    ]);
    expect(h.pbx.actions.at(-1)).toEqual({ path: '/xapi/v1/Contacts(2)', method: 'PATCH', body: { PhoneNumber: '+1 555 0144', Department: null } });
  });

  it('does nothing when values are unchanged', async () => {
    h = await connect({ env: WRITES });
    const r = structured<{ changed: unknown[]; summary: string }>(await h.call('threecx_contact_update', { contact_id: 1, first_name: 'Dana' }));
    expect(r.changed).toEqual([]);
    expect(h.pbx.actions).toHaveLength(0);
  });

  it('refuses synced contacts, unknown IDs and empty updates', async () => {
    h = await connect({ env: WRITES });
    expect(errorOf(await h.call('threecx_contact_update', { contact_id: 3, title: 'Lead buyer' })).cause).toMatch(/synced from M365/);
    expect(errorOf(await h.call('threecx_contact_update', { contact_id: 42, title: 'x' })).field).toBe('contact_id');
    expect(errorOf(await h.call('threecx_contact_update', { contact_id: 1 })).cause).toMatch(/No fields/);
  });

  it('will not leave a contact without a name', async () => {
    h = await connect({ env: WRITES });
    expect(errorOf(await h.call('threecx_contact_update', { contact_id: 4, first_name: '', last_name: '' })).cause).toMatch(/without a name/);
  });
});
