"""视觉请求必须按真实图片格式声明 MIME，而不是信扩展名。

Axure 镜像常见「JPEG/WebP 存成 .png」，按扩展名拼出的 data URL 会声明成
image/png，模型侧解码失败或误判。这里同时锁住嗅探函数与请求体。
"""
import io
import json
import struct
from pathlib import Path

from app.prd_analysis import vision_extract as ve

JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00\x10JFIF\x00\x01" + b"\x00" * 8
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
WEBP_BYTES = b"RIFF" + struct.pack("<I", 20) + b"WEBP" + b"VP8 " + b"\x00" * 8
GIF_BYTES = b"GIF89a" + b"\x00" * 8


def _write(directory: Path, payload: bytes, name: str) -> Path:
    path = directory / name
    path.write_bytes(payload)
    return path


def test_image_mime_ignores_misleading_png_extension(tmp_path: Path) -> None:
    assert ve.image_mime(_write(tmp_path, JPEG_BYTES, "u189.png")) == "jpeg"


def test_image_mime_detects_png_webp_gif(tmp_path: Path) -> None:
    assert ve.image_mime(_write(tmp_path, PNG_BYTES, "a.png")) == "png"
    assert ve.image_mime(_write(tmp_path, WEBP_BYTES, "b.png")) == "webp"
    assert ve.image_mime(_write(tmp_path, GIF_BYTES, "c.gif")) == "gif"


def test_image_mime_falls_back_to_extension_without_magic(tmp_path: Path) -> None:
    assert ve.image_mime(_write(tmp_path, b"\x00" * 16, "d.webp")) == "webp"
    assert ve.image_mime(tmp_path / "missing.png") == "png"


def test_request_declares_detected_mime_for_mislabelled_file(
    tmp_path: Path, monkeypatch
) -> None:
    image = _write(tmp_path, JPEG_BYTES, "u189.png")
    captured: dict[str, str] = {}

    class _Response(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

    def fake_urlopen(request, timeout=0):  # noqa: ANN001 - 测试替身
        captured["body"] = request.data.decode("utf-8")
        payload = {"choices": [{"message": {"content": json.dumps({"status": "ok"})}}]}
        return _Response(json.dumps(payload).encode("utf-8"))

    monkeypatch.setattr(ve, "urlopen", fake_urlopen)
    text = ve._request_openai_compatible(
        endpoint="https://example.invalid/v1",
        model="vision-model",
        api_key="k",
        image_path=str(image),
        prompt="p",
        timeout=1,
    )

    assert json.loads(text) == {"status": "ok"}
    body = json.loads(captured["body"])
    data_url = body["messages"][0]["content"][1]["image_url"]["url"]
    assert data_url.startswith("data:image/jpeg;base64,"), data_url[:40]
