// Routes a supplier token can reach, and how each one is isolated.
export const ISOLATION_ALLOWLIST: Record<string, string> = {
  "GET /api/health": "public, no data",
  "POST /api/auth/login": "public",
  "GET /api/me": "returns the caller's own token claims",
  "GET /api/me/invitations": "repo.forSupplier(token supplierId)",
  "GET /api/me/invitations/:rfqId": "repo.forSupplier(token supplierId), 404 when not own",
  "GET /api/me/quotes/:rfqId": "repo.forSupplier(token supplierId), 404 when not on the bid list",
  "GET /api/me/quotes/:rfqId/versions": "repo.forSupplier(token supplierId), filters on token supplierId",
  "POST /api/me/rfqs/:rfqId/quote": "repo.forSupplier(token supplierId).submitQuote, 404 when not on the bid list",
};
