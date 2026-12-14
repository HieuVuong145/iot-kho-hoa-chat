// Đăng nhập đơn giản bằng ADMIN_PASSWORD (SPEC 9.3).
// ADMIN_PASSWORD để trống → tắt đăng nhập (chỉ dùng khi phát triển).
import crypto from 'node:crypto';
import config from './config.js';

const COOKIE = 'hazmat_session';
const MAX_AGE_MS = 12 * 3600 * 1000;

export const authEnabled = () => Boolean(config.adminPassword);

export function isLoggedIn(req) {
  return !authEnabled() || req.signedCookies?.[COOKIE] === 'admin';
}

export function requireAuth(req, res, next) {
  if (isLoggedIn(req)) return next();
  res.status(401).json({ error: 'Cần đăng nhập' });
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function login(req, res) {
  if (!authEnabled()) return res.json({ ok: true, auth: false });
  if (!safeEqual(req.body?.password ?? '', config.adminPassword)) {
    return res.status(401).json({ error: 'Sai mật khẩu' });
  }
  res.cookie(COOKIE, 'admin', { signed: true, httpOnly: true, sameSite: 'lax', maxAge: MAX_AGE_MS });
  res.json({ ok: true });
}

export function logout(_req, res) {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}
