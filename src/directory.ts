// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * 3CX directory lookups shared by several tools: departments (3CX's sites), extensions,
 * queues, ring groups and digital receptionists, all from the Configuration API.
 */

import { ThreeCxHttpError, odataString, type ODataQuery, type ThreeCxClient } from './client.js';
import type { Config } from './config.js';
import { describe3cxError } from './advice.js';
import { ToolInputError, type ErrorDetails } from './lib/errors.js';
import { cleanText } from './lib/format.js';
import { HttpError, NetworkError } from './lib/http.js';

// ---- Configuration API shapes (only the fields this server reads) ----

export interface XGroupRef {
  GroupId: number;
  Name?: string | null;
}

export interface XUser {
  Id: number;
  Number: string;
  FirstName?: string | null;
  LastName?: string | null;
  DisplayName?: string | null;
  EmailAddress?: string | null;
  IsRegistered?: boolean | null;
  CurrentProfileName?: string | null;
  QueueStatus?: string | null;
  Enabled?: boolean | null;
  Groups?: XGroupRef[] | null;
}

export interface XGroup {
  Id: number;
  Name: string;
  Number?: string | null;
  IsDefault?: boolean | null;
  TimeZoneId?: string | null;
  Language?: string | null;
  HasMembers?: boolean | null;
}

export interface XMember {
  Number: string;
  Name?: string | null;
}

export interface XQueue {
  Id: number;
  Number: string;
  Name?: string | null;
  PollingStrategy?: string | null;
  IsRegistered?: boolean | null;
  Groups?: XGroupRef[] | null;
  Agents?: XMember[] | null;
}

export interface XRingGroup {
  Id: number;
  Number: string;
  Name?: string | null;
  RingStrategy?: string | null;
  Groups?: XGroupRef[] | null;
  Members?: XMember[] | null;
}

export interface XReceptionist {
  Id: number;
  Number: string;
  Name?: string | null;
  Groups?: XGroupRef[] | null;
}

export const USER_SELECT = 'Id,Number,FirstName,LastName,DisplayName,EmailAddress,IsRegistered,CurrentProfileName,QueueStatus,Enabled';

export function userName(u: Pick<XUser, 'DisplayName' | 'FirstName' | 'LastName'>): string | undefined {
  return cleanText(u.DisplayName) ?? cleanText([u.FirstName, u.LastName].filter(Boolean).join(' '));
}

export function groupNames(groups: XGroupRef[] | null | undefined): string[] {
  return (groups ?? []).map((g) => cleanText(g.Name, 80)).filter((n): n is string => Boolean(n));
}

export function departmentFilter(departmentId: number): string {
  return `Groups/any(g:g/GroupId eq ${departmentId})`;
}

// ---- Departments ----

export interface DepartmentRef {
  id: number;
  name: string;
}

async function departmentChoices(client: ThreeCxClient): Promise<string[]> {
  try {
    const list = await client.xapiList<XGroup>('/Groups', { $select: 'Id,Name', $orderby: 'Name', $top: 25 });
    return list.value.map((g) => `${g.Id} (${cleanText(g.Name, 60) ?? 'unnamed'})`);
  } catch {
    return [];
  }
}

async function departmentById(client: ThreeCxClient, id: number): Promise<DepartmentRef | undefined> {
  const list = await client.xapiList<XGroup>('/Groups', { $select: 'Id,Name', $filter: `Id eq ${id}`, $top: 1 });
  const g = list.value[0];
  return g ? { id: g.Id, name: cleanText(g.Name, 80) ?? `Department ${g.Id}` } : undefined;
}

async function departmentByName(client: ThreeCxClient, name: string): Promise<DepartmentRef | undefined> {
  const list = await client.xapiList<XGroup>('/Groups', { $select: 'Id,Name', $filter: `tolower(Name) eq ${odataString(name.toLowerCase())}`, $top: 1 });
  const g = list.value[0];
  return g ? { id: g.Id, name: cleanText(g.Name, 80) ?? name } : undefined;
}

/**
 * Works out which department a request is scoped to:
 * an explicit department_id, else the configured default, else none (all departments).
 */
export async function resolveDepartment(
  client: ThreeCxClient,
  config: Pick<Config, 'defaultDepartment'>,
  args: { department_id?: number; all_departments?: boolean },
): Promise<DepartmentRef | undefined> {
  if (args.all_departments) return undefined;
  if (args.department_id !== undefined) {
    const found = await departmentById(client, args.department_id);
    if (!found) {
      throw new ToolInputError({
        cause: `There is no department with ID ${args.department_id}.`,
        field: 'department_id',
        valid_values: await departmentChoices(client),
        next_step: 'Use an ID from threecx_departments_list, or leave department_id out.',
      });
    }
    return found;
  }
  const configured = config.defaultDepartment;
  if (!configured) return undefined;
  const found = /^\d+$/.test(configured) ? await departmentById(client, Number(configured)) : await departmentByName(client, configured);
  if (!found) {
    throw new ToolInputError({
      cause: `The default department "${configured}" set in THREECX_DEFAULT_DEPARTMENT does not exist.`,
      valid_values: await departmentChoices(client),
      next_step: 'Fix THREECX_DEFAULT_DEPARTMENT (a department name or ID), or pass all_departments: true for this request.',
    });
  }
  return found;
}

/** Numbers (extensions, queues, ring groups...) that belong to a department. */
export async function departmentMemberNumbers(client: ThreeCxClient, departmentId: number): Promise<Set<string>> {
  const list = await client.xapiList<XMember>(`/Groups(${departmentId})/Members`, { $select: 'Number', $top: 5000 });
  return new Set(list.value.map((m) => String(m.Number)));
}

/**
 * Lists a collection filtered to one department. Uses the OData `any()` filter; if the
 * PBX rejects it, falls back to the department's member list and filters locally.
 */
export async function listInDepartment<T extends { Number: string }>(
  client: ThreeCxClient,
  path: string,
  query: ODataQuery,
  department: DepartmentRef | undefined,
  extraFilter: string | undefined,
  page: { top: number; skip: number },
): Promise<{ items: T[]; total?: number }> {
  const filters = [extraFilter, department ? departmentFilter(department.id) : undefined].filter(Boolean) as string[];
  try {
    const res = await client.xapiList<T>(path, {
      ...query,
      $filter: filters.length ? filters.map((f) => `(${f})`).join(' and ') : undefined,
      $top: page.top,
      $skip: page.skip,
      $count: true,
    });
    return { items: res.value, total: res['@odata.count'] };
  } catch (err) {
    if (!(department && err instanceof ThreeCxHttpError && err.status === 400)) throw err;
    const members = await departmentMemberNumbers(client, department.id);
    const all = await client.xapiList<T>(path, { ...query, $filter: extraFilter, $top: 5000 });
    const items = all.value.filter((i) => members.has(String(i.Number)));
    return { items: items.slice(page.skip, page.skip + page.top), total: items.length };
  }
}

// ---- Looking up a number ----

export type DnKind = 'extension' | 'queue' | 'ring_group' | 'ivr';

export interface DnInfo {
  kind: DnKind;
  number: string;
  name?: string;
  departments: string[];
  registered?: boolean;
  presence?: string;
}

export interface LookupResult {
  found?: DnInfo;
  /** Set when the Configuration API could not be asked (for example it is not enabled for this API client). */
  unavailable?: ErrorDetails;
}

/** Finds what an internal number is: an extension, queue, ring group or digital receptionist. */
export async function lookupNumber(client: ThreeCxClient, number: string): Promise<LookupResult> {
  const filter = `Number eq ${odataString(number)}`;
  try {
    const [users, queues, ringGroups, ivrs] = await Promise.all([
      client.xapiList<XUser>('/Users', { $filter: filter, $select: USER_SELECT, $expand: 'Groups', $top: 1 }),
      client.xapiList<XQueue>('/Queues', { $filter: filter, $select: 'Id,Number,Name', $expand: 'Groups', $top: 1 }),
      client.xapiList<XRingGroup>('/RingGroups', { $filter: filter, $select: 'Id,Number,Name', $expand: 'Groups', $top: 1 }),
      client.xapiList<XReceptionist>('/Receptionists', { $filter: filter, $select: 'Id,Number,Name', $expand: 'Groups', $top: 1 }),
    ]);
    const u = users.value[0];
    if (u) {
      return {
        found: {
          kind: 'extension',
          number: u.Number,
          name: userName(u),
          departments: groupNames(u.Groups),
          registered: u.IsRegistered ?? undefined,
          presence: cleanText(u.CurrentProfileName, 60),
        },
      };
    }
    const q = queues.value[0];
    if (q) return { found: { kind: 'queue', number: q.Number, name: cleanText(q.Name), departments: groupNames(q.Groups) } };
    const r = ringGroups.value[0];
    if (r) return { found: { kind: 'ring_group', number: r.Number, name: cleanText(r.Name), departments: groupNames(r.Groups) } };
    const i = ivrs.value[0];
    if (i) return { found: { kind: 'ivr', number: i.Number, name: cleanText(i.Name), departments: groupNames(i.Groups) } };
    return {};
  } catch (err) {
    if (err instanceof HttpError || err instanceof NetworkError) return { unavailable: describe3cxError(err) };
    throw err;
  }
}

export const KIND_LABEL: Record<DnKind, string> = {
  extension: 'extension',
  queue: 'queue',
  ring_group: 'ring group',
  ivr: 'digital receptionist (IVR)',
};
