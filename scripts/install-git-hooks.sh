#!/usr/bin/env bash
# 安装/更新 Airhand 本地 git 钩子。
#
# 作用：提交前自动跑设计守则检查，违规直接阻断 commit，
# 不至于等推到 CI 才发现材质违规。
#
# 用法：
#   bash scripts/install-git-hooks.sh          # 安装
#   bash scripts/install-git-hooks.sh --remove # 卸载
#
# 说明：钩子只写 .git/hooks/pre-commit，不碰仓库内任何被跟踪文件；
# 想临时跳过检查用 `git commit --no-verify`（请仅用于明确知情的紧急场景）。

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ ! -d .git ]; then
  echo "✗ 当前目录不是 git 仓库：$ROOT" >&2
  exit 1
fi

HOOK=".git/hooks/pre-commit"

if [ "${1:-}" = "--remove" ]; then
  if [ -f "$HOOK" ] && grep -q "Airhand design guard" "$HOOK" 2>/dev/null; then
    rm -f "$HOOK"
    echo "✓ 已移除 Airhand 设计守则钩子"
  else
    echo "· 未发现 Airhand 钩子，无需卸载"
  fi
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "✗ 未找到 node，请先安装 Node.js >= 18" >&2
  exit 1
fi

cat > "$HOOK" <<'HOOKEOF'
#!/usr/bin/env bash
# Airhand design guard (由 scripts/install-git-hooks.sh 生成)
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

echo "→ 材质合规检查（AGENTS.md 第二条守则）"
if ! node scripts/check-native-materials.mjs --strict; then
  echo ""
  echo "✗ 材质合规检查未通过，提交已阻断。"
  echo "  修复指引见 docs/standards/01-native-materials.md；"
  echo "  确属例外请在该行加 \`materials-allow: 原因\` 注释放行。"
  exit 1
fi

echo "→ 设计规范检查（AGENTS.md 第三条守则）"
if ! node scripts/check-design.mjs --strict; then
  echo ""
  echo "✗ 设计规范检查未通过，提交已阻断。"
  echo "  对比度 / 字号 / 无障碍的判定口径见 docs/standards/common-a11y.md。"
  exit 1
fi
echo "✓ 检查通过"
HOOKEOF

chmod +x "$HOOK"
echo "✓ 已安装 pre-commit 钩子：$HOOK"
echo "  提交前会自动跑 check-native-materials.mjs --strict 与 check-design.mjs --strict"
echo "  卸载：bash scripts/install-git-hooks.sh --remove"
