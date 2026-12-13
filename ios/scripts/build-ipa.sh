#!/bin/bash
# 编译 Airhand.ipa（Release，真机 arm64），见 docs/ios.zh-CN.md 的“构建”。
#
#   AIRHAND_SERVER=relay.example.com:4433 AIRHAND_SERVER_FP=<指纹> ios/scripts/build-ipa.sh
#
# 不设 TEAM_ID：生成没有正式签名的 build/Airhand.ipa（只做了 ad-hoc 签名），
#   用 Sideloadly / AltStore 之类的工具，或者 `codesign`、企业证书重新签名之后才能装到手机上。
#   默认**不带 App Group 权限**：免费的 Apple ID 不支持这项能力，带上的包在 AltStore 签名时会报
#   `-22410`。没有 App Group 时 App 和扩展各自用自己的目录，远程控制（被控别人）照常可用，
#   但「共享本机」（手机屏幕广播给别人）用不了。
#   设 KEEP_APP_GROUP=1 则照旧写进 `group.app.airhand.ios`，适合有正式开发者账号（能申请 App Group）
#   的工具链重新签名；
#   例：KEEP_APP_GROUP=1 AIRHAND_SERVER=... scripts/build-ipa.sh
# 设了 TEAM_ID（Apple 开发者账号的团队 ID，Xcode 里登录过这个账号）：用 Xcode 自动签名，
#   EXPORT_METHOD 选 development（默认）/ ad-hoc / app-store-connect / enterprise，生成签好名、能直接安装的 build/export/Airhand.ipa。
set -euo pipefail
cd "$(dirname "$0")/.."
# xcodebuild 的输出只留错误和结果。标准错误输出也并进来（2>&1）：Xcode 在里面打很多无关的 [MT] 日志
# （如没装运行时的模拟器的 DVTAssertions 警告），真正的错误都带“error:”
export PATH="$HOME/.cargo/bin:$PATH"

XCODEGEN="$(command -v xcodegen || echo "$HOME/airhand-ios-setup/xcodegen/bin/xcodegen")"
"$XCODEGEN" generate >/dev/null

SERVER="${AIRHAND_SERVER:-}"
FP="${AIRHAND_SERVER_FP:-}"
[ -z "$SERVER" ] && echo "提示：没有设置 AIRHAND_SERVER，安装后要在“设置”里填服务器地址" >&2

# Rust 核心（真机）
bash scripts/build-rust.sh iphoneos release

if [ -n "${TEAM_ID:-}" ]; then
  METHOD="${EXPORT_METHOD:-development}"
  rm -rf build/Airhand.xcarchive build/export
  xcodebuild -project Airhand.xcodeproj -scheme Airhand -configuration Release -sdk iphoneos \
    -destination 'generic/platform=iOS' -archivePath build/Airhand.xcarchive \
    DEVELOPMENT_TEAM="$TEAM_ID" CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="Apple Development" \
    AIRHAND_SERVER="$SERVER" AIRHAND_SERVER_FP="$FP" -allowProvisioningUpdates archive 2>&1 | grep -E "error:|ARCHIVE (SUCCEEDED|FAILED)"
  cat > build/ExportOptions.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>$METHOD</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
EOF
  xcodebuild -exportArchive -archivePath build/Airhand.xcarchive -exportPath build/export \
    -exportOptionsPlist build/ExportOptions.plist -allowProvisioningUpdates 2>&1 | grep -E "error:|EXPORT (SUCCEEDED|FAILED)"
  echo "已生成：$(pwd)/build/export/Airhand.ipa"
  exit 0
fi

rm -rf build/dd-release build/Payload build/Airhand.ipa
mkdir -p build
# 失败时不能只丢一句 ** BUILD FAILED **：把全量日志留在 build/xcodebuild.log，
# 并且把 error: 行和末尾上下文回显到 CI 日志里，否则还得为看错误再跑一轮
if ! xcodebuild -project Airhand.xcodeproj -scheme Airhand -configuration Release -sdk iphoneos \
  -destination 'generic/platform=iOS' -derivedDataPath build/dd-release \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  AIRHAND_SERVER="$SERVER" AIRHAND_SERVER_FP="$FP" build > build/xcodebuild.log 2>&1; then
  echo "---- error: 行 ----" >&2
  grep -E "error:" build/xcodebuild.log | head -40 >&2 || true
  echo "---- 日志末尾 ----" >&2
  tail -60 build/xcodebuild.log >&2 || true
  echo "::error::xcodebuild 失败，完整日志见 build/xcodebuild.log" >&2
  exit 1
fi
grep -E "BUILD (SUCCEEDED|FAILED)" build/xcodebuild.log | tail -1

APP=build/dd-release/Build/Products/Release-iphoneos/Airhand.app
mkdir -p build/Payload
cp -R "$APP" build/Payload/
APP=build/Payload/Airhand.app
# ad-hoc 签名。默认写空权限（没有任何 capability）：免费的 Apple ID 申请不到 App Group，
# 带 App Group 的包在 AltStore / Sideloadly 里重新签名会报 -22410；用空字典签名还会把
# 构建阶段可能残留的权限一并清掉。没有 App Group 时 SharedStore 退回 App 自己的目录，
# 远程控制照常，但扩展读不到设置，「共享本机」用不了。
if [ "${KEEP_APP_GROUP:-0}" = "1" ]; then
  # 写进 App Group：重新签名的工具据此给扩展和 App 申请同一个 App Group（需要能申请该能力的开发者账号）
  APP_ENTITLEMENTS=Airhand/Airhand.entitlements
  EXT_ENTITLEMENTS=Broadcast/Broadcast.entitlements
else
  ENTITLEMENTS_DIR=build/entitlements-no-app-group
  mkdir -p "$ENTITLEMENTS_DIR"
  cat > "$ENTITLEMENTS_DIR/empty.entitlements" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict/></plist>
PLIST
  APP_ENTITLEMENTS=$ENTITLEMENTS_DIR/empty.entitlements
  EXT_ENTITLEMENTS=$ENTITLEMENTS_DIR/empty.entitlements
fi
codesign --force --sign - --entitlements "$EXT_ENTITLEMENTS" "$APP/PlugIns/AirhandBroadcast.appex"
codesign --force --sign - --entitlements "$APP_ENTITLEMENTS" "$APP"
(cd build && zip -qry Airhand.ipa Payload)
rm -rf build/Payload
if [ "${KEEP_APP_GROUP:-0}" = "1" ]; then
  echo "已生成：$(pwd)/build/Airhand.ipa（未正式签名，带 App Group：扩展与 App 可共用共享目录）"
else
  echo "已生成：$(pwd)/build/Airhand.ipa（未正式签名，不带 App Group：「共享本机」不可用，远程控制照常）"
fi
