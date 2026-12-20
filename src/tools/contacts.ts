// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * The company phonebook (3CX "Contacts"): search, create and update.
 */

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { odataString, ThreeCxHttpError, type ThreeCxClient } from '../client.js';
import { readOnlyTool, writeTool } from '../lib/annotations.js';
import { ToolInputError } from '../lib/errors.js';
import { cleanText, cursorSchema, decodeCursor, encodeCursor, limitSchema, okResult, responseFormatSchema, UNTRUSTED_NOTICE } from '../lib/format.js';
import { phonesMatch, runTool, stripUndefined, type ToolContext } from './shared.js';

// ---- 3CX shape and field mapping ----

interface XContact {
  Id: number;
  FirstName?: string | null;
  LastName?: string | null;
  CompanyName?: string | null;
  Title?: string | null;
  Department?: string | null;
  Email?: string | null;
  PhoneNumber?: string | null;
  Mobile2?: string | null;
  Home?: string | null;
  Business?: string | null;
  Business2?: string | null;
  BusinessFax?: string | null;
  Other?: string | null;
  Pager?: string | null;
  Tag?: string | null;
  ContactType?: string | null;
}

const PHONE_FIELDS = {
  mobile: 'PhoneNumber',
  mobile_2: 'Mobile2',
  home: 'Home',
  business: 'Business',
  business_2: 'Business2',
  business_fax: 'BusinessFax',
  other: 'Other',
  pager: 'Pager',
} as const satisfies Record<string, keyof XContact>;

const TEXT_FIELDS = {
  first_name: 'FirstName',
  last_name: 'LastName',
  company: 'CompanyName',
  title: 'Title',
  department: 'Department',
  email: 'Email',
} as const satisfies Record<string, keyof XContact>;

const FIELD_MAP = { ...TEXT_FIELDS, ...PHONE_FIELDS };
type FieldName = keyof typeof FIELD_MAP;
const FIELD_NAMES = Object.keys(FIELD_MAP) as FieldName[];
const PHONE_NAMES = Object.keys(PHONE_FIELDS) as (keyof typeof PHONE_FIELDS)[];

const SELECT = ['Id', 'ContactType', 'Tag', ...Object.values(FIELD_MAP)].join(',');
const SCAN_LIMIT = 5000;

const contactOut = z.object({
  id: z.number().describe('Use as contact_id with threecx_contact_update.'),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  company: z.string().optional(),
  title: z.string().optional(),
  department: z.string().optional(),
  email: z.string().optional(),
  phones: z
    .object({
      mobile: z.string().optional(),
      mobile_2: z.string().optional(),
      home: z.string().optional(),
      business: z.string().optional(),
      business_2: z.string().optional(),
      business_fax: z.string().optional(),
      other: z.string().optional(),
      pager: z.string().optional(),
    })
    .optional(),
  source: z.string().optional().describe('Where the contact comes from: 3CX (editable here) or a synced source such as CRM, Google or M365.'),
  tag: z.string().optional(),
});

type ContactOut = z.infer<typeof contactOut>;

function formatContact(c: XContact, detailed: boolean): ContactOut {
  const phones: Record<string, string | undefined> = {};
  for (const [k, field] of Object.entries(PHONE_FIELDS)) phones[k] = cleanText(c[field], 40);
  const hasPhone = Object.values(phones).some(Boolean);
  return stripUndefined({
    id: c.Id,
    first_name: cleanText(c.FirstName, 100),
    last_name: cleanText(c.LastName, 100),
    company: cleanText(c.CompanyName, 120),
    title: cleanText(c.Title, 100),
    department: cleanText(c.Department, 100),
    email: cleanText(c.Email, 200),
    phones: hasPhone ? stripUndefined(phones) : undefined,
    source: detailed ? cleanText(c.ContactType, 20) : undefined,
    tag: detailed ? cleanText(c.Tag, 100) : undefined,
  });
}

function contactLabel(c: XContact): string {
  const name = [cleanText(c.FirstName, 60), cleanText(c.LastName, 60)].filter(Boolean).join(' ');
  const company = cleanText(c.CompanyName, 60);
  return `#${c.Id} ${name || company || 'unnamed'}${name && company ? `, ${company}` : ''}`;
}

/** Contacts whose phone fields match a number, by digits. Scans up to SCAN_LIMIT contacts. */
async function scanByPhone(client: ThreeCxClient, phone: string, filter?: string): Promise<{ matches: XContact[]; scanned: number; total?: number }> {
  const res = await client.xapiList<XContact>('/Contacts', { $select: SELECT, $filter: filter, $orderby: 'Id', $top: SCAN_LIMIT, $count: true });
  const matches = res.value.filter((c) => PHONE_NAMES.some((k) => phonesMatch(c[PHONE_FIELDS[k]], phone)));
  return { matches, scanned: res.value.length, total: res['@odata.count'] };
}

// ---- Input schemas ----

const PHONE_RE = /^[0-9+()\-.\s*#]*$/;
const phoneInput = z.string().trim().max(40).regex(PHONE_RE, 'Use digits, spaces and + ( ) - . only.');
const textInput = (max: number) => z.string().trim().max(max);
const emailInput = z.union([z.literal(''), z.email('Not a valid email address.')]);

const fieldDescriptions: Record<FieldName, string> = {
  first_name: 'First name.',
  last_name: 'Last name.',
  company: 'Company name.',
  title: 'Job title.',
  department: 'Department at their company (free text, not a 3CX department).',
  email: 'Email address.',
  mobile: 'Mobile number, with country code, e.g. "+1 555 0142".',
  mobile_2: 'Second mobile number.',
  home: 'Home number.',
  business: 'Work number.',
  business_2: 'Second work number.',
  business_fax: 'Work fax number.',
  other: 'Other number.',
  pager: 'Pager number.',
};

function fieldSchemas() {
  const shape: Record<string, z.ZodType> = {};
  for (const f of FIELD_NAMES) {
    const base = f === 'email' ? emailInput : f in PHONE_FIELDS ? phoneInput : textInput(f === 'company' ? 120 : 100);
    shape[f] = base.optional().describe(fieldDescriptions[f]);
  }
  return shape as Record<FieldName, z.ZodOptional<z.ZodString>>;
}

export function registerContactReadTools(server: McpServer, ctx: ToolContext): void {
  const name = 'threecx_contacts_search';
  server.registerTool(
    name,
    {
      ...readOnlyTool('Search the company phonebook'),
      description:
        "Searches the 3CX company phonebook, which 3CX uses to show caller names. Search by name or company words (query), by phone number in any format (phone), by exact email, or list everything. " +
        'Use it to check whether a caller is already in the phonebook before adding them, or to find a contact_id to update. ' +
        `Phone search compares digits only, so "+1 (555) 010-1234" finds "15550101234"; it checks the first ${SCAN_LIMIT} contacts. ` +
        'Contacts synced from a CRM, Google or Microsoft 365 appear too; source (in detailed) shows where each came from.',
      inputSchema: z
        .object({
          query: z.string().trim().min(1).max(80).optional().describe('Words from the name or company, e.g. "riverside" or "sam example". Every word must match.'),
          phone: z.string().trim().min(3).max(40).regex(PHONE_RE, 'Use digits, spaces and + ( ) - . only.').optional().describe('A phone number in any format.'),
          email: z.email('Not a valid email address.').optional().describe('Exact email address (not case-sensitive).'),
          limit: limitSchema(20, 100),
          cursor: cursorSchema,
          response_format: responseFormatSchema,
        })
        .strict(),
      outputSchema: z.object({
        contacts: z.array(contactOut),
        total: z.number().optional(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
        data_notice: z.string().optional(),
      }),
    },
    async (args) =>
      runTool(name, async () => {
        const filters = { query: args.query?.toLowerCase(), phone: args.phone, email: args.email?.toLowerCase() };
        const skip = decodeCursor(args.cursor, filters);
        const clauses: string[] = [];
        for (const word of (args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4)) {
          const s = odataString(word);
          clauses.push(`(contains(tolower(FirstName),${s}) or contains(tolower(LastName),${s}) or contains(tolower(CompanyName),${s}))`);
        }
        if (args.email) clauses.push(`tolower(Email) eq ${odataString(args.email.toLowerCase())}`);
        const filter = clauses.length ? clauses.join(' and ') : undefined;
        const detailed = args.response_format === 'detailed';

        let page: XContact[];
        let total: number | undefined;
        let notice: string | undefined;
        if (args.phone) {
          const scan = await scanByPhone(ctx.client, args.phone, filter);
          total = scan.matches.length;
          page = scan.matches.slice(skip, skip + args.limit);
          if (scan.total !== undefined && scan.total > scan.scanned) {
            notice = `Only the first ${scan.scanned} of ${scan.total} phonebook entries were checked for this number. Add query or email to narrow the search.`;
          }
        } else {
          const res = await ctx.client.xapiList<XContact>('/Contacts', {
            $select: SELECT,
            $filter: filter,
            $orderby: 'LastName,FirstName,Id',
            $top: args.limit,
            $skip: skip,
            $count: true,
          });
          page = res.value;
          total = res['@odata.count'];
        }

        const contacts = page.map((c) => formatContact(c, detailed));
        const shown = skip + contacts.length;
        const more = total !== undefined ? shown < total : contacts.length === args.limit;
        if (more) notice = [notice, `Showing ${shown}${total !== undefined ? ` of ${total}` : ''}. Pass next_cursor to see more.`].filter(Boolean).join(' ');
        if (contacts.length === 0 && !notice) notice = 'No matching contacts.';
        return okResult(
          stripUndefined({
            contacts,
            total,
            next_cursor: more ? encodeCursor(shown, filters) : undefined,
            notice,
            data_notice: contacts.length ? UNTRUSTED_NOTICE : undefined,
          }),
        );
      }),
  );
}

export function registerContactWriteTools(server: McpServer, ctx: ToolContext): void {
  const fields = fieldSchemas();

  // ---- threecx_contact_create ----
  const createName = 'threecx_contact_create';
  server.registerTool(
    createName,
    {
      ...writeTool('Add a phonebook contact', { destructive: false, idempotent: false }),
      description:
        'Adds a contact to the 3CX company phonebook, so 3CX shows their name when they call. Needs a name or company, and at least one phone number or email. ' +
        'Before adding it checks for an existing contact with the same phone number or email and refuses if there is one, naming it so it can be updated instead; set allow_duplicate to add anyway. ' +
        'Store numbers with the country code (e.g. "+1 555 0142") so caller ID matches.',
      inputSchema: z
        .object({
          ...fields,
          allow_duplicate: z.boolean().default(false).describe('true to add the contact even if one with the same phone number or email exists.'),
        })
        .strict(),
      outputSchema: z.object({
        contact: contactOut,
        summary: z.string(),
      }),
    },
    async (args) =>
      runTool(
        createName,
        async () => {
          const values: Partial<Record<FieldName, string>> = {};
          for (const f of FIELD_NAMES) {
            const v = args[f];
            if (typeof v === 'string' && v !== '') values[f] = v;
          }
          if (!values.first_name && !values.last_name && !values.company) {
            throw new ToolInputError({ cause: 'A contact needs a first name, last name or company.', field: 'first_name', next_step: 'Add a name or company and try again.' });
          }
          const phones = PHONE_NAMES.map((k) => values[k]).filter((v): v is string => Boolean(v));
          if (!phones.length && !values.email) {
            throw new ToolInputError({ cause: 'A contact needs at least one phone number or an email address.', field: 'mobile', next_step: 'Add a phone number (with country code) or an email and try again.' });
          }
          for (const p of phones) {
            if (p.replace(/\D/g, '').length < 3) {
              throw new ToolInputError({ cause: `"${p}" is too short to be a phone number.`, field: 'mobile', next_step: 'Give the full number with country code.' });
            }
          }

          if (!args.allow_duplicate) {
            const dupes = new Map<number, { c: XContact; why: string }>();
            if (values.email) {
              const res = await ctx.client.xapiList<XContact>('/Contacts', { $select: SELECT, $filter: `tolower(Email) eq ${odataString(values.email.toLowerCase())}`, $top: 5 });
              for (const c of res.value) dupes.set(c.Id, { c, why: `email ${values.email}` });
            }
            for (const phone of phones) {
              const scan = await scanByPhone(ctx.client, phone);
              for (const c of scan.matches.slice(0, 5)) if (!dupes.has(c.Id)) dupes.set(c.Id, { c, why: `number ${phone}` });
            }
            if (dupes.size) {
              const list = [...dupes.values()].slice(0, 5).map((d) => `${contactLabel(d.c)} (same ${d.why})`);
              const first = [...dupes.keys()][0];
              throw new ToolInputError({
                cause: `The phonebook already has ${dupes.size === 1 ? 'a contact' : `${dupes.size} contacts`} with this phone number or email: ${list.join('; ')}.`,
                field: 'allow_duplicate',
                next_step: `Update the existing contact with threecx_contact_update (contact_id ${first}), or repeat with allow_duplicate: true if this really is a different person.`,
              });
            }
          }

          const body: Record<string, string> = {};
          for (const [f, v] of Object.entries(values)) body[FIELD_MAP[f as FieldName]] = v;
          const created = await ctx.client.xapiPost<XContact | undefined>('/Contacts', body);
          const contact: XContact = created && typeof created.Id === 'number' ? created : { Id: -1, ...body };
          return okResult({
            contact: formatContact(contact, true),
            summary: `Added ${contactLabel(contact)} to the phonebook.`,
          });
        },
        { doing: 'add the contact' },
      ),
  );

  // ---- threecx_contact_update ----
  const updateName = 'threecx_contact_update';
  server.registerTool(
    updateName,
    {
      ...writeTool('Update a phonebook contact', { destructive: true, idempotent: true }),
      description:
        'Changes fields of an existing phonebook contact, found with threecx_contacts_search. Only the fields given are changed; an empty string ("") clears a field. ' +
        'Returns each changed field with its old and new value. Contacts synced from a CRM, Google or Microsoft 365 cannot be changed here, because the next sync would overwrite them; change them at the source.',
      inputSchema: z
        .object({
          contact_id: z.number().int().min(1).describe('id from threecx_contacts_search.'),
          ...fields,
        })
        .strict(),
      outputSchema: z.object({
        contact: contactOut,
        changed: z.array(z.object({ field: z.string(), before: z.string().optional(), after: z.string().optional() })),
        summary: z.string(),
      }),
    },
    async (args) =>
      runTool(
        updateName,
        async () => {
          const given = FIELD_NAMES.filter((f) => args[f] !== undefined);
          if (!given.length) {
            throw new ToolInputError({ cause: 'No fields to change were given.', valid_values: FIELD_NAMES, next_step: 'Pass at least one field with its new value ("" to clear it).' });
          }
          let existing: XContact;
          try {
            existing = (await ctx.client.xapiGet<XContact>(`/Contacts(${args.contact_id})`, { $select: SELECT })).data;
          } catch (err) {
            if (err instanceof ThreeCxHttpError && err.status === 404) {
              throw new ToolInputError({ cause: `There is no phonebook contact with ID ${args.contact_id}.`, field: 'contact_id', next_step: 'Find the contact with threecx_contacts_search.' });
            }
            throw err;
          }
          const source = cleanText(existing.ContactType, 20);
          if (source && source.toLowerCase() !== '3cx') {
            throw new ToolInputError({
              cause: `Contact ${args.contact_id} is synced from ${source}, so changes made in 3CX would be overwritten.`,
              field: 'contact_id',
              next_step: `Change it in ${source} instead, or add a separate 3CX contact with threecx_contact_create.`,
            });
          }

          const patch: Record<string, string | null> = {};
          const changed: { field: string; before?: string; after?: string }[] = [];
          for (const f of given) {
            const xField = FIELD_MAP[f];
            const next = (args[f] ?? '').trim();
            const before = existing[xField] ?? '';
            if (String(before) === next) continue;
            patch[xField] = next === '' ? null : next;
            changed.push(stripUndefined({ field: f, before: cleanText(before, 200), after: next === '' ? undefined : cleanText(next, 200) }));
          }
          const after: XContact = { ...existing };
          for (const [k, v] of Object.entries(patch)) (after as unknown as Record<string, unknown>)[k] = v;
          if (![after.FirstName, after.LastName, after.CompanyName].some((v) => cleanText(v))) {
            throw new ToolInputError({ cause: 'This change would leave the contact without a name or company.', field: 'first_name', next_step: 'Keep at least one of first_name, last_name or company.' });
          }
          if (!changed.length) {
            return okResult({ contact: formatContact(existing, true), changed: [], summary: `Nothing to change: ${contactLabel(existing)} already has these values.` });
          }
          await ctx.client.xapiPatch(`/Contacts(${args.contact_id})`, patch);
          return okResult({
            contact: formatContact(after, true),
            changed,
            summary: `Updated ${changed.map((c) => c.field).join(', ')} on ${contactLabel(after)}.`,
          });
        },
        { doing: 'update the contact' },
      ),
  );
}
