import crypto from 'crypto';
import { cookies } from 'next/headers';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  createdAt: string;
}

export interface StoredUser extends User {
  passwordHash: string;
  salt: string;
}

const AUTH_COOKIE = 'accentai_session';

export const ADMIN_EMAILS = ['lukedale7776@gmail.com', 'admin@accentai.com'];

export function isOwnerAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase().trim());
}

// In-memory user store for registered users.
const usersByEmail = new Map<string, StoredUser>();

function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('Session authentication is not configured.');
  return secret;
}

export function matchesConfiguredSecret(value: string, secret?: string): boolean {
  if (!secret) return false;
  const actual = crypto.createHash('sha256').update(value).digest();
  const expected = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(actual, expected);
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const testHash = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(testHash, 'hex'));
}

export function createSessionToken(user: User): string {
  const payload = JSON.stringify({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  });
  const encoded = Buffer.from(payload).toString('base64url');
  const signature = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifySessionToken(token: string): User | null {
  try {
    const [encoded, signature, extra] = token.split('.');
    if (!encoded || !signature || extra !== undefined) return null;

    const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
    if (!Number.isFinite(payload.exp) || payload.exp <= Date.now()) return null;

    return {
      id: payload.id,
      name: payload.name,
      email: payload.email,
      role: payload.role === 'admin' && isOwnerAdminEmail(payload.email) ? 'admin' : 'user',
      createdAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function getCurrentUser(): User | null {
  const cookieStore = cookies();
  const token = cookieStore.get(AUTH_COOKIE)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

export function setSessionCookie(user: User) {
  const token = createSessionToken(user);
  const cookieStore = cookies();
  cookieStore.set(AUTH_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7, // 7 days
    path: '/',
  });
}

export function clearSessionCookie() {
  const cookieStore = cookies();
  cookieStore.delete(AUTH_COOKIE);
}

export function registerUser(name: string, email: string, password: string): { user: User } {
  getSessionSecret();
  const normalizedEmail = email.toLowerCase().trim();
  if (isOwnerAdminEmail(normalizedEmail) || usersByEmail.has(normalizedEmail)) {
    throw new Error('An account with this email already exists.');
  }

  const { hash, salt } = hashPassword(password);
  const id = 'usr_' + crypto.randomBytes(8).toString('hex');

  const storedUser: StoredUser = {
    id,
    name: name.trim(),
    email: normalizedEmail,
    role: 'user',
    createdAt: new Date().toISOString(),
    passwordHash: hash,
    salt,
  };

  usersByEmail.set(normalizedEmail, storedUser);

  const { passwordHash: _, salt: __, ...publicUser } = storedUser;
  return { user: publicUser };
}

export function authenticateUser(email: string, password: string): { user: User } {
  const normalizedEmail = email.toLowerCase().trim();
  if (isOwnerAdminEmail(normalizedEmail)) {
    if (!matchesConfiguredSecret(password, process.env.ADMIN_PASSWORD)) {
      throw new Error('Invalid email or password.');
    }

    const primary = normalizedEmail === ADMIN_EMAILS[0];
    return { user: {
      id: primary ? 'usr_owner_lukedale' : 'usr_admin',
      name: primary ? 'Luke Dale' : 'Admin',
      email: normalizedEmail,
      role: 'admin',
      createdAt: new Date().toISOString(),
    } };
  }

  const storedUser = usersByEmail.get(normalizedEmail);
  if (!storedUser || !verifyPassword(password, storedUser.passwordHash, storedUser.salt)) {
    throw new Error('Invalid email or password.');
  }

  const { passwordHash: _, salt: __, ...publicUser } = storedUser;
  return { user: publicUser };
}
