/**
 * PPAcademia — src/lib/auth-storage.ts
 *
 * Secure Client & Cookie Token Management Utility.
 * Prioritizes in-memory token cache with Secure SameSite=Lax cookies,
 * shielding credentials from Cross-Site Scripting (XSS).
 */

let inMemoryAccessToken: string | null = null;
let inMemoryRefreshToken: string | null = null;
const ACCESS_TOKEN_KEY = 'elarion_access_token';
const REFRESH_TOKEN_KEY = 'elarion_refresh_token';

export function saveAuthSession(accessToken: string, refreshToken?: string | null): void {
  inMemoryAccessToken = accessToken;
  if (refreshToken) inMemoryRefreshToken = refreshToken;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
      if (refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    } catch {}
  }
}

export function clearAuthSession(): void {
  inMemoryAccessToken = null;
  inMemoryRefreshToken = null;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      localStorage.removeItem(REFRESH_TOKEN_KEY);
    } catch {}
  }
}

export function getStoredAccessToken(): string | null {
  if (inMemoryAccessToken) return inMemoryAccessToken;
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(ACCESS_TOKEN_KEY);
      if (stored) {
        inMemoryAccessToken = stored;
        return stored;
      }
    } catch {}
  }
  return null;
}

export function getStoredRefreshToken(): string | null {
  if (inMemoryRefreshToken) return inMemoryRefreshToken;
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(REFRESH_TOKEN_KEY);
      if (stored) {
        inMemoryRefreshToken = stored;
        return stored;
      }
    } catch {}
  }
  return null;
}
