//! 访问密码的登录页（`AIRHAND_WEB_PASSWORD` 设了才存在）。
//!
//! 以前靠浏览器自带的 HTTP Basic 弹窗收密码：那只框由浏览器绘制，样式改不了，第一眼很简陋。
//! 现在改成自己渲染的一页表单（`GET /login` 显示，`POST /login` 收密码），登录成功照旧发同一个
//! Cookie（见 [`crate::auth`]），所以 `/ws` 的握手也照样带得上凭据。
//!
//! 几处刻意的约束：
//! * 页面不发脚本（`script-src 'self'`，这里没有可载入的脚本文件），提交就是普通表单 POST，
//!   登录成功用 303 跳回去，避免刷新时重复提交；
//! * `next` 只接受同源的绝对路径（`/` 开头且不是 `//`），防止被当成开放重定向；
//! * 密码错时不区分「没填」和「填错」，一律 500ms 之后回同一页：和 Basic 时代的等待一致。
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::header::{ACCEPT_LANGUAGE, LOCATION, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use tokio::time::{Duration, sleep};

use crate::http::{App, Conn};

/// 登录页与登录提交的路径
pub const PATH: &str = "/login";

/// 退出登录（清掉 Cookie 再回登录页）
pub const LOGOUT: &str = "/logout";

const MAX_BODY: usize = 4096;

/// 需要登录时给浏览器看的那一页
pub async fn page(State(app): State<Arc<App>>, req: Request) -> Response {
    let next =
        query_param(req.uri().query(), "next").map_or_else(|| "/".to_string(), |n| safe_next(&n));
    // 已经登录过（Cookie 还有效）就别再走一遍表单
    if let Some(auth) = &app.auth
        && auth.cookie_ok(req.headers())
    {
        return redirect(&next);
    }
    Html(render(lang(req.headers()), &next, false)).into_response()
}

/// 收密码：对了发 Cookie 跳到 `next`，错了回同一页并标一下
pub async fn submit(State(app): State<Arc<App>>, req: Request) -> Response {
    let secure = req.extensions().get::<Conn>().is_some_and(|c| c.tls);
    let headers = req.headers().clone();
    let body = match axum::body::to_bytes(req.into_body(), MAX_BODY).await {
        Ok(b) => b,
        Err(_) => return (StatusCode::BAD_REQUEST, "Airhand: form too large").into_response(),
    };
    let form = String::from_utf8_lossy(&body);
    let next = form_field(&form, "next").map_or_else(|| "/".to_string(), |n| safe_next(&n));
    let password = form_field(&form, "password").unwrap_or_default();

    let Some(auth) = &app.auth else {
        // 没设密码了（服务端刚重启换了配置）：直接把登录页让开
        return redirect(&next);
    };
    if auth.accepts(&password) {
        let mut res = redirect(&next);
        res.headers_mut().append(SET_COOKIE, auth.cookie(secure));
        return res;
    }
    // 和 Basic 时代一样的减速：让暴力猜测更难
    sleep(Duration::from_millis(500)).await;
    (
        StatusCode::UNAUTHORIZED,
        Html(render(lang(&headers), &next, true)),
    )
        .into_response()
}

/// 退出登录：把 Cookie 换成过期值，再回登录页。
/// 没有设置密码的部署点了也只是刷新一页，不做特殊处理
pub async fn logout(req: Request) -> Response {
    let secure = req.extensions().get::<Conn>().is_some_and(|c| c.tls);
    let mut res = redirect(PATH);
    res.headers_mut()
        .append(SET_COOKIE, crate::auth::Auth::clear(secure));
    res
}

/// 未登录的浏览器导航：302 到登录页，把原本要去的地方带上
pub fn to_login(req_path_and_query: &str) -> Response {
    let mut res = Response::new(axum::body::Body::empty());
    *res.status_mut() = StatusCode::FOUND;
    let target = format!(
        "{PATH}?next={}",
        percent_encode(req_path_and_query.as_bytes())
    );
    if let Ok(v) = HeaderValue::from_str(&target) {
        res.headers_mut().insert(LOCATION, v);
    }
    res
}

fn redirect(next: &str) -> Response {
    let mut res = Response::new(axum::body::Body::empty());
    *res.status_mut() = StatusCode::SEE_OTHER;
    let target = HeaderValue::from_str(next).unwrap_or_else(|_| HeaderValue::from_static("/"));
    res.headers_mut().insert(LOCATION, target);
    res
}

/// `next` 只能是同源的绝对路径：`/` 开头、不是协议相对地址、不带反斜杠与控制字符
fn safe_next(raw: &str) -> String {
    let ok = raw.starts_with('/')
        && !raw.starts_with("//")
        && !raw.contains('\\')
        && !raw.chars().any(|c| c.is_control() || c.is_whitespace());
    if ok { raw.to_string() } else { "/".to_string() }
}

enum Lang {
    Zh,
    En,
}

fn lang(headers: &HeaderMap) -> Lang {
    let raw = headers
        .get(ACCEPT_LANGUAGE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if raw.to_ascii_lowercase().starts_with("zh") {
        Lang::Zh
    } else {
        Lang::En
    }
}

fn form_field(form: &str, key: &str) -> Option<String> {
    form.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (percent_decode(k) == key).then(|| percent_decode(v))
    })
}

fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    let q = query?;
    q.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (percent_decode(k) == key).then(|| percent_decode(v))
    })
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(b) => {
                        out.push(b);
                        i += 3;
                    }
                    None => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode(raw: &[u8]) -> String {
    let mut out = String::with_capacity(raw.len());
    for &b in raw {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            // 只留 `/` 和 `?`：`&` `=` 必须编码，否则 next 里的查询串会被表单解析当成另一个字段
            b'/' | b'?' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// 应用图标（和 `client/src/components/Logo.tsx` 同一份矢量图）
const LOGO: &str = r##"<svg width="40" height="40" viewBox="0 0 1024 1024" aria-hidden="true">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7B5CFF"/><stop offset="0.52" stop-color="#4C7DFF"/><stop offset="1" stop-color="#12D3EE"/></linearGradient></defs>
<rect x="32" y="32" width="960" height="960" rx="224" fill="url(#bg)"/>
<g fill="none" stroke="#fff" stroke-linecap="round" stroke-width="54"><path d="M 330 409 A 154 154 0 0 1 484 255"/><path d="M 226 409 A 258 258 0 0 1 484 151" stroke-opacity="0.6"/></g>
<path fill="#fff" stroke="#fff" stroke-width="44" stroke-linejoin="round" d="M 484 409 L 484 783 L 583 700 L 645 846 L 708 820 L 645 674 L 770 674 Z"/>
</svg>"##;

/// 登录页：一屏、一张卡、一个密码框（无脚本，普通表单 POST 提交）
fn render(lang: Lang, next: &str, wrong: bool) -> String {
    let (title, sub, label, placeholder, button, error, footnote, tag) = match lang {
        Lang::Zh => (
            "登录 Airhand 控制台",
            "输入访问密码，继续管理这台服务器的远程连接",
            "访问密码",
            "请输入密码",
            "登录",
            "密码不对，再试一次",
            "密码只用于本机控制台的访问校验，不会被保存到浏览器以外的地方",
            "zh-CN",
        ),
        Lang::En => (
            "Sign in to Airhand",
            "Enter the access password to manage this server's remote connections",
            "Access password",
            "Enter password",
            "Sign in",
            "That password isn't right. Try again.",
            "The password only gates this console; it is never stored outside your browser",
            "en",
        ),
    };
    let err = if wrong {
        format!(
            r#"<p class="err" role="alert"><span aria-hidden="true">!</span><span>{}</span></p>"#,
            escape_html(error)
        )
    } else {
        String::new()
    };
    format!(
        r#"<!doctype html>
<html lang="{tag}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>{title} · Airhand</title>
<link rel="icon" href="data:,">
<style>
:root {{
  color-scheme: light dark;
  --bg: #f2f2f5;
  --card: #ffffff;
  --text: #14141a;
  --text-2: #5b5b66;
  --line: #d9d9e0;
  --well: #ffffff;
  --accent: #3b63d9;
  --accent-hover: #3355c4;
  --accent-text: #ffffff;
  --err-text: #a3231b;
  --err-bg: #fdecea;
  --shadow: 0 1px 2px rgba(16, 18, 27, 0.06), 0 12px 32px -12px rgba(16, 18, 27, 0.18);
}}
@media (prefers-color-scheme: dark) {{
  :root {{
    --bg: #141414;
    --card: #1f1f1f;
    --text: #ededed;
    --text-2: #a3a3a3;
    --line: #3a3a3a;
    --well: #191919;
    --accent: #3b63d9;
    --accent-hover: #4a70e4;
    --accent-text: #ffffff;
    --err-text: #ff9b95;
    --err-bg: #2b1a19;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.5), 0 18px 40px -20px rgba(0, 0, 0, 0.8);
  }}
}}
@media (prefers-contrast: more) {{
  :root {{ --line: #767680; --text-2: #3d3d45; }}
  @media (prefers-color-scheme: dark) {{
    :root {{ --line: #8a8a8a; --text-2: #d0d0d0; }}
  }}
}}
* {{ box-sizing: border-box; }}
/* 卡片带 30px 内边距：不开 border-box 的话 100% 宽会把右边界顶出视口（手机窄屏必现） */
*, *::before, *::after {{ box-sizing: border-box; }}
html, body {{ height: 100%; }}
body {{
  margin: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--bg);
  color: var(--text);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC",
    "Segoe UI", "Microsoft YaHei", Roboto, "Helvetica Neue", Arial, sans-serif;
  -webkit-font-smoothing: antialiased;
}}
/* 背景只放两团很淡的品牌色光，纯渐变实现；不要模糊、半透明的"玻璃"层 */
body::before {{
  content: "";
  position: fixed;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(620px 420px at 16% 10%, rgba(123, 92, 255, 0.16), transparent 70%),
    radial-gradient(560px 400px at 86% 90%, rgba(18, 211, 238, 0.14), transparent 72%);
}}
@media (prefers-color-scheme: dark) {{
  body::before {{
    background:
      radial-gradient(620px 420px at 16% 10%, rgba(123, 92, 255, 0.28), transparent 70%),
      radial-gradient(560px 400px at 86% 90%, rgba(18, 211, 238, 0.18), transparent 72%);
  }}
}}
@media (prefers-contrast: more) {{
  body::before {{ background: none; }}
}}
.card {{
  position: relative;
  overflow: hidden;
  width: min(404px, 100%);
  max-width: 100%;
  padding: 32px 30px 26px;
  border-radius: 18px;
  background: var(--card);
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
}}
/* 卡片顶部一条品牌色细线，替代装饰性插图 */
.card::before {{
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: linear-gradient(90deg, #7b5cff, #4c7dff, #12d3ee);
}}
.brand {{ display: flex; align-items: center; gap: 10px; margin-bottom: 22px; }}
.brand svg {{ display: block; border-radius: 11px; box-shadow: 0 4px 12px -4px rgba(76, 125, 255, 0.55); }}
.brand-name {{ font-size: 15px; font-weight: 600; letter-spacing: 0.2px; }}
h1 {{ margin: 0 0 7px; font-size: 22px; line-height: 1.3; font-weight: 700; letter-spacing: -0.2px; }}
.sub {{ margin: 0 0 22px; font-size: 13.5px; line-height: 1.65; color: var(--text-2); }}
form {{ display: flex; flex-direction: column; gap: 9px; }}
label {{ font-size: 12.5px; font-weight: 600; color: var(--text-2); }}
input[type="password"] {{
  width: 100%;
  height: 46px;
  padding: 0 14px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--well);
  color: var(--text);
  font: inherit;
  font-size: 15px;
  letter-spacing: 0.04em;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}}
input[type="password"]::-ms-reveal {{ display: none; }}
input[type="password"]:focus-visible {{
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(59, 99, 217, 0.35);
}}
button {{
  height: 46px;
  margin-top: 6px;
  border: 0;
  border-radius: 12px;
  background: var(--accent);
  color: var(--accent-text);
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease;
}}
button:hover {{ background: var(--accent-hover); }}
button:focus-visible {{ outline: 2px solid var(--text); outline-offset: 2px; }}
.err {{
  display: flex;
  gap: 8px;
  align-items: flex-start;
  margin: 14px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--err-bg);
  color: var(--err-text);
  font-size: 12.5px;
  line-height: 1.5;
}}
.err span[aria-hidden] {{
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  border-radius: 50%;
  background: currentColor;
  color: var(--err-bg);
  font-size: 11px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
}}
.foot {{ margin: 16px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--text-2); }}
/* 手机窄屏：24px 外白留着太白，收到 16px 让卡片两侧有呼吸；内边距同步收窄 */
@media (max-width: 420px) {{
  body {{ padding: 16px; }}
  .card {{ padding: 26px 20px 22px; }}
}}
@media (prefers-reduced-motion: reduce) {{
  * {{ transition: none !important; }}
}}
</style>
</head>
<body>
<main class="card">
  <div class="brand">{LOGO}<span class="brand-name">Airhand</span></div>
  <h1>{title}</h1>
  <p class="sub">{sub}</p>
  <form method="post" action="/login">
    <input type="hidden" name="next" value="{next}">
    <label for="password">{label}</label>
    <input id="password" name="password" type="password" autocomplete="current-password"
      placeholder="{placeholder}" required autofocus>
    <button type="submit">{button}</button>
  </form>
  {err}
  <p class="foot">{footnote}</p>
</main>
</body>
</html>
"#,
        next = escape_html(next),
    )
}
