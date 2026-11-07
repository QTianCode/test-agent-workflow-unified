"""输入指纹：阶段缓存判断的事实基础。

三条设计约束：

1. **稳定**：同一份输入任意次调用得到同一个 hash。路径排序固定、分隔符统一为 ``/``、
   组合顺序显式——否则"什么都没改却被判为 stale"会让人再也不敢信任缓存。
2. **不含密钥**：配置指纹只取**非敏感子集**，绝不读取或写入 API Key 的值；
   日志侧另有 :func:`redact` 兜底。指纹一旦把密钥卷进来，密钥就会顺着 hash 与日志外流。
3. **可解释**：:func:`input_fingerprint` 同时返回组成来源 ``parts``，
   出问题时能直接回答"这个阶段为什么被判为 stale"。
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, Iterable

# 敏感键名：命中即从指纹内容中剔除（不参与 hash）
SECRET_KEY_PATTERN = re.compile(
    r"(api[-_]?key|secret|token|password|passwd|pwd|credential|cookie|authorization)",
    re.IGNORECASE,
)

# 日志脱敏：`apiKey: sk-xxx` 这类赋值。
# 值前允许 `Bearer ` 前缀：否则 `Authorization: Bearer <token>` 只会掩掉 "Bearer" 这个词，
# 令牌本体留在原地（实测漏过一次，令牌才 30 字符，也不够长串规则兜底）。
_ASSIGNMENT_PATTERN = re.compile(
    r"(?i)\b(api[-_]?key|secret|token|password|passwd|pwd|credential|authorization)\b"
    r"(\s*[:=]\s*)(?:bearer\s+)?(\S+)"
)
# 常见 token 形态
_TOKEN_PATTERN = re.compile(r"\b(?:sk|pk|ak|ghp|xox[baprs])-[A-Za-z0-9_\-]{8,}\b")
# 30 字符级的 JWT / Bearer 令牌不会被下面的长串规则（32+）兜住，必须单独认。
# 实测：`Authorization: Bearer eyJhbGciOiJIUzI1NiJ9abcdefghij`（令牌 30 字符）
# 曾经整段漏出去——赋值规则只吃到 `Bearer` 这个词，剩下的令牌无人认领。
_BEARER_PATTERN = re.compile(r"(?i)\b(bearer)(\s+)([A-Za-z0-9_\-.=]{8,})")
_JWT_PATTERN = re.compile(r"\beyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]*")
_LONG_OPAQUE_PATTERN = re.compile(r"\b[A-Za-z0-9_\-]{32,}\b")

# ── 个人信息与业务号（COV / 证据 / 日志一律适用）────────────────────────────────
# 手机号：保留前 3 位与后 4 位。全掩码会让"这个用例到底用哪个号"无法排查，
# 而保留首尾是业界通行的部分掩码，既不可逆推也不是原始值。
_PHONE_PATTERN = re.compile(r"(?<!\d)(1[3-9]\d)(\d{4})(\d{4})(?!\d)")
# 15 位以上纯数字：订单号/卡号/流水号。阈值取 15 是为了避开 14 位时间戳与 13 位毫秒。
_LONG_DIGITS_PATTERN = re.compile(r"(?<!\d)(\d{6,})(\d{4})(?!\d)")
# URL query 值：保留键名（`?token=` 本身是排查线索），只掩值
_URL_QUERY_PATTERN = re.compile(r"([?&])([^=&\s#]+)=([^&\s#]*)")
_URL_FRAGMENT_PATTERN = re.compile(r"#\S+")
# cookie 整行掩掉：cookie 里的会话值不属于任何单一键名模式
_COOKIE_PATTERN = re.compile(r"(?i)\b(cookie|set-cookie)\b(\s*[:=]\s*)([^\r\n]+)")

# 敏感**键名**：命中即整值掩码（值可能很短，靠形态识别不出来，只能靠键名）
PII_KEY_PATTERN = re.compile(
    r"(phone|mobile|tel|id[-_]?card|bank[-_]?card|order[-_]?(no|id|number|code)|customer[-_]?id)",
    re.IGNORECASE,
)
# 追踪标识**不能掩**：它们是"这份结果对应哪次运行"的唯一线索。
# `flowRunId` 是 UUID 形式（41 字符），会被长串规则（32+）当成令牌掩成 `***`，
# 于是 COV 再也指不回 Harness 归档——追踪链直接断掉。实测踩到过。
SAFE_KEY_PATTERN = re.compile(
    r"^(run[-_]?id|flow[-_]?run[-_]?id|request[-_]?run[-_]?id|case[-_]?name|testcase[-_]?id|id|kind|type|platform)$",
    re.IGNORECASE,
)
UNSAFE_KEY_PATTERN = re.compile(
    rf"{SECRET_KEY_PATTERN.pattern}|{PII_KEY_PATTERN.pattern}",
    re.IGNORECASE,
)

MASK = "***"


def _mask_phone(match: re.Match[str]) -> str:
    return f"{match.group(1)}****{match.group(3)}"


def _mask_digits(match: re.Match[str]) -> str:
    return "*" * len(match.group(1)) + match.group(2)


# ── 基础 hash ─────────────────────────────────────────────────────────────────


def sha256_bytes(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def sha256_text(text: str) -> str:
    return sha256_bytes(text.encode("utf-8"))


def file_sha256(path: Path | str) -> str | None:
    """文件内容指纹；文件不存在返回 None（而不是抛异常——"缺失"本身是需要表达的状态）。"""
    try:
        return sha256_bytes(Path(path).read_bytes())
    except (OSError, ValueError):
        return None


def freeze(value: Any) -> str:
    """把任意可序列化值变成稳定的规范字符串，用于参与 hash。"""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def combine(*parts: str) -> str:
    """按固定顺序组合多个指纹。用长度前缀避免 ``"ab"+"c"`` 与 ``"a"+"bc"`` 撞车。"""
    joined = "".join(f"{len(part)}:{part}" for part in parts)
    return sha256_text(joined)


# ── 安全子集 / 脱敏 ───────────────────────────────────────────────────────────


def safe_subset(value: Any) -> Any:
    """递归剔除敏感键，得到可安全参与 hash 的配置子集。

    剔除而不是掩码：掩码会保留密钥长度，长度本身也是信息。
    """
    if isinstance(value, dict):
        return {
            key: safe_subset(item)
            for key, item in value.items()
            if isinstance(key, str) and not SECRET_KEY_PATTERN.search(key)
        }
    if isinstance(value, list):
        return [safe_subset(item) for item in value]
    return value


def redact(text: str) -> str:
    """文本脱敏：密钥/令牌/手机号/订单号/URL query/cookie 一律替换。

    **这是全仓库唯一的文本脱敏入口**——COV、证据索引、日志都走它。
    另起一个脱敏器会让两条路径的口径分叉（一处掩、一处不掩），
    而"漏一处"就等于敏感内容进了产物。
    """
    if not text:
        return text
    text = _ASSIGNMENT_PATTERN.sub(lambda m: f"{m.group(1)}{m.group(2)}{MASK}", text)
    text = _COOKIE_PATTERN.sub(lambda m: f"{m.group(1)}{m.group(2)}{MASK}", text)
    text = _BEARER_PATTERN.sub(lambda m: f"{m.group(1)}{m.group(2)}{MASK}", text)
    text = _JWT_PATTERN.sub(MASK, text)
    text = _TOKEN_PATTERN.sub(MASK, text)
    text = _PHONE_PATTERN.sub(_mask_phone, text)
    text = _LONG_DIGITS_PATTERN.sub(_mask_digits, text)
    text = _URL_QUERY_PATTERN.sub(lambda m: f"{m.group(1)}{m.group(2)}={MASK}", text)
    text = _URL_FRAGMENT_PATTERN.sub(f"#{MASK}", text)
    text = _LONG_OPAQUE_PATTERN.sub(MASK, text)
    return text


def redact_payload(value: Any) -> Any:
    """递归脱敏一个结构：敏感**键**整值掩掉，其余字符串走 :func:`redact`。

    键名命中即整值掩码，因为短值（`phone: 13535333555` 之外还有 `pin: 1234`）
    靠形态识别不出来，只能靠键名兜住。
    另外**保留键名本身**：`phone` 被掩掉后，"这里有个人信息"仍应可见。
    """
    if isinstance(value, dict):
        result: dict[Any, Any] = {}
        for key, item in value.items():
            if isinstance(key, str) and UNSAFE_KEY_PATTERN.search(key):
                result[key] = MASK
            elif isinstance(key, str) and SAFE_KEY_PATTERN.match(key) and isinstance(item, str):
                # 追踪标识原样保留：掩掉它等于抹掉"这次结果对应哪次运行"
                result[key] = item
            else:
                result[key] = redact_payload(item)
        return result
    if isinstance(value, list):
        return [redact_payload(item) for item in value]
    if isinstance(value, str):
        return redact(value)
    return value


# ── 目录指纹 ──────────────────────────────────────────────────────────────────


def _relative_posix(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


def tree_sha256(
    root: Path | str,
    *,
    includes: Iterable[str] = ("*",),
    excludes: Iterable[str] = (),
) -> str:
    """对目录下匹配的文件集合求稳定指纹（路径排序固定，内容+路径一起参与）。"""
    root = Path(root)
    if not root.is_dir():
        return combine("missing-tree", str(root).replace("\\", "/"))

    patterns = list(includes)
    excluded = list(excludes)
    collected: dict[str, str] = {}

    for pattern in patterns:
        for path in root.rglob(pattern):
            if not path.is_file():
                continue
            relative = _relative_posix(path, root)
            if any(path.match(rule) or relative == rule for rule in excluded):
                continue
            digest = file_sha256(path)
            if digest is not None:
                collected[relative] = digest

    lines = [f"{name}\0{digest}" for name, digest in sorted(collected.items())]
    return sha256_text("\n".join(lines))


def text_set_sha256(items: Iterable[str]) -> str:
    """对一组字符串（如 Prompt/Skill 版本标记）求稳定指纹。"""
    return sha256_text("\n".join(sorted(str(item) for item in items)))


# ── 组合指纹 ──────────────────────────────────────────────────────────────────


def config_fingerprint(config: dict[str, Any] | None) -> str:
    """配置指纹：只取非敏感子集。"""
    return sha256_text(freeze(safe_subset(config or {})))


def input_fingerprint(parts: dict[str, str | None]) -> dict[str, Any]:
    """把多个来源指纹组合成阶段输入指纹。

    返回 ``{"hash": ..., "parts": {...}}``：``hash`` 用于比较，``parts`` 用于解释
    "为什么变了"——只给一个 hash，用户没法定位到底是哪一项改了。
    """
    ordered = {key: (value or "absent") for key, value in sorted(parts.items())}
    combined = combine(*[f"{key}={value}" for key, value in ordered.items()])
    return {"hash": combined, "parts": ordered}


def output_fingerprint(paths: Iterable[Path | str]) -> str:
    """阶段产物的指纹：以路径 + 内容共同计算。"""
    entries: list[str] = []
    for raw in paths:
        path = Path(raw)
        digest = file_sha256(path)
        entries.append(f"{path.as_posix()}\0{digest or 'missing'}")
    return sha256_text("\n".join(sorted(entries)))


__all__ = [
    "MASK",
    "PII_KEY_PATTERN",
    "SECRET_KEY_PATTERN",
    "UNSAFE_KEY_PATTERN",
    "combine",
    "config_fingerprint",
    "file_sha256",
    "freeze",
    "input_fingerprint",
    "output_fingerprint",
    "redact",
    "redact_payload",
    "safe_subset",
    "sha256_bytes",
    "sha256_text",
    "text_set_sha256",
    "tree_sha256",
]
