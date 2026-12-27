#!/usr/bin/env bash
# 启动取景教练：cd 到脚本目录，用 node 起后端，然后在手机 Chrome 打开 http://127.0.0.1:8787
cd "$(dirname "$0")" || exit 1
[ -f config.json ] || cp config.example.json config.json
exec node server.js
