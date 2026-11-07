"""步骤（action）编译。

硬失败 vs 降级的分界线：

- **步骤不可编码 → 硬失败**（``CASE_COMPILE_FAILED``）。静默少一个步骤会改变执行语义，
  用户会在错误的地方看到"通过"，这比编译失败危险得多。
- **字段可编码但有歧义 → 不猜**。例如未知动作、复合自然语言动作（"点击并输入"）
  一律失败并指出步骤号，让作者拆成两个步骤，而不是由编译器替他决定。

导航 URL 在编译期就做校验（绝对 URL + 不猜业务域名），因为 ``dry-run`` 对
``*.example`` / ``placeholder`` / ``your-`` 这类"编造的域名"是直接 blocked 的；
早一步失败能把错误留在有上下文的地方。
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urljoin, urlsplit

from .errors import CompileError, CompileIssue
from .locators import compile_locator
from .models import (
    ACTION_ALIASES,
    ACTION_KINDS,
    ACTION_LABELS,
    DEFAULT_RECORDS,
    RECORDS_BY_ACTION,
    TARGET_REQUIRED_ACTIONS,
)

# 复合动作的迹象：一旦出现，说明一步里塞了多个动作，必须由作者拆分
COMPOSITE_HINTS: tuple[str, ...] = ("、", "，", ",", "并", "然后", "&&", "/", "以及")

# dry-run 会 blocked 的"编造业务域名"迹象
GUESSED_HOST_MARKERS: tuple[str, ...] = (".example", "placeholder", "your-")

# key_sequence 条目的合法 event（外部 driver-contract 的 KeySequenceEntry）
KEY_SEQUENCE_EVENTS: tuple[str, ...] = ("down", "up", "press")

# 导航目标里的"待确认/占位"标记。
# 真实资产的常见写法是 `待确认-订单详情页`（页面名而非 URL）。若不挡住，加了 --base-url
# 之后会被拼成 `http://host/待确认-订单详情页` —— 一个**看起来合法**的假 URL，
# 比直接报错危险得多。
PENDING_TARGET_MARKERS: tuple[str, ...] = (
    "待确认",
    "待定",
    "待补充",
    "tbd",
    "todo",
    "xxx",
    "placeholder",
    "<",
    ">",
)


def validate_navigation_url(url: str, *, testcase_id: str, step: int | None, path: str) -> str:
    """校验导航 URL：绝对 http(s)、无空白/控制字符、主机名合法、非编造域名。

    校验强度对齐（并略严于）外部 Harness 的 ``z.string().url()``：
    ``urlsplit`` 只判断 scheme/netloc 是**不够**的——``http://foo bar/path`` 在 Python 侧
    能通过，而外部 schema 直接判 ``Invalid url``。这类差异必须挡在编译期，
    否则"本地全绿、真实联调才炸"。

    比外部更严的一点：我们要求 scheme ∈ http/https，因此 ``localhost:8080``
    （外部会被 ``new URL`` 理解为 scheme=``localhost:``）在这里被拒绝，
    并给出"请补 http://"的可执行提示。
    """
    if not isinstance(url, str) or not url.strip():
        raise CompileError(
            "CASE_COMPILE_FAILED", "导航 URL 为空", testcaseId=testcase_id, step=step, path=path
        )

    invalid_char = _INVALID_URL_CHARS.search(url)
    if invalid_char is not None:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"导航 URL 含空白或控制字符 {invalid_char.group(0)!r}：{url!r}；"
            "外部 Harness 的 z.string().url() 会判为 Invalid url",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        hint = (
            "；该值看起来像 host:port，请补上 http:// 前缀"
            if re.fullmatch(r"[A-Za-z0-9.\-]+:\d+", url.strip())
            else "；如为相对路径，请用 --base-url 指定基准地址"
        )
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"导航 URL 必须是绝对 http(s) 地址，得到 {url!r}{hint}",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    host = parts.hostname or ""
    host_problem = _hostname_problem(host)
    if host_problem is not None:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"导航 URL 的主机名非法（{host_problem}）：{url!r}",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    try:
        port = parts.port
    except ValueError as exc:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"导航 URL 的端口非法：{url!r}（{exc}）",
            testcaseId=testcase_id,
            step=step,
            path=path,
        ) from exc
    if port is not None and not 1 <= port <= 65535:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"导航 URL 的端口越界：{port}",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    if any(marker in host.lower() for marker in GUESSED_HOST_MARKERS):
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"导航 URL {url!r} 的主机名 {host!r} 看起来是编造的；"
            "dry-run 会直接 blocked（BUSINESS_URL_GUESS），请填入真实入口地址",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )
    return url


# URL 中不允许出现的字符：空白 + 控制字符（外部 z.string().url() 会因此判 Invalid url）
_INVALID_URL_CHARS = re.compile(r"[\s\x00-\x1f\x7f]")
# 单个主机标签：字母数字开头结尾，中间可含连字符，长度 <= 63
_HOST_LABEL = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")


def _hostname_problem(host: str) -> str | None:
    """主机名是否可用；返回问题描述或 None。"""
    if not host:
        return "缺少主机名"
    if host.startswith("[") and host.endswith("]"):
        return None  # IPv6 字面量
    if len(host) > 253:
        return "主机名过长"
    for label in host.split("."):
        if not _HOST_LABEL.match(label):
            return f"标签 {label!r} 含非法字符或连字符位置不对"
    return None


def validate_base_url(base_url: str, *, testcase_id: str, path: str = "entry.url") -> str:
    """``--base-url`` 与 case 的 ``entry.url`` 走**同一套**校验。

    这是曾经的真实缺陷：TC 没有 navigate 步骤时，``base_url`` 被直接写进 ``entry.url``，
    完全绕过了占位域名与 URL 结构校验，于是 ``--base-url https://business.example/``
    会产出一个 ``status: active`` 的 case，而真实 dry-run 判定它
    ``blocked: BUSINESS_URL_GUESS``。--base-url 是用户输入，不该享有任何豁免。

    另外把基准地址规范化成"目录语义"：``http://host/app`` → ``http://host/app/``，
    否则 ``urljoin`` 会把 ``app`` 吃掉（RFC 语义下最后一个路径段会被替换）。
    """
    reject_pending_target(base_url, testcase_id=testcase_id, step=None, path=path)
    validated = validate_navigation_url(base_url, testcase_id=testcase_id, step=None, path=path)

    parts = urlsplit(validated)
    if parts.path and not parts.path.endswith("/"):
        validated = validated + "/"
    return validated


def _looks_like_relative_path(value: str) -> bool:
    """判断一个非绝对地址是否像**相对路径**（而不是页面名/待确认标记）。

    相对路径是纯 ASCII、无空白、无中日韩字符的片段；`待确认-订单详情页` 这类页面名
    不是路径，绝不能被拼成 URL。
    """
    if not value or any(char.isspace() for char in value):
        return False
    if any("\u4e00" <= char <= "\u9fff" for char in value):
        return False
    return value.isascii()


def reject_pending_target(value: str, *, testcase_id: str, step: int | None, path: str) -> None:
    """拒绝"待确认/占位"标记充当可执行地址。"""
    lowered = value.lower()
    hit = next((marker for marker in PENDING_TARGET_MARKERS if marker in lowered), None)
    if hit is None:
        return
    raise CompileError(
        "CASE_COMPILE_FAILED",
        f"导航地址 {value!r} 含有待确认/占位标记 {hit!r}，它不是可执行的入口地址；"
        "请填入真实 URL，或先用 Harness 在 live page 上确认入口（不会用 --base-url 把它拼成假 URL）",
        testcaseId=testcase_id,
        step=step,
        path=path,
    )


def _normalize_action(raw: str, *, testcase_id: str, step: int, path: str) -> tuple[str, bool]:
    """把输入动作名归一化为 case 动作。

    返回 ``(action, is_clear)``；``is_clear`` 表示"清空输入框"，它由 ``type`` + 空串表达。
    """
    text = raw.strip()
    if any(hint in text for hint in COMPOSITE_HINTS):
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"动作 {text!r} 看起来是复合动作（含分隔符或多个动词）；请拆成多个 step，"
            "编译器不会替作者决定执行顺序",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    lowered = text.lower()
    if lowered == "clear":
        return "type", True
    if lowered in ("reload", "back", "forward"):
        # navigation_history 的 direction 由原词决定
        return "navigation_history", False
    if lowered in ACTION_ALIASES:
        return ACTION_ALIASES[lowered], False
    if lowered in ACTION_KINDS:
        return lowered, False

    raise CompileError(
        "CASE_COMPILE_FAILED",
        f"未知动作 {text!r}；可用动作：{', '.join(ACTION_KINDS)}"
        f"（别名：{', '.join(sorted(ACTION_ALIASES))}）",
        testcaseId=testcase_id,
        step=step,
        path=path,
    )


def _direction_for(raw: str) -> str:
    lowered = raw.strip().lower()
    return lowered if lowered in ("back", "forward", "reload") else "back"


def compile_step(
    step: Any,
    *,
    testcase_id: str,
    index: int,
    base_url: str | None = None,
) -> dict[str, Any]:
    """编译单个 TC step 为 case step。任何不可编码的情况都抛 CompileError。"""
    path = f"steps[{index}]"
    if not isinstance(step, dict):
        raise CompileError(
            "CASE_COMPILE_FAILED", "步骤必须是对象", testcaseId=testcase_id, path=path
        )

    step_no = step.get("step")
    if not isinstance(step_no, int) or step_no < 1:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"步骤序号非法：{step_no!r}（应是从 1 开始的整数）",
            testcaseId=testcase_id,
            path=f"{path}.step",
        )

    raw_action = step.get("action")
    if not isinstance(raw_action, str) or not raw_action.strip():
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "步骤缺少 action",
            testcaseId=testcase_id,
            step=step_no,
            path=f"{path}.action",
        )

    action, is_clear = _normalize_action(
        raw_action, testcase_id=testcase_id, step=step_no, path=f"{path}.action"
    )
    raw_target = step.get("target")
    raw_value = step.get("value")
    compiled: dict[str, Any] = {"kind": action}

    if action == "navigate":
        url = raw_target.get("url") if isinstance(raw_target, dict) else None
        if not isinstance(url, str) or not url.strip():
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "navigate 步骤的 target 必须形如 {url: ...}",
                testcaseId=testcase_id,
                step=step_no,
                path=f"{path}.target.url",
            )
        reject_pending_target(url, testcase_id=testcase_id, step=step_no, path=f"{path}.target.url")
        if not urlsplit(url).scheme:
            # 只有"像相对路径"的值才允许拼接，避免把页面名/待确认标记拼成假 URL。
            if base_url and _looks_like_relative_path(url):
                url = urljoin(base_url, url)
            elif base_url:
                raise CompileError(
                    "CASE_COMPILE_FAILED",
                    f"导航目标 {url!r} 既不是绝对 URL，也不像相对路径，无法用 --base-url 解析；"
                    "请填入真实入口 URL",
                    testcaseId=testcase_id,
                    step=step_no,
                    path=f"{path}.target.url",
                )
        compiled["url"] = validate_navigation_url(
            url, testcase_id=testcase_id, step=step_no, path=f"{path}.target.url"
        )

    elif action == "navigation_history":
        compiled["direction"] = _direction_for(raw_action)

    elif action == "press_key":
        key = raw_value.get("key") if isinstance(raw_value, dict) else raw_value
        if not isinstance(key, str) or not key.strip():
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "press_key 需要 value.key（或 value 直接给按键名）",
                testcaseId=testcase_id,
                step=step_no,
                path=f"{path}.value",
            )
        compiled["key"] = key

    elif action == "wait":
        compiled["condition"] = _compile_wait_condition(
            raw_target, testcase_id=testcase_id, step=step_no, path=f"{path}.target"
        )

    elif action == "scroll":
        target = _maybe_locator(raw_target, testcase_id=testcase_id, step=step_no, path=f"{path}.target")
        if target is not None:
            compiled["target"] = target
        dx = raw_value.get("dx") if isinstance(raw_value, dict) else None
        dy = raw_value.get("dy") if isinstance(raw_value, dict) else None
        if not isinstance(dx, (int, float)) or not isinstance(dy, (int, float)):
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "scroll 需要 value.dx 与 value.dy 数值",
                testcaseId=testcase_id,
                step=step_no,
                path=f"{path}.value",
            )
        compiled["dx"] = dx
        compiled["dy"] = dy

    elif action == "key_sequence":
        keys = raw_value.get("keys") if isinstance(raw_value, dict) else None
        compiled["keys"] = compile_key_sequence(
            keys, testcase_id=testcase_id, step=step_no, path=f"{path}.value.keys"
        )

    elif action == "scroll_until_visible":
        target = _maybe_locator(raw_target, testcase_id=testcase_id, step=step_no, path=f"{path}.target")
        if target is None:
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "scroll_until_visible 必须有 target",
                testcaseId=testcase_id,
                step=step_no,
                path=f"{path}.target",
            )
        max_scrolls = raw_value.get("maxScrolls") if isinstance(raw_value, dict) else None
        step_y = raw_value.get("stepY") if isinstance(raw_value, dict) else None
        if not isinstance(max_scrolls, int) or not isinstance(step_y, (int, float)):
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "scroll_until_visible 需要 value.maxScrolls 与 value.stepY（Harness 不做隐含默认）",
                testcaseId=testcase_id,
                step=step_no,
                path=f"{path}.value",
            )
        compiled["target"] = target
        compiled["maxScrolls"] = max_scrolls
        compiled["stepY"] = step_y

    elif action == "drag":
        # drag 需要"源"与"目标"两个 locator，TC schema 只能给出一个 target，
        # 硬编会导致"拖到自己身上"这种看起来通过、实则没测到东西的用例。
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "drag 需要源与目标两个 locator，当前输入结构无法表达；请在用例中拆解或使用 Harness 手工编写",
            testcaseId=testcase_id,
            step=step_no,
            path=f"{path}.action",
        )

    else:
        # 其余动作都需要 locator 目标
        target = _maybe_locator(raw_target, testcase_id=testcase_id, step=step_no, path=f"{path}.target")
        if target is None:
            raise CompileError(
                "CASE_COMPILE_FAILED",
                f"{action} 步骤必须有 target（语义 locator）",
                testcaseId=testcase_id,
                step=step_no,
                path=f"{path}.target",
            )
        compiled["target"] = target

        if is_clear:
            # 清空 = 输入空串；case.v1 的 type 用 value 承载文本
            compiled["value"] = ""
        elif action == "type":
            compiled["value"] = _compile_type_value(
                raw_value, testcase_id=testcase_id, step=step_no, path=f"{path}.value"
            )
        elif action == "select":
            compiled["values"] = _compile_select_values(
                raw_value, testcase_id=testcase_id, step=step_no, path=f"{path}.value"
            )
        elif action == "toggle":
            checked = raw_value.get("checked") if isinstance(raw_value, dict) else True
            compiled["checked"] = bool(checked) if isinstance(checked, bool) else True
        elif action == "upload":
            compiled["filePath"] = _compile_file_path(
                raw_value, testcase_id=testcase_id, step=step_no, path=f"{path}.value"
            )

    return {
        "id": _step_id(step_no, action, step.get("id")),
        "title": _step_title(step_no, action, step.get("title")),
        "annotation": _step_annotation(action, compiled),
        "records": _records_for(action, step),
        "action": compiled,
    }


def _maybe_locator(raw_target: Any, *, testcase_id: str, step: int, path: str) -> dict[str, Any] | None:
    """编译 target；``nl`` 目标无法写入静态 case，视为硬失败（步骤不能被静默丢弃）。"""
    if raw_target is None:
        return None
    compiled, review = compile_locator(raw_target, testcase_id=testcase_id, step=step, path=path)
    if review is not None:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"{review}；请先用 Harness 在 live page 上定位后再编译（编译器不会伪造 selector）",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )
    return compiled


def _compile_wait_condition(raw_target: Any, *, testcase_id: str, step: int, path: str) -> dict[str, Any]:
    """把 wait 的目标翻译成 case 的 wait condition。

    优先保留**语义 locator 的形状**（``locator-visible``）：TC 给的是 locator，
    降级成 ``{type: text}`` 会丢掉 ``exact`` 之类的定位语义。
    ``{type: text/text}`` 与 ``{url}`` 作为显式条件形式保留支持。
    """
    if not isinstance(raw_target, dict):
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "wait 步骤的 target 必须给出 url 或语义 locator",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )
    if isinstance(raw_target.get("url"), str) and raw_target["url"].strip():
        return {"type": "url", "url": raw_target["url"]}

    if "kind" in raw_target:
        locator = _maybe_locator(raw_target, testcase_id=testcase_id, step=step, path=path)
        if locator is None:
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "wait 步骤缺少有效目标",
                testcaseId=testcase_id,
                step=step,
                path=path,
            )
        return {"type": "locator-visible", "locator": locator}

    if raw_target.get("type") == "text" and isinstance(raw_target.get("text"), str) and raw_target["text"].strip():
        return {"type": "text", "text": raw_target["text"]}

    raise CompileError(
        "CASE_COMPILE_FAILED",
        "wait 步骤的 target 无法识别：需要 {url: ...}、语义 locator，或 {type: text, text: ...}",
        testcaseId=testcase_id,
        step=step,
        path=path,
    )


def compile_key_sequence(keys: Any, *, testcase_id: str, step: int, path: str) -> list[Any]:
    """逐项校验 ``KeySequenceEntry``。

    外部契约是 ``string | { key: string; event: "down" | "up" | "press" }``。
    这里不做结构校验的代价很隐蔽：真实 **dry-run 也会放行**（实测 ``status: ready``），
    只有执行期 ``actionFrom()`` 才抛 ``invalid key_sequence entry`` ——
    也就是说错误会在"跑起来之后"才出现，正是最难排查的位置。
    """
    if not isinstance(keys, list) or not keys:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "key_sequence 需要 value.keys 给出非空按键序列",
            testcaseId=testcase_id,
            step=step,
            path=path,
        )

    compiled: list[Any] = []
    for index, entry in enumerate(keys):
        entry_path = f"{path}[{index}]"

        if isinstance(entry, str):
            if not entry.strip():
                raise CompileError(
                    "CASE_COMPILE_FAILED",
                    "key_sequence 的字符串条目不能为空",
                    testcaseId=testcase_id,
                    step=step,
                    path=entry_path,
                )
            compiled.append(entry)
            continue

        if isinstance(entry, dict):
            key = entry.get("key")
            if not isinstance(key, str) or not key.strip():
                raise CompileError(
                    "CASE_COMPILE_FAILED",
                    "key_sequence 的对象条目缺少非空 key",
                    testcaseId=testcase_id,
                    step=step,
                    path=f"{entry_path}.key",
                )
            event = entry.get("event")
            if event not in KEY_SEQUENCE_EVENTS:
                raise CompileError(
                    "CASE_COMPILE_FAILED",
                    f"key_sequence 的 event 非法：{event!r}（可用：{', '.join(KEY_SEQUENCE_EVENTS)}）",
                    testcaseId=testcase_id,
                    step=step,
                    path=f"{entry_path}.event",
                )
            compiled.append({"key": key, "event": event})
            continue

        raise CompileError(
            "CASE_COMPILE_FAILED",
            f"key_sequence 条目必须是字符串或 {{key, event}} 对象，得到 {type(entry).__name__}",
            testcaseId=testcase_id,
            step=step,
            path=entry_path,
        )

    return compiled


def _compile_type_value(raw_value: Any, *, testcase_id: str, step: int, path: str) -> Any:
    """type 的写入值：变量引用（运行时由 Harness 注入）或字面量。"""
    if isinstance(raw_value, str):
        return raw_value
    if isinstance(raw_value, dict) and raw_value.get("kind") == "input":
        name = raw_value.get("name")
        if not isinstance(name, str) or not name.strip():
            raise CompileError(
                "CASE_COMPILE_FAILED",
                "type 的变量输入缺少 name",
                testcaseId=testcase_id,
                step=step,
                path=f"{path}.name",
            )
        return {"kind": "input", "name": name, **({"secret": True} if raw_value.get("secret") else {})}
    raise CompileError(
        "CASE_COMPILE_FAILED",
        "type 的 value 必须是字符串或 {kind: input, name: ...}",
        testcaseId=testcase_id,
        step=step,
        path=path,
    )


def _compile_select_values(raw_value: Any, *, testcase_id: str, step: int, path: str) -> list[str]:
    if isinstance(raw_value, dict) and raw_value.get("kind") == "option":
        value = raw_value.get("value")
        if isinstance(value, str) and value.strip():
            return [value]
    raise CompileError(
        "CASE_COMPILE_FAILED",
        "select 的 value 必须是 {kind: option, value: ...}",
        testcaseId=testcase_id,
        step=step,
        path=path,
    )


def _compile_file_path(raw_value: Any, *, testcase_id: str, step: int, path: str) -> Any:
    if isinstance(raw_value, str) and raw_value.strip():
        return raw_value
    if isinstance(raw_value, list) and raw_value and all(isinstance(item, str) for item in raw_value):
        return list(raw_value)
    if isinstance(raw_value, dict) and raw_value.get("kind") == "option" and isinstance(raw_value.get("value"), str):
        return raw_value["value"]
    raise CompileError(
        "CASE_COMPILE_FAILED",
        "upload 需要 value 给出文件路径（字符串或字符串数组）",
        testcaseId=testcase_id,
        step=step,
        path=path,
    )


def _step_id(step_no: int, action: str, explicit: Any) -> str:
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    return f"step-{step_no}-{action}"


def _step_title(step_no: int, action: str, explicit: Any) -> str:
    """步骤标题面向人读；没有显式标题时用中文动作名，而不是把机器词表甩给用户。"""
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    return f"步骤 {step_no}：{ACTION_LABELS.get(action, action)}"


def _step_annotation(action: str, compiled: dict[str, Any]) -> str:
    if action == "navigate":
        return f"打开 {compiled.get('url')}，记录导航结果"
    if action == "navigation_history":
        return f"浏览器{compiled.get('direction')}，记录最终 URL"
    return f"{ACTION_LABELS.get(action, action)}，记录执行状态"


def _records_for(action: str, step: dict[str, Any]) -> list[str]:
    explicit = step.get("records")
    if isinstance(explicit, list) and explicit and all(isinstance(item, str) and item for item in explicit):
        return list(explicit)
    return list(RECORDS_BY_ACTION.get(action, DEFAULT_RECORDS))


def collect_required_inputs(case_steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """从已编译的步骤里收集变量输入（与 dry-run 的扫描口径一致）。

    发现即声明，避免"用了变量却没声明"导致的运行期失败。
    """
    found: list[dict[str, Any]] = []
    seen: set[str] = set()

    def walk(value: Any) -> None:
        if isinstance(value, list):
            for item in value:
                walk(item)
            return
        if not isinstance(value, dict):
            return
        if value.get("kind") == "input" and isinstance(value.get("name"), str):
            name = value["name"]
            if name not in seen:
                seen.add(name)
                entry: dict[str, Any] = {
                    "name": name,
                    "secret": bool(value.get("secret", False)),
                    "required": True,
                }
                found.append(entry)
        for child in value.values():
            walk(child)

    walk(case_steps)
    return found


def extract_entry_url(case_steps: list[dict[str, Any]]) -> str | None:
    """取第一个 navigate 步骤的 URL 作为 case 入口。"""
    for step in case_steps:
        action = step.get("action") or {}
        if action.get("kind") == "navigate" and isinstance(action.get("url"), str):
            return action["url"]
    return None


__all__ = [
    "COMPOSITE_HINTS",
    "GUESSED_HOST_MARKERS",
    "KEY_SEQUENCE_EVENTS",
    "PENDING_TARGET_MARKERS",
    "collect_required_inputs",
    "compile_key_sequence",
    "compile_step",
    "extract_entry_url",
    "reject_pending_target",
    "validate_base_url",
    "validate_navigation_url",
]
