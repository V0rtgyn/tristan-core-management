export const state = { user: null, meta: null, settings: null };

export function can(role) {
  const rank = { viewer: 1, field: 2, noc: 3, admin: 4 };
  return (rank[state.user?.role] || 0) >= (rank[role] || 0);
}
