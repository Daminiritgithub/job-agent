export interface Env {
  DB: D1Database;
  LOGIN_LIMIT: RateLimit;
  APP_ORIGIN: string;
  ALLOWED_EMAIL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** Shared with the Python jobs, to sign their requests. */
  AGENT_KEY: string;
  /** Encrypts the Gmail key before it is stored. 32 random bytes in base64. */
  TOKEN_KEY: string;
}
