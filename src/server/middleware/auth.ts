import type { Request, Response, NextFunction } from 'express';
import { verifyToken } from '@clerk/backend';
import { type Database } from '../db/client.ts';
import { verifyLocalToken } from '../utils/crypto.ts';
import { ensureUserFinancialAccounts } from '../domain/ledgerService.ts';

export interface AuthenticatedUser {
  id: string;
  authProvider: 'clerk' | 'local';
  authProviderId: string;
  email: string;
  firstName: string;
  lastName: string;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
  rawBody?: Buffer;
}

export function isClerkConfigured(): boolean {
  return Boolean(process.env.CLERK_SECRET_KEY?.trim());
}

export function createAuthMiddleware(db: Database) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      if (isClerkConfigured()) {
        const claims = await verifyToken(token, {
          secretKey: process.env.CLERK_SECRET_KEY!.trim(),
        });
        const clerkUserId = claims.sub;
        if (!clerkUserId) {
          return res.status(401).json({ error: 'Invalid authentication token' });
        }

        let userRow = await db.query<{
          id: string;
          auth_provider: 'clerk' | 'local';
          auth_provider_id: string;
          email: string;
          first_name: string;
          last_name: string;
        }>(
          `SELECT id, auth_provider, auth_provider_id, email, first_name, last_name
           FROM users WHERE auth_provider_id = $1`,
          [clerkUserId],
        );

        if (userRow.rows.length === 0) {
          const email =
            (typeof claims.email === 'string' && claims.email) ||
            `${clerkUserId}@clerk.paysplit.local`;
          const firstName = typeof claims.first_name === 'string' ? claims.first_name : '';
          const lastName = typeof claims.last_name === 'string' ? claims.last_name : '';

          userRow = await db.transaction(async (client) => {
            const emailVerified = Boolean(claims.email_verified);
            const inserted = await client.query<{
              id: string;
              auth_provider: 'clerk' | 'local';
              auth_provider_id: string;
              email: string;
              first_name: string;
              last_name: string;
            }>(
              `INSERT INTO users (auth_provider, auth_provider_id, email, first_name, last_name, email_verified)
               VALUES ('clerk', $1, $2, $3, $4, $5)
               ON CONFLICT (auth_provider_id) DO UPDATE SET email = EXCLUDED.email, email_verified = EXCLUDED.email_verified
               RETURNING id, auth_provider, auth_provider_id, email, first_name, last_name`,
              [clerkUserId, email.toLowerCase(), firstName, lastName, emailVerified],
            );
            const uid = inserted.rows[0].id;
            await ensureUserFinancialAccounts(client, uid);
            await client.query(
              `INSERT INTO kyc_records (user_id, status) VALUES ($1, 'unverified') ON CONFLICT (user_id) DO NOTHING`,
              [uid],
            );
            await client.query(
              `INSERT INTO salary_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
              [uid],
            );
            await client.query(
              `INSERT INTO savings_wallets (user_id)
               SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM savings_wallets WHERE user_id = $1)`,
              [uid],
            );
            return inserted;
          });
        }

        const u = userRow.rows[0];
        req.authUser = {
          id: u.id,
          authProvider: 'clerk',
          authProviderId: u.auth_provider_id,
          email: u.email,
          firstName: u.first_name,
          lastName: u.last_name,
        };
        return next();
      }

      // Local cryptographic Bearer token mode (when Clerk secret is not configured)
      const payload = verifyLocalToken(token);
      if (!payload || payload.role === 'admin') {
        return res.status(401).json({ error: 'Invalid or expired session token' });
      }

      const userRow = await db.query<{
        id: string;
        auth_provider: 'clerk' | 'local';
        auth_provider_id: string;
        email: string;
        first_name: string;
        last_name: string;
        token_version: number;
      }>(
        `SELECT id, auth_provider, auth_provider_id, email, first_name, last_name, token_version
         FROM users WHERE id = $1`,
        [payload.sub],
      );

      if (userRow.rows.length === 0) {
        return res.status(401).json({ error: 'User account not found' });
      }

      const u = userRow.rows[0];
      if ((payload.tokenVersion ?? 1) !== Number(u.token_version ?? 1)) {
        return res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
      }

      req.authUser = {
        id: u.id,
        authProvider: u.auth_provider,
        authProviderId: u.auth_provider_id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
      };
      return next();
    } catch {
      return res.status(401).json({ error: 'Authentication verification failed' });
    }
  };
}
