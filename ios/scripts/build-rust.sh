#!/bin/bash
# 编译 iOS 的 Rust 核心（ios/native）成静态库：
#   build/rust/iphoneos/libairhand_ios.a         真机（aarch64-apple-ios）
#   build/rust/iphonesimulator/libairhand_ios.a  模拟器（aarch64-apple-ios-sim）
#
# 用法：build-rust.sh [iphoneos|iphonesimulator|all] [release|debug]
# Xcode 的构建阶段会按当前的 SDK 调用它（PLATFORM_NAME），也可以手动运行。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLATFORM="${1:-${PLATFORM_NAME:-all}}"
PROFILE="${2:-release}"

# Xcode 的构建环境里没有用户的 PATH
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
# 选对 Rust：CI 的 macOS 镜像里 /usr/local/bin 下的 cargo/rustc 是 Homebrew 单独装的
# rust 1.98.0（只有 host 的 std，没有 iOS 的），rustup 管着的 stable 1.100.1 才有。
# 镜像上 $HOME/.cargo/bin 里没有 cargo，只有 rustup 自己，于是以前这里直接落到 Homebrew
# 那套，cargo 编到第一个 crate 才报 can't find crate for `core`
# （v0.4.8、v0.4.9-rc.1 的 iOS 包都是这么挂的，job 里那句 rustup target add 根本管不到它）。
# 所以先问 rustup 要 toolchain 真正的 bin，前置到 PATH，cargo / rustc / target 三者才对得上。
if command -v rustup >/dev/null 2>&1; then
  export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}"
  if tc_cargo="$(rustup which cargo 2>/dev/null)" && [ -n "$tc_cargo" ]; then
    tc_bin="$(dirname "$tc_cargo")"
    if [ -x "$tc_bin/cargo" ]; then
      export PATH="$tc_bin:$PATH"
      echo "用 rustup 的 toolchain：${tc_bin}（$("$tc_bin/rustc" --version 2>/dev/null || echo '版本未知')）" >&2
    fi
  fi
fi
# Xcode 会设置这些，影响 cargo 给 Mac 编译构建脚本（build.rs）
unset SDKROOT IPHONEOS_DEPLOYMENT_TARGET MACOSX_DEPLOYMENT_TARGET TARGET_DEVICE_PLATFORM_NAME || true
export IPHONEOS_DEPLOYMENT_TARGET=17.0

build() {
  local target="$1" out="$2"
  local flag=""
  [ "$PROFILE" = "release" ] && flag="--release"
  ensure_target "$target"
  (cd "$HERE/native" && cargo build $flag --lib --target "$target")
  mkdir -p "$HERE/build/rust/$out"
  cp "$HERE/native/target/$target/$PROFILE/libairhand_ios.a" "$HERE/build/rust/$out/libairhand_ios.a"
}

# 确认装了这个 target 的 std 再编：CI 镜像上 rustup 有时认为 stable 已经是最新，
# 把 `rustup toolchain install --target …` 里的 target 静默跳过掉，然后 cargo 只报一句
# 看不懂的 “can't find crate for `core`”（v0.4.8-rc.6 / rc.7 的 iOS 包就是这么挂的）。
# 而且镜像上连 `rustup target add` 都会回“component … is up to date”（元数据在、文件不在，
# v0.4.8 / v0.4.9-rc.1 都挂了），所以这里不看 rustup 的说法，直接看 libcore 的 .rlib 在不在。
# 缺了就摘掉重装，重装不上就当场说清楚，别把错误留到 cargo 那一层。
ensure_target() {
  local target="$1"
  local libdir=""
  if ! command -v rustup >/dev/null 2>&1; then
    echo "找不到 rustup：先装 Rust（https://rustup.rs）才能编 iOS 的 Rust 核心" >&2
    exit 1
  fi

  have_core() {
    [ -n "$libdir" ] && compgen -G "$libdir/libcore-*.rlib" >/dev/null 2>&1
  }

  libdir="$(rustc --print target-libdir --target "$target" 2>/dev/null || true)"
  have_core && return 0

  echo "补装 Rust target：${target}（libdir: ${libdir:-<取不到>}）" >&2
  rustup component remove "rust-std-$target" >/dev/null 2>&1 || true
  rustup target remove "$target" >/dev/null 2>&1 || true
  if ! rustup target add "$target" >&2; then
    echo "装不上 Rust target ${target}，iOS 的 Rust 核心编不了" >&2
    exit 1
  fi
  libdir="$(rustc --print target-libdir --target "$target" 2>/dev/null || true)"
  if ! have_core; then
    echo "rustup 说 $target 装好了，但 $libdir 里没有 libcore：这套 Rust 是坏的，先修工具链再编" >&2
    exit 1
  fi
}

case "$PLATFORM" in
  iphoneos) build aarch64-apple-ios iphoneos ;;
  iphonesimulator) build aarch64-apple-ios-sim iphonesimulator ;;
  all)
    build aarch64-apple-ios iphoneos
    build aarch64-apple-ios-sim iphonesimulator
    ;;
  *) echo "unknown platform $PLATFORM" >&2; exit 1 ;;
esac
