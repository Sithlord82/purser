"""The saved icon uses a fixed upstream endpoint and safe SVG geometry."""

import httpx
import pytest
from fastapi.testclient import TestClient

from purser import inert
from purser.agent_ui import settings

SVG = b"""
<svg xmlns="http://www.w3.org/2000/svg" onload="discard()" viewBox="0 0 24 24">
  <g style="fill:url(https://example.com/x)">
    <path d="M0 0L4 4" onclick="discard()"/>
    <image href="https://example.com/x"/><script>discard()</script>
  </g>
</svg>
"""


def test_download_and_serve_sanitized_icon(
    admin_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    called = []

    def respond(request: httpx.Request) -> httpx.Response:
        called.append(str(request.url))
        match request.url.path.split("/")[-3]:
            case "smart_toy":
                return httpx.Response(200, content=SVG)
            case "too_big":
                return httpx.Response(200, content=b"x" * (65 * 1024))
            case _:
                return httpx.Response(404)

    real = httpx.AsyncClient

    def mocked(**kwargs):
        return real(transport=httpx.MockTransport(respond), **kwargs)

    monkeypatch.setattr(settings.httpx, "AsyncClient", mocked)
    saved = admin_client.put("/config", json={"agent_ui_icon": "smart_toy"})
    assert saved.status_code == 200, saved.text
    assert called == [
        "https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/"
        "smart_toy/default/24px.svg"
    ]
    assert admin_client.get("/config/agent-ui").json()["agent_ui_icon"] == "smart_toy"
    icon = admin_client.get("/agent-ui/icon.svg")
    assert icon.status_code == 200, icon.text
    assert icon.headers["Content-Type"] == "image/svg+xml"
    assert icon.headers["X-Content-Type-Options"] == "nosniff"
    assert (
        icon.headers["Content-Security-Policy"] == "default-src 'none'; style-src 'unsafe-inline'"
    )
    assert '<path d="M0 0L4 4"' in icon.text
    for removed in ("onload", "onclick", "<image", "<script", "style=", "example.com"):
        assert removed not in icon.text

    for name, reason in (("no_such_icon", "No Material icon"), ("too_big", "exceeds 64 KiB")):
        result = admin_client.put("/config", json={"agent_ui_icon": name})
        assert result.status_code == 422 and reason in result.text
        assert admin_client.get("/agent-ui/icon.svg").text == icon.text
    for setting in (settings.ICON_SVG, settings.LAST_HEARD):
        assert admin_client.delete(f"/config/{setting}").status_code == 404

    with monkeypatch.context() as copy:
        copy.setattr(inert, "active", lambda: True)
        before = len(called)
        result = admin_client.put("/config", json={"agent_ui_icon": "terminal"})
        assert result.status_code == 409 and "This copy makes no outbound requests" in result.text
        assert len(called) == before
        assert admin_client.get("/config/agent-ui").json()["agent_ui_icon"] is None
        assert admin_client.get("/agent-requests/summary").json()["agent"]["icon_url"] is None
        assert admin_client.get("/agent-ui/icon.svg").status_code == 404

    assert admin_client.get("/agent-ui/icon.svg").text == icon.text
    assert admin_client.delete("/config/agent_ui_icon").status_code == 200
    assert admin_client.get("/agent-ui/icon.svg").status_code == 404
