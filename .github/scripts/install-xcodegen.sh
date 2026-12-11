#!/bin/bash
# 装 XcodeGen。
#
# 为什么不用 brew：CI 镜像上 brew 命不中 bottle 时会现编 Swift 包（swift-syntax 那一坨），
# 20 分钟起步；v0.4.9-rc.1 的补包就是卡在 `brew install xcodegen` 上，Install XcodeGen
# 这一步跑了 31 分钟后失败。官方 release 有预编译 zip（bin + share/SettingPresets），
# 下下来几秒钟，目录结构保持原样即可（XcodeGen 按 <bin>/../share/xcodegen 找 preset）。
#
# 用法：install-xcodegen.sh [version]      （版本给 release tag，例如 2.49.1）
# 会把 bin 目录追加到 $GITHUB_PATH，后面步骤直接能用 xcodegen。
set -euo pipefail

version="${1:-2.49.1}"
root="${RUNNER_TEMP:-/tmp}/xcodegen-${version}"
bin="$root/xcodegen/bin"

if [ ! -x "$bin/xcodegen" ]; then
  mkdir -p "$root"
  url="https://github.com/yonaskolb/XcodeGen/releases/download/${version}/xcodegen.zip"
  echo "下载 XcodeGen ${version}：$url" >&2
  curl -fsSL --retry 5 --retry-connrefused --retry-delay 3 -o "$root/xcodegen.zip" "$url"
  unzip -q -o "$root/xcodegen.zip" -d "$root"
  rm -f "$root/xcodegen.zip"
fi

if [ ! -x "$bin/xcodegen" ]; then
  echo "::error::XcodeGen ${version} 解出来的 $bin/xcodegen 不可执行" >&2
  exit 1
fi

if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$bin" >> "$GITHUB_PATH"
fi
export PATH="$bin:$PATH"
xcodegen --version
echo "XcodeGen 装在：$bin" >&2
