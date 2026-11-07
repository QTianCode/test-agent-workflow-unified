"""需求目录 ``manifest.yaml`` 的状态化读写。

manifest 的定位不变——它仍然是**需求资产索引**。本模块只是在其上**追加可选状态字段**
（``run`` / ``stages`` / ``approvals`` / ``failures`` / ``history``），并保证三件事：

1. **旧 manifest 照常可读**：缺字段就是缺字段，不迁移、不重写、不报错；
2. **写新不丢旧**：``reqId`` / ``title`` / ``assets`` / ``modules`` / ``fidelity`` 以及
   任何我们不认识的字段，全部原样保留——编排器没有资格删掉它不理解的东西；
3. **原子写入**：先写同目录临时文件再 ``os.replace``。进程被杀时要么是旧文件，
   要么是新文件，不会留下半份 YAML 把需求目录变成"打不开"。
"""

from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

import yaml

from .errors import WorkflowError

MANIFEST_FILENAME = "manifest.yaml"

# ── 阶段状态（计划的目标状态模型）──────────────────────────────────────────────
STAGE_NOT_STARTED = "not_started"
STAGE_RUNNING = "running"
STAGE_PASSED = "passed"
STAGE_PARTIAL = "partial"
STAGE_AWAITING_REVIEW = "awaiting_review"
STAGE_BLOCKED = "blocked"
STAGE_FAILED = "failed"
STAGE_CANCELLED = "cancelled"
STAGE_SKIPPED = "skipped"

STAGE_STATUSES: tuple[str, ...] = (
    STAGE_NOT_STARTED,
    STAGE_RUNNING,
    STAGE_PASSED,
    STAGE_PARTIAL,
    STAGE_AWAITING_REVIEW,
    STAGE_BLOCKED,
    STAGE_FAILED,
    STAGE_CANCELLED,
    STAGE_SKIPPED,
)

# 写入时必须保留的既有字段（回归测试逐项断言，防止"加状态时删了资产索引"）
PRESERVED_KEYS: tuple[str, ...] = ("reqId", "title", "createdAt", "tools", "modules", "assets", "fidelity")

# ── 阶段复用判定 ──────────────────────────────────────────────────────────────
REUSABLE = "reusable"  # 输入/输出/版本都没变，可直接跳过
STALE = "stale"  # 上游输入变了，需要重跑
RERUN = "rerun"  # 未成功过，或产物已不在，必须重跑

# ── 计数策略（集中在这里，避免散落到调用点各加各的）────────────────────────────
# 曾经的缺陷：`set_stage` 内部按状态自动 +1，于是
#   真实执行被算成 2 次（RUNNING 一次 + PASSED 一次），
#   复用被算成 1 次执行（复用也走 PASSED），
#   跳过也被算成 1 次（跳过前的 RUNNING 标记）。
# 结果是 attempts 同时污染了成本基线、执行次数统计与审计记录。
OUTCOME_NONE = "none"  # 只更新状态/字段，不计数
OUTCOME_WORKED = "worked"  # 编排器真正推进过该阶段：执行它，或观测它
OUTCOME_REUSED = "reused"  # 直接复用，未做任何实际工作
OUTCOMES: tuple[str, ...] = (OUTCOME_NONE, OUTCOME_WORKED, OUTCOME_REUSED)


def now_iso() -> str:
    """统一用 +08:00 且秒级精度——时间戳进 YAML 必须带引号，否则会被解析成 datetime。"""
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")


def atomic_write_text(path: Path | str, text: str) -> Path:
    """原子写文本：同目录临时文件 + ``os.replace``。"""
    path = Path(path)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise WorkflowError(
            "OUTPUT_NOT_WRITABLE",
            f"无法创建目录：{path.parent}",
            details={"path": str(path.parent), "error": str(exc)},
        ) from exc

    tmp = path.with_name(f".{path.name}.tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
    except OSError as exc:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise WorkflowError(
            "OUTPUT_NOT_WRITABLE",
            f"无法写入 {path}",
            suggested_actions=["检查目录权限", "确认文件未被其他进程占用"],
            details={"path": str(path), "error": str(exc)},
        ) from exc
    return path


class ManifestStore:
    """需求目录 manifest 的读写门面。

    刻意做成"读到的就是 dict"：manifest 是用户与其它工具都会手改的文件，
    引入强类型模型只会让"用户多写了一个字段"变成报错。
    """

    def __init__(self, req_dir: Path | str) -> None:
        self.req_dir = Path(req_dir)
        self.path = self.req_dir / MANIFEST_FILENAME
        self._data: dict[str, Any] | None = None
        self._dirty = False

    # ── 读 ────────────────────────────────────────────────────────────────────
    def exists(self) -> bool:
        return self.path.is_file()

    def reload(self) -> dict[str, Any]:
        self._data = None
        return self.load()

    def load(self) -> dict[str, Any]:
        if self._data is not None:
            return self._data

        if not self.exists():
            # 没有 manifest 不是错误：编排器会在第一次写入时创建它。
            self._data = {}
            return self._data

        try:
            raw = yaml.safe_load(self.path.read_text(encoding="utf-8"))
        except yaml.YAMLError as exc:
            raise WorkflowError(
                "MANIFEST_INVALID",
                f"manifest.yaml 解析失败：{exc}",
                suggested_actions=["workflow status <REQ_DIR>", "从产物重建 manifest.yaml"],
                details={"path": str(self.path), "error": str(exc)},
            ) from exc
        except OSError as exc:
            raise WorkflowError(
                "MANIFEST_INVALID",
                f"manifest.yaml 读取失败：{exc}",
                details={"path": str(self.path), "error": str(exc)},
            ) from exc

        if raw is None:
            self._data = {}
        elif not isinstance(raw, dict):
            raise WorkflowError(
                "MANIFEST_INVALID",
                "manifest.yaml 根节点不是对象",
                details={"path": str(self.path), "type": type(raw).__name__},
            )
        else:
            self._data = raw
        return self._data

    # ── 写 ────────────────────────────────────────────────────────────────────
    def save(self) -> Path:
        data = self.load()
        try:
            text = yaml.safe_dump(data, allow_unicode=True, sort_keys=False, default_flow_style=False)
        except (yaml.YAMLError, TypeError, ValueError) as exc:
            # 先序列化再落盘：不可序列化的结构绝不能写出去，否则下次连读都读不回来。
            raise WorkflowError(
                "MANIFEST_INVALID",
                f"manifest 结构不可序列化，已放弃写入：{exc}",
                details={"path": str(self.path), "error": str(exc)},
            ) from exc

        atomic_write_text(self.path, text)
        self._dirty = False
        return self.path

    # ── 状态访问（缺字段一律当成"空"，不迁移旧文件）──────────────────────────
    def run(self) -> dict[str, Any]:
        value = self.load().get("run")
        return dict(value) if isinstance(value, dict) else {}

    def stages(self) -> dict[str, Any]:
        value = self.load().get("stages")
        return dict(value) if isinstance(value, dict) else {}

    def stage(self, name: str) -> dict[str, Any]:
        value = self.stages().get(name)
        return dict(value) if isinstance(value, dict) else {}

    def approvals(self) -> list[dict[str, Any]]:
        value = self.load().get("approvals")
        return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []

    def failures(self) -> list[dict[str, Any]]:
        value = self.load().get("failures")
        return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []

    def history(self) -> list[dict[str, Any]]:
        value = self.load().get("history")
        return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []

    # ── 状态更新 ──────────────────────────────────────────────────────────────
    def mark_run(self, **fields: Any) -> dict[str, Any]:
        data = self.load()
        run = dict(data.get("run") or {}) if isinstance(data.get("run"), dict) else {}
        run.update(fields)
        run.setdefault("startedAt", now_iso())
        run["updatedAt"] = now_iso()
        data["run"] = run
        self._dirty = True
        return run

    def set_stage(self, name: str, *, outcome: str = OUTCOME_NONE, **fields: Any) -> dict[str, Any]:
        """更新阶段状态。

        ``outcome`` 是**唯一**的计数入口：

        - ``worked``：编排器真正推进过该阶段（执行它，或观测它）→ ``attempts + 1``；
        - ``reused``：直接复用 → ``reuseCount + 1``，``attempts`` 不变；
        - ``none``：只改状态（running 标记、跳过、阻断）→ 两者都不变。
        """
        status = fields.get("status")
        if status is not None and status not in STAGE_STATUSES:
            raise WorkflowError(
                "MANIFEST_INVALID",
                f"非法阶段状态：{status!r}",
                details={"stage": name, "allowed": list(STAGE_STATUSES)},
            )
        if outcome not in OUTCOMES:
            raise WorkflowError(
                "MANIFEST_INVALID",
                f"非法计数策略：{outcome!r}",
                details={"stage": name, "allowed": list(OUTCOMES)},
            )

        data = self.load()
        stages = dict(data.get("stages") or {}) if isinstance(data.get("stages"), dict) else {}
        state = dict(stages.get(name) or {}) if isinstance(stages.get(name), dict) else {}
        stamp = now_iso()

        if outcome == OUTCOME_WORKED:
            state["attempts"] = int(state.get("attempts") or 0) + 1
            state["lastAttemptAt"] = stamp
        elif outcome == OUTCOME_REUSED:
            state["reuseCount"] = int(state.get("reuseCount") or 0) + 1
            state["lastReusedAt"] = stamp

        state.update(fields)
        state["updatedAt"] = stamp
        if status == STAGE_RUNNING:
            state.setdefault("startedAt", stamp)
        if status in (STAGE_PASSED, STAGE_FAILED, STAGE_BLOCKED, STAGE_PARTIAL):
            state["finishedAt"] = stamp

        stages[name] = state
        data["stages"] = stages
        self._dirty = True
        return state

    def record_failure(self, *, stage: str, code: str, message: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
        data = self.load()
        failures = [item for item in (data.get("failures") or []) if isinstance(item, dict)]
        entry = {
            "stage": stage,
            "code": code,
            "message": message,
            "at": now_iso(),
            "details": details or {},
        }
        failures.append(entry)
        data["failures"] = failures
        self._dirty = True
        return entry

    def append_history(self, event: dict[str, Any]) -> dict[str, Any]:
        data = self.load()
        history = [item for item in (data.get("history") or []) if isinstance(item, dict)]
        entry = {"at": now_iso(), **event}
        history.append(entry)
        data["history"] = history
        self._dirty = True
        return entry


# ── 阶段复用判定（纯函数，便于测试与解释）──────────────────────────────────────


def evaluate_reuse(
    state: dict[str, Any],
    *,
    current_input_hash: str | None,
    current_output_hash: str | None = None,
    outputs_present: bool = True,
) -> str:
    """判断一个已记录状态的阶段能否跳过。

    只有"上次成功 + 输入没变 + 产物还在且没被改过"三者同时成立才算 ``reusable``。
    任何一条不成立都宁可重跑——缓存判错会让人拿到过期结论，比多跑一次贵得多。
    """
    if state.get("status") != STAGE_PASSED:
        return RERUN
    if not outputs_present:
        return RERUN

    recorded_input = state.get("inputHash")
    if current_input_hash is not None and recorded_input != current_input_hash:
        return STALE

    recorded_output = state.get("outputHash")
    if current_output_hash is not None:
        if not recorded_output or recorded_output != current_output_hash:
            return STALE

    return REUSABLE


def affected_stages(changed: str, dependencies: dict[str, Iterable[str]]) -> list[str]:
    """给定依赖图（阶段 → 其上游），返回 ``changed`` 自身及其**全部**下游。

    用于"改一个输入，只让真正受影响的阶段失效"，而不是把整条流水线一刀切成 stale。
    """
    result = {changed}
    grew = True
    while grew:
        grew = False
        for stage, upstream in dependencies.items():
            if stage in result:
                continue
            if set(upstream) & result:
                result.add(stage)
                grew = True
    return sorted(result)


def reusable_stages(
    stages: dict[str, Any],
    *,
    input_hashes: dict[str, str | None],
    output_hashes: dict[str, str | None] | None = None,
    outputs_present: dict[str, bool] | None = None,
) -> dict[str, str]:
    """批量评估：返回 ``{stage: reusable|stale|rerun}``。"""
    output_hashes = output_hashes or {}
    outputs_present = outputs_present or {}
    return {
        name: evaluate_reuse(
            state if isinstance(state, dict) else {},
            current_input_hash=input_hashes.get(name),
            current_output_hash=output_hashes.get(name),
            outputs_present=outputs_present.get(name, True),
        )
        for name, state in stages.items()
    }


__all__ = [
    "MANIFEST_FILENAME",
    "OUTCOMES",
    "OUTCOME_NONE",
    "OUTCOME_REUSED",
    "OUTCOME_WORKED",
    "PRESERVED_KEYS",
    "RERUN",
    "REUSABLE",
    "STAGE_AWAITING_REVIEW",
    "STAGE_BLOCKED",
    "STAGE_CANCELLED",
    "STAGE_FAILED",
    "STAGE_NOT_STARTED",
    "STAGE_PARTIAL",
    "STAGE_PASSED",
    "STAGE_RUNNING",
    "STAGE_SKIPPED",
    "STAGE_STATUSES",
    "STALE",
    "ManifestStore",
    "affected_stages",
    "atomic_write_text",
    "evaluate_reuse",
    "now_iso",
    "reusable_stages",
]
