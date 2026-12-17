#!/usr/bin/env bash
# 在 Linux / macOS 上构建 Mac 版（Intel x64 + Apple 芯片 arm64），临时签名（ad-hoc）后打包为 zip。
# 依赖：npm 依赖已安装；rcodesign（GitHub Actions 中自动下载；本地可 cargo install apple-codesign --locked --no-default-features）
# 在 macOS 上也可直接：CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --x64 --arm64 -c.mac.identity=-
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
VER=$(node -p "require('./package.json').version")
OUT=${OUT:-dist/release}
rm -rf dist/mac dist/mac-arm64 && mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd)
npx electron-builder --mac dir --x64 --arm64 --publish never
for pair in "mac:x64" "mac-arm64:arm64"; do
  d=${pair%%:*}; arch=${pair##*:}
  app="dist/$d/会议同传.app"
  rcodesign sign "$app"            # 临时签名：主程序、4 个 Helper、各 Framework 全部签名，Info.plist 与资源一并封存
  stage=$(mktemp -d)
  cp -a "$app" "$stage/"
  cp build/mac-readme.txt "$stage/安装说明.txt"
  # 命名：同声传译M芯片-版本号 / 同声传译Intel芯片-版本号
  if [ "$arch" = arm64 ]; then chip=M芯片; else chip=Intel芯片; fi
  # 用 Python 打包：中文文件名按 UTF-8 标记（各系统解压都不乱码），保留符号链接和可执行权限
  (cd "$stage" && python3 "$ROOT/scripts/zip-app.py" "$OUT/同声传译$chip-$VER.zip" "会议同传.app" "安装说明.txt")
  rm -rf "$stage"
done
ls -la "$OUT"
