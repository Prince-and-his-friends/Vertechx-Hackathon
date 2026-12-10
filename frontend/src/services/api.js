// Owner: Sanmay. Central API client for HQ, trustee, forensics and audit (shared/api_contract.md).
// C0 stub: only health is implemented. Use relative /api paths. Mock mode: VITE_USE_MOCKS=1.

export class ApiError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

export async function health() {
  const r = await fetch('/api/health')
  if (!r.ok) throw new ApiError('HTTP_' + r.status, 'health check failed')
  return r.json()
}
