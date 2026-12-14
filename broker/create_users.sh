#!/bin/sh
# Tạo file broker/passwd với 3 tài khoản node01, vision, server.
# Mật khẩu sẽ được hỏi lần lượt; ghi lại để điền vào config.h và các file .env.
set -e
cd "$(dirname "$0")"
rm -f passwd
touch passwd
chmod 600 passwd
for u in node01 vision server; do
  echo "Mật khẩu cho tài khoản $u:"
  mosquitto_passwd passwd "$u"
done
echo "Đã tạo broker/passwd"
