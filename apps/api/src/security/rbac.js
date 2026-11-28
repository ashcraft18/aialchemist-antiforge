/**
 * Role → permissions. `*` grants everything.
 * Tenant-bound roles (tenant_admin, agent) are additionally restricted to their own tenant by auth.js.
 */
export const ROLE_PERMISSIONS = Object.freeze({
  platform_admin: ['*'],
  tenant_admin: [
    'tenant:read', 'tenant:update',
    'apikey:manage',
    'crm:read', 'crm:configure',
    'conversation:read', 'conversation:write',
    'stats:read', 'chat:send',
  ],
  agent: ['tenant:read', 'crm:read', 'conversation:read', 'conversation:write', 'stats:read', 'chat:send'],
  // n8n: may only call the agent endpoints (inbound, tools, outbound, insights).
  service: ['agent:invoke'],
});

export const ROLES = Object.keys(ROLE_PERMISSIONS);
export const TENANT_ROLES = ['tenant_admin', 'agent'];

export function can(role, permission) {
  const granted = ROLE_PERMISSIONS[role];
  if (!granted) return false;
  return granted.includes('*') || granted.includes(permission);
}
