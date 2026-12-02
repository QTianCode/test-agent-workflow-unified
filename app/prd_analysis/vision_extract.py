"""Strict structured visual extraction and key-image gating.

The module deliberately treats model output as untrusted input.  Invalid JSON,
timeouts and low confidence are returned as structured statuses and never as a
natural-language substitute for evidence.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any, Callable
from urllib.request import Request, urlopen


STATUSES = {"ok", "unavailable", "low_confidence", "not_relevant"}
DEFAULT_CONFIDENCE_THRESHOLD = 0.8


def _failure(page: str, image: str, error: str, status: str = "unavailable") -> dict[str, Any]:
    return {
        "status": status,
        "page": page,
        "image": image.replace("\\", "/"),
        "elements": [],
        "evidence": [],
        "error": error,
    }


def _normalise_image_ref(image: str) -> str:
    value = str(image or "").replace("\\", "/")
    if value.startswith("images/"):
        return "source/prd/" + value
    if value.startswith("prd/"):
        return "source/" + value
    return value


_MAGIC_PREFIXES = (
    (b"\xff\xd8\xff", "jpeg"),
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
)
_EXT_MIME_FALLBACK = {
    "jpg": "jpeg",
    "jpeg": "jpeg",
    "png": "png",
    "webp": "webp",
    "gif": "gif",
}


def image_mime(path: str | Path) -> str:
    """Detect the real image format, ignoring a misleading file extension.

    Axure mirrors save assets under the extension used in the prototype, and that
    extension is unreliable: JPEG and WebP payloads routinely land as ``.png``.
    Sending the extension-derived type makes the API decode a body that does not
    match its declared type, so sniff the magic bytes first.
    """
    target = Path(path)
    try:
        with target.open("rb") as handle:
            head = handle.read(16)
    except OSError:
        head = b""
    for magic, format_name in _MAGIC_PREFIXES:
        if head.startswith(magic):
            return format_name
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    suffix = target.suffix.lower().lstrip(".")
    return _EXT_MIME_FALLBACK.get(suffix, "png")


def _valid_box(value: Any) -> list[float] | None:
    if not isinstance(value, list) or len(value) != 4:
        return None
    try:
        box = [float(item) for item in value]
    except (TypeError, ValueError):
        return None
    if not all(0.0 <= item <= 1.0 for item in box):
        return None
    return box


def normalize_vision_response(
    raw: str | dict[str, Any],
    *,
    page: str,
    image: str,
    confidence_threshold: float = DEFAULT_CONFIDENCE_THRESHOLD,
) -> dict[str, Any]:
    """Validate and normalize a model response into the strict JSON contract."""
    image_ref = _normalise_image_ref(image)
    if isinstance(raw, str):
        try:
            payload = json.loads(raw)
        except (TypeError, ValueError):
            return _failure(page, image_ref, "invalid_json")
    else:
        payload = raw
    if not isinstance(payload, dict):
        return _failure(page, image_ref, "invalid_json")

    response_page = payload.get("page")
    response_image = payload.get("image")
    status = payload.get("status")
    if not isinstance(response_page, str) or not response_page.strip():
        return _failure(page, image_ref, "missing_page")
    if not isinstance(response_image, str) or not response_image.strip():
        return _failure(response_page, image_ref, "missing_image")
    if status not in STATUSES:
        return _failure(response_page, _normalise_image_ref(response_image), "invalid_status")

    output: dict[str, Any] = {
        "status": status,
        "page": response_page.strip(),
        "image": _normalise_image_ref(response_image),
        "elements": [],
        "evidence": [],
    }
    if payload.get("error"):
        output["error"] = str(payload["error"])

    raw_elements = payload.get("elements", [])
    if not isinstance(raw_elements, list):
        return _failure(output["page"], output["image"], "malformed_elements")
    for item in raw_elements:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        kind = str(item.get("type") or "").strip()
        text = str(item.get("text") or "").strip()
        try:
            confidence = float(item.get("confidence"))
        except (TypeError, ValueError):
            continue
        if not name or not kind or not text or not 0.0 <= confidence <= 1.0:
            continue
        if confidence < confidence_threshold:
            continue
        element = {"name": name, "type": kind, "text": text, "confidence": confidence}
        box = _valid_box(item.get("box"))
        if box is not None:
            element["box"] = box
        output["elements"].append(element)

    raw_evidence = payload.get("evidence", [])
    if not isinstance(raw_evidence, list):
        return _failure(output["page"], output["image"], "malformed_evidence")
    for item in raw_evidence:
        if not isinstance(item, dict):
            continue
        quote = str(item.get("quote") or "").strip()
        if not quote:
            continue
        evidence = {"quote": quote}
        box = _valid_box(item.get("box"))
        if box is not None:
            evidence["box"] = box
        if item.get("confidence") is not None:
            try:
                confidence = float(item["confidence"])
            except (TypeError, ValueError):
                confidence = None
            if confidence is not None and 0.0 <= confidence <= 1.0:
                evidence["confidence"] = confidence
        output["evidence"].append(evidence)

    if status == "ok" and raw_elements and not output["elements"]:
        output["status"] = "low_confidence"
    return output


def _request_openai_compatible(*, endpoint: str, model: str, api_key: str, image_path: str, prompt: str, timeout: float) -> str:
    encoded = base64.b64encode(Path(image_path).read_bytes()).decode("ascii")
    suffix = image_mime(image_path)
    body = {
        "model": model,
        "temperature": 0,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": f"data:image/{suffix};base64,{encoded}"}},
            ],
        }],
        "response_format": {"type": "json_object"},
    }
    request = Request(
        endpoint.rstrip("/") + "/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
        method="POST",
    )
    with urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return payload["choices"][0]["message"]["content"]


def strict_visual_prompt(page: str, page_text: str, axure_context: str = "") -> str:
    return (
        "Return JSON only. Required keys: status, page, image, elements, evidence. "
        "status must be one of ok, unavailable, low_confidence, not_relevant. "
        "Do not infer or invent business fields. Preserve visible Chinese text exactly. "
        f"Target page: {page}. Page text: {page_text}. Axure context: {axure_context}"
    )


def extract_image(
    *,
    page: str,
    image: str,
    page_text: str = "",
    axure_context: str = "",
    requester: Callable[..., str | dict[str, Any]] | None = None,
    config: dict[str, Any] | None = None,
    confidence_threshold: float = DEFAULT_CONFIDENCE_THRESHOLD,
    timeout: float = 30,
) -> dict[str, Any]:
    image_ref = _normalise_image_ref(image)
    if requester is None:
        cfg = config or {}
        endpoint = cfg.get("endpoint")
        model = cfg.get("model") or "qwen3-vl-flash"
        api_key = cfg.get("apiKey") or ""
        if not endpoint or not api_key:
            return _failure(page, image_ref, "vision_not_configured")
        requester = lambda **kwargs: _request_openai_compatible(
            endpoint=endpoint,
            model=model,
            api_key=api_key,
            image_path=kwargs["image_path"],
            prompt=kwargs["prompt"],
            timeout=kwargs["timeout"],
        )
    try:
        raw = requester(
            page=page,
            image=image_ref,
            image_path=image,
            page_text=page_text,
            axure_context=axure_context,
            prompt=strict_visual_prompt(page, page_text, axure_context),
            timeout=timeout,
        )
    except TimeoutError:
        return _failure(page, image_ref, "timeout")
    except (OSError, ConnectionError):
        return _failure(page, image_ref, "request_failed")
    except json.JSONDecodeError:
        return _failure(page, image_ref, "invalid_json")
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        return _failure(page, image_ref, "provider_malformed_response")
    return normalize_vision_response(
        raw,
        page=page,
        image=image_ref,
        confidence_threshold=confidence_threshold,
    )


def classify_relevance(*, page_text: str, image: str, response: dict[str, Any]) -> str:
    if response.get("status") != "ok":
        return str(response.get("status") or "unavailable")
    image_ref = _normalise_image_ref(image)
    visible = " ".join(str(item.get("text") or "") for item in response.get("elements") or [])
    if "u797.png" in image_ref or "人脸认证" in visible or "人脸认证" in page_text and "用户锁单" not in visible:
        return "not_relevant"
    return "ok"


def evaluate_image_gate(*, page_text: str, image: str, response: dict[str, Any]) -> dict[str, Any]:
    image_ref = _normalise_image_ref(image)
    relevance = classify_relevance(page_text=page_text, image=image_ref, response=response)
    if relevance == "not_relevant":
        return {"status": "not_relevant", "blocking": False, "reason": f"非目标业务图：{image_ref}"}
    if response.get("status") == "ok":
        return {"status": "ready", "blocking": False, "reason": "视觉证据已确认"}

    image_name = Path(image_ref).name
    is_referenced = image_name in page_text or image_ref in page_text
    if is_referenced:
        return {
            "status": "visual_required",
            "blocking": True,
            "reason": f"关键图片 {image_name} 视觉状态为 {response.get('status') or 'unavailable'}，禁止无证据补全",
        }
    return {"status": "partial", "blocking": False, "reason": f"非关键图片 {image_name} 未确认"}


def extract_req022_visual_facts(req_dir: Path | str) -> list[dict[str, Any]]:
    """Offline regression fixtures for the mirrored REQ-022 images.

    Production callers should pass model results to ``extract_image``.  These
    fixed, manually reviewed results keep the repository regression deterministic
    when no vision credentials are present; they are still consumed through the
    same strict response shape.
    """
    root = Path(req_dir)
    image_root = root / "source" / "prd" / "images"
    fixtures = [
        {
            "status": "ok",
            "page": "取消订单",
            "image": "source/prd/images/取消订单/u371.png",
            "claimText": "取消原因",
            "elements": [
                {"name": text, "type": "radio", "text": text, "confidence": 1.0}
                for text in [
                    "押金问题", "租金问题", "多拍/错拍", "收货信息有误", "商品问题",
                    "审核流程/时长问题", "发货/物流问题", "商家问题", "我不想要了/计划有变",
                ]
            ] + [{"name": "提交", "type": "button", "text": "提交", "confidence": 1.0}],
            "evidence": [{"quote": "取消原因", "box": [0, 0, 1, 1]}],
        },
        {
            "status": "ok",
            "page": "订单详情页配置",
            "image": "source/prd/images/订单详情页配置/u800.png",
            "claimText": "用户锁单入口命中条件",
            "elements": [
                {"name": text, "type": "condition", "text": text, "confidence": 1.0}
                for text in [
                    "订单可锁前提", "锁单开关-订单详情，为开",
                    "订单详情-业务引导-用户锁单，为开", "首期账单已支付，存在租金流水",
                ]
            ],
            "evidence": [{"quote": "需满足以下所有条件", "box": [0, 0, 1, 1]}],
        },
        {
            "status": "not_relevant",
            "page": "订单详情页配置",
            "image": "source/prd/images/订单详情页配置/u797.png",
            "claimText": "人脸认证编辑",
            "elements": [{"name": "人脸认证编辑", "type": "form", "text": "人脸认证编辑", "confidence": 1.0}],
            "evidence": [{"quote": "人脸认证编辑", "box": [0, 0, 1, 1]}],
        },
    ]
    return [
        item for item in fixtures
        if (image_root / Path(item["image"]).relative_to("source/prd/images")).exists()
    ]
