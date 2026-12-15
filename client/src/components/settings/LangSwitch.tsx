// 语言切换（中文 / EN）。设置面板的「外观与语言」里用它，网页版不支持被控端时的提示页面也用它
// （见 components/WebUnsupported.tsx）。
//
// 每个选项都用它自己的语言书写：看不懂当前语言的人也能找到自己那一项。
import { api } from "../../lib/api";
import { setLang, useLang, type Lang } from "../../lib/i18n";

const LANGS: { id: Lang; label: string }[] = [
  { id: "zh", label: "中文" },
  { id: "en", label: "EN" },
];

export function LangSwitch() {
  const lang = useLang();
  const choose = (l: Lang) => {
    setLang(l);
    // 同步给 Rust 端：托盘菜单、窗口标题、之后产生的提示与错误
    void api.setLanguage(l);
  };
  return (
    <div className="segmented lang-switch" role="group" aria-label="Language / 语言" title="Language / 语言">
      {LANGS.map((l) => (
        <button key={l.id} className={lang === l.id ? "active" : ""} aria-pressed={lang === l.id} onClick={() => choose(l.id)}>
          {l.label}
        </button>
      ))}
    </div>
  );
}
