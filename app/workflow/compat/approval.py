"""审核状态：把"人工批准"绑定到**具体那一版产物**上。

没有绑定版本的审核是最危险的一类状态：用户在 A 版本上点了批准，之后资产被改了，
系统却仍然认为"这一阶段已批准"——伪成功就是这么产生的。

因此每条审核记录都带 ``outputHash``：

- 批准时记录当时的产物指纹；
- 判断时把记录里的指纹与**当前**产物指纹比对，不一致即视为失效（``stale``）；
- 失效不是删记录，而是保留 + 标记，并提供 :func:`invalidate_stale` 批量标注与留痕。

``approve`` / ``reject`` 只改 manifest，不碰任何资产文件。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable

from .errors import WorkflowError
from .manifest_store import (
    STAGE_AWAITING_REVIEW,
    STAGE_FAILED,
    STAGE_PASSED,
    ManifestStore,
    now_iso,
)
from .stages import APPROVAL_GATES

APPROVED = "approved"
REJECTED = "rejected"

SOURCE_USER = "user"
SOURCE_AUTO = "auto"

# 审核判定结果。只有 STATUS_APPROVED 才算放行；其余都需要重新审核。
STATUS_APPROVED = "approved"
STATUS_REJECTED = "rejected"
STATUS_STALE = "stale"  # 产物已变，原批准对不上这一版
STATUS_UNBOUND = "unbound"  # 历史记录没带产物指纹（旧格式），不能自动放行新版本
STATUS_UNVERIFIED = "unverified"  # 记录有指纹，但调用方没给出当前指纹，无法证明仍然有效
STATUS_MISSING = "missing"  # 从未审核过


@dataclass
class ApprovalDecision:
    """一次审核判定的完整解释，便于 CLI 直接呈现。"""

    stage: str
    status: str
    reviewer: str | None = None
    reviewedAt: str | None = None
    reason: str | None = None
    recordedOutputHash: str | None = None
    currentOutputHash: str | None = None

    @property
    def ok(self) -> bool:
        return self.status == STATUS_APPROVED

    def to_dict(self) -> dict[str, Any]:
        return {
            "stage": self.stage,
            "status": self.status,
            "reviewer": self.reviewer,
            "reviewedAt": self.reviewedAt,
            "reason": self.reason,
            "recordedOutputHash": self.recordedOutputHash,
            "currentOutputHash": self.currentOutputHash,
        }


def _records(store: ManifestStore) -> list[dict[str, Any]]:
    return store.approvals()


def latest(store: ManifestStore, stage: str) -> dict[str, Any] | None:
    """该阶段最近一条审核记录。"""
    matched = [item for item in _records(store) if item.get("stage") == stage]
    return matched[-1] if matched else None


def approve(
    store: ManifestStore,
    stage: str,
    *,
    output_hash: str,
    reviewer: str = SOURCE_USER,
    comment: str | None = None,
    source: str = SOURCE_USER,
) -> dict[str, Any]:
    """批准一个阶段。**必须携带当前产物指纹**。

    早期版本允许 ``output_hash=None``，理由是"缺少指纹时不误判失效"。但那只保护了一半：
    一条没有指纹的批准根本**不是**"绑定版本的批准"，一旦被 run/resume 当成有效放行，
    旧批准就会被复用到新产物上——伪成功仍然会发生。

    因此这里改成硬约束：拿不到产物指纹就拒绝批准，并给出可执行的下一步。
    若该阶段正处于 ``awaiting_review``，批准同时把它推进为 ``passed``——
    批准就是门禁的放行动作，不该再要求用户手工补一次状态迁移。
    """
    if not isinstance(output_hash, str) or not output_hash.strip():
        raise WorkflowError(
            "INVALID_ARGUMENT",
            "批准必须绑定当前产物指纹（outputHash）；没有指纹的批准无法证明它对应哪一版产物",
            stage=stage,
            suggested_actions=[
                f"先运行该阶段使其产出产物（workflow run <REQ_DIR>）",
                f"再执行 workflow approve <REQ_DIR> --stage {stage}",
            ],
            details={"stage": stage},
        )

    data = store.load()
    records = [item for item in (data.get("approvals") or []) if isinstance(item, dict)]

    record = {
        "stage": stage,
        "status": APPROVED,
        "reviewer": reviewer,
        "reviewedAt": now_iso(),
        "comment": comment,
        "outputHash": output_hash,
        "source": source,
    }
    records.append(record)
    data["approvals"] = records

    state = store.stage(stage)
    if state.get("status") == STAGE_AWAITING_REVIEW:
        store.set_stage(stage, status=STAGE_PASSED, approvedBy=reviewer)

    store.append_history({"event": "approve", "stage": stage, "reviewer": reviewer, "source": source})
    store.save()
    return record


def reject(
    store: ManifestStore,
    stage: str,
    *,
    reason: str,
    reviewer: str = SOURCE_USER,
    output_hash: str | None = None,
) -> dict[str, Any]:
    """驳回一个阶段。**必须给原因**——没有原因的驳回等于让人重新猜一遍。"""
    if not isinstance(reason, str) or not reason.strip():
        raise WorkflowError(
            "INVALID_ARGUMENT",
            "驳回必须提供 --reason（说明哪里不对、要改什么）",
            stage=stage,
            suggested_actions=[f"workflow reject <REQ_DIR> --stage {stage} --reason '<原因>'"],
        )

    data = store.load()
    records = [item for item in (data.get("approvals") or []) if isinstance(item, dict)]
    record = {
        "stage": stage,
        "status": REJECTED,
        "reviewer": reviewer,
        "reviewedAt": now_iso(),
        "reason": reason,
        "outputHash": output_hash,
        "source": SOURCE_USER,
    }
    records.append(record)
    data["approvals"] = records

    # 驳回后该阶段必须重做，因此落成 failed；resume 会重新运行它。
    store.set_stage(
        stage,
        status=STAGE_FAILED,
        error={"code": "REVIEW_REJECTED", "message": reason, "reviewer": reviewer},
    )
    # run 级状态也要跟着走，否则 status 仍显示"等待审核"，下一步会错误地提示继续 approve。
    store.mark_run(status=STAGE_FAILED, currentStage=stage)
    store.record_failure(stage=stage, code="REVIEW_REJECTED", message=reason, details={"reviewer": reviewer})
    store.append_history({"event": "reject", "stage": stage, "reviewer": reviewer, "reason": reason})
    store.save()
    return record


def evaluate(store: ManifestStore, stage: str, *, current_output_hash: str | None = None) -> ApprovalDecision:
    """判定某阶段的审核是否**在当前这一版产物上**仍然有效。

    只有"记录带指纹 **且** 调用方给出当前指纹 **且** 两者一致"才算放行。
    任何不确定的情况都返回一个**非放行**的明确状态，而不是"默认通过"：

    - ``missing``：从未审核；
    - ``rejected``：被驳回；
    - ``unbound``：历史记录没带指纹（旧格式），需要重新确认；
    - ``stale``：记录指纹与当前产物不一致；
    - ``unverified``：记录有指纹，但调用方没给出当前指纹，无法证明仍然有效。
    """
    record = latest(store, stage)
    if record is None:
        return ApprovalDecision(stage=stage, status=STATUS_MISSING, currentOutputHash=current_output_hash)

    recorded_hash = record.get("outputHash")
    recorded = recorded_hash if isinstance(recorded_hash, str) and recorded_hash.strip() else None

    base = {
        "stage": stage,
        "reviewer": record.get("reviewer"),
        "reviewedAt": record.get("reviewedAt"),
        "reason": record.get("reason"),
        "recordedOutputHash": recorded,
        "currentOutputHash": current_output_hash,
    }

    if record.get("status") == REJECTED:
        return ApprovalDecision(status=STATUS_REJECTED, **base)

    if recorded is None:
        # 旧格式的"无版本批准"：保留记录用于审计，但不再具备放行效力。
        return ApprovalDecision(status=STATUS_UNBOUND, **base)

    if current_output_hash is None:
        return ApprovalDecision(status=STATUS_UNVERIFIED, **base)

    if recorded != current_output_hash:
        return ApprovalDecision(status=STATUS_STALE, **base)

    return ApprovalDecision(status=STATUS_APPROVED, **base)


def is_approved(store: ManifestStore, stage: str, *, current_output_hash: str | None = None) -> bool:
    return evaluate(store, stage, current_output_hash=current_output_hash).ok


def _candidate_stages(store: ManifestStore) -> list[str]:
    """需要关心审核有效性的阶段：有审核记录的 + 已通过但属于审核门禁的。"""
    seen: list[str] = []
    for record in _records(store):
        stage = record.get("stage")
        if isinstance(stage, str) and stage not in seen:
            seen.append(stage)
    for name, state in store.stages().items():
        if not isinstance(state, dict) or name in seen:
            continue
        if name in APPROVAL_GATES and state.get("status") == STAGE_PASSED:
            seen.append(name)
    return seen


def needs_reapproval(
    store: ManifestStore,
    stages: Iterable[str] | None = None,
    *,
    current_output_hashes: dict[str, str | None] | None = None,
) -> dict[str, str]:
    """列出所有**不具备放行效力**的审核状态，供 status/run 明确提示用户。

    ``current_output_hashes`` 必须由调用方提供当前产物指纹——**缺了它每条记录都会
    被判成 ``unverified``**，于是"已批准且产物未变"也会被报成待重新审核，
    让这个字段彻底失去意义（这正是它曾经的缺陷）。

    旧 manifest 里的无指纹批准会以 ``unbound`` 出现，提示"需重新确认"，
    而不是被静默当成通过。
    """
    hashes = current_output_hashes or {}
    candidates = list(stages) if stages is not None else _candidate_stages(store)

    result: dict[str, str] = {}
    for stage in candidates:
        decision = evaluate(store, stage, current_output_hash=hashes.get(stage))
        if decision.status != STATUS_APPROVED:
            result[stage] = decision.status
    return result


def invalidate_stale(store: ManifestStore, *, current_output_hashes: dict[str, str | None]) -> list[str]:
    """批量标注"产物已变、批准失效"的阶段，并写入历史。

    保留记录而不是删除：审核历史是审计材料，失效本身也是需要留痕的事件。
    """
    stale: list[str] = []
    for stage, current in current_output_hashes.items():
        decision = evaluate(store, stage, current_output_hash=current)
        if decision.status != STATUS_STALE:
            continue
        stale.append(stage)
        store.set_stage(stage, approvalStale=True)
        store.append_history(
            {
                "event": "approval-invalidated",
                "stage": stage,
                "recordedOutputHash": decision.recordedOutputHash,
                "currentOutputHash": decision.currentOutputHash,
            }
        )
    if stale:
        store.save()
    return stale


__all__ = [
    "APPROVED",
    "ApprovalDecision",
    "REJECTED",
    "SOURCE_AUTO",
    "SOURCE_USER",
    "STATUS_APPROVED",
    "STATUS_MISSING",
    "STATUS_REJECTED",
    "STATUS_STALE",
    "STATUS_UNBOUND",
    "STATUS_UNVERIFIED",
    "approve",
    "evaluate",
    "invalidate_stale",
    "is_approved",
    "latest",
    "needs_reapproval",
    "reject",
]
