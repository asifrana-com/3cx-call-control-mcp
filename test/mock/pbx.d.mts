// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

export declare const MOCK_CLIENT_ID: string;
export declare const MOCK_CLIENT_SECRET: string;
export declare const MOCK_VERSION: string;

export interface MockPbxOptions {
  rejectAnyFilter?: boolean;
  actionDelayMs?: number;
  forceFinalStatus?: string;
  forceActionStatus?: number;
  monitored?: Set<string>;
  denyCallControl?: boolean;
  denyXapi?: boolean;
}

export interface MockParticipant {
  id: number;
  status: string;
  dn: string;
  callid: number;
  party_caller_name: string;
  party_caller_id: string;
  [key: string]: unknown;
}

export interface MockPbx {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  reset: () => void;
  actions: { path: string; method?: string; body: Record<string, unknown> }[];
  requests: { method: string; path: string }[];
  readonly state: {
    dns: Record<string, { dn: string; devices: { device_id: string; user_agent: string }[]; participants: MockParticipant[] }>;
    contacts: Record<string, unknown>[];
    [key: string]: unknown;
  };
  expireTokens: () => void;
}

export declare function createMockPbx(options?: MockPbxOptions): MockPbx;
