import { createDraftRuntime } from '../adapters/chatgpt-runtime.ts';
import { routePolicy, policies, grant, type Factory, type PolicyHandle } from './registry.ts';

// Only MAIN imports executable adapters. The worker supplies a revision-bound grant.
const factories = { 'draft-pilot': createDraftRuntime } satisfies Record<typeof policies[number]['id'], Factory>;
const noop = () => {};
const passive: PolicyHandle = {
  activate: noop, coordinate: noop, stop: noop, checkPage: noop, comparable: () => false,
  pause: noop, storageError: (_, fallback) => fallback ?? 'storage', onRequest: noop,
};

export function runtimeFor(approval?: string | null) {
  const policy = routePolicy(location.href) ?? policies.find(p => new URL(p.url).origin === location.origin);
  const create: Factory = policy?.enabled ? factories[policy.id] : () => passive;
  const route = policy && routePolicy(location.href) === policy ? policy.url : undefined;
  return { create, route, enable: !!route && !!policy && approval === grant(policy) };
}
