// Đăng nhập đơn giản bằng ADMIN_PASSWORD (SPEC 9.3).
// ADMIN_PASSWORD để trống → tắt đăng nhập (chỉ dùng khi phát triển).
import crypto from 'node:crypto';
import config from './config.js';

const COOKIE = 'hazmat_session';
const MAX_AGE_MS = 12 * 3600 * 1000;

export const authEnabled = () => Boolean(config.adminPassword);  // [Role 3] Có đặt mật khẩu quản trị hay không

export function isLoggedIn(req) {  // [Role 3] Người này đã đăng nhập chưa
  return !authEnabled() || req.signedCookies?.[COOKIE] === 'admin';
}

export function requireAuth(req, res, next) {  // [Role 3] Chặn người chưa đăng nhập (trả lỗi 401)
  if (isLoggedIn(req)) return next();
  res.status(401).json({ error: 'Cần đăng nhập' });
}

function safeEqual(a, b) {  // [Role 3] So sánh mật khẩu an toàn
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function login(req, res) {  // [Role 3] Đăng nhập, lưu cookie 12 giờ
  if (!authEnabled()) return res.json({ ok: true, auth: false });
  if (!safeEqual(req.body?.password ?? '', config.adminPassword)) {
    return res.status(401).json({ error: 'Sai mật khẩu' });
  }
  res.cookie(COOKIE, 'admin', { signed: true, httpOnly: true, sameSite: 'lax', maxAge: MAX_AGE_MS });
  res.json({ ok: true });
}

export function logout(_req, res) {  // [Role 3] Đăng xuất
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}
