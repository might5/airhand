#!/bin/bash
# 确认 iOS 的 Rust target（rust-std）真能用，再往下构建。
#
# 为什么不能只信 rustup：GitHub 的 macOS 镜像预装了一套 Rust，rustup 在这种镜像上会把
#   dtolnay/rust-toolchain 的 `rustup toolchain install stable --target …`
# 以及手写的 `rustup target add …`
# 当成「已经有了」直接跳过（还以成功返回），而 rust-std 的文件其实不在，于是 cargo 编到
# 第一个 crate 才报一句看不懂的：
#   error[E0463]: can't find crate for `core` / the `aarch64-apple-ios` target may not be installed
# 2026-12-11 的 v0.4.8、v0.4.9-rc.1 两个 iOS 包都是这么挂的（在那之前它们还会让 XcodeGen
# 白等 5 分钟编译）。这里不看 rustup 的说法，直接看 libcore 的 .rlib 在不在。
#
# 用法：ensure-ios-target.sh [target]，默认 aarch64-apple-ios
set -uo pipefail

target="${1:-aarch64-apple-ios}"

echo "== Rust 诊断 =="
rustup show active-toolchain || true
rustup toolchain list || true
rustc -vV || true
cargo -V || true

libdir="$(rustc --print target-libdir --target "$target" 2>/dev/null || true)"
echo "libdir($target): ${libdir:-<取不到>}"

have_core() {
  [ -n "$libdir" ] && compgen -G "$libdir/libcore-*.rlib" >/dev/null 2>&1
}

if have_core; then
  echo "rust-std 在：$(compgen -G "$libdir/libcore-*.rlib" | head -1)"
  exit 0
fi

echo "rust-std 缺（rustup 说装了，文件不在），先摘掉半装的组件再装回来：$target" >&2
rustup component remove "rust-std-$target" >/dev/null 2>&1 || true
rustup target remove "$target" >/dev/null 2>&1 || true

for attempt in 1 2 3; do
  echo "-- 第 $attempt 次安装 $target --" >&2
  rustup target add "$target" --force-non-host 2>&1 | sed 's/^/  /' || true
  if have_core; then
    echo "rust-std 装好了：$(compgen -G "$libdir/libcore-*.rlib" | head -1)"
    exit 0
  fi
  sleep 5
done

# 还不行就是这套 stable 本身坏了（镜像里的 toolchain 半损坏），整个重装一遍再试
echo "单个 target 装不上，重装整套 stable" >&2
rustup toolchain uninstall stable >/dev/null 2>&1 || true
rustup toolchain install stable --profile minimal --target "$target" --no-self-update --force-non-host 2>&1 | sed 's/^/  /' || true
rustup default stable >/dev/null 2>&1 || true
libdir="$(rustc --print target-libdir --target "$target" 2>/dev/null || true)"

if have_core; then
  echo "rust-std 装好了：$(compgen -G "$libdir/libcore-*.rlib" | head -1)"
  exit 0
fi

echo "::error::装不上 Rust target $target 的 rust-std，iOS 的 Rust 核心编不了（libdir: ${libdir:-<取不到>}）" >&2
exit 1
