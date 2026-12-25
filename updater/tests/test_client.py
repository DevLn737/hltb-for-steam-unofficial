import httpx
import pytest

from hltb_updater.client import USER_AGENT, HltbClient
from hltb_updater.scheduler import CircuitBreakerError, check_canaries


@pytest.fixture
def serve_page(monkeypatch):
    http_client = httpx.Client

    def serve(html):
        requests = []

        def respond(request):
            requests.append(request.url.path)
            return httpx.Response(200, text=html, headers={"Content-Type": "text/html"})

        transport = httpx.MockTransport(respond)
        monkeypatch.setattr(httpx, "Client", lambda **kwargs: http_client(transport=transport, **kwargs))
        return requests

    return serve


@pytest.mark.parametrize("title", ["<title>Client Challenge</title>", '<title lang="en">Client Challenge</title>'])
def test_client_challenge_is_an_access_block_not_a_parser_error(serve_page, title):
    serve_page(f"<html><head>{title}</head><body></body></html>")
    with HltbClient() as client:
        result = client.fetch(94122)

    assert result.status == "forbidden"
    assert result.status_code == 200
    assert result.record is None


def test_canaries_stop_on_client_challenge_and_report_the_cause(serve_page):
    requests = serve_page("<html><head><title>Client Challenge</title></head><body></body></html>")
    with HltbClient() as client, pytest.raises(CircuitBreakerError, match=r"Canary 94122.*Client Challenge.*HTTP 200"):
        check_canaries(client, [{"hltbGameId": 94122}, {"hltbGameId": 124771}])

    assert requests == ["/game/94122"]


@pytest.mark.parametrize("extra_head, body", [
    ("", ""),
    ("<!--<title>Client Challenge</title>-->", ""),
    ("", "<svg><title>Client Challenge</title></svg>"),
])
def test_unrecognized_game_html_still_reports_a_parser_error(serve_page, extra_head, body):
    serve_page(f"<html><head><title>Game Details</title>{extra_head}</head><body>{body}</body></html>")
    with HltbClient() as client:
        result = client.fetch(94122)

    assert result.status == "parse_error"


def test_client_names_itself_instead_of_using_a_browser_user_agent(monkeypatch):
    # HLTB's bot challenge targets browser-like User-Agents; a self-identifying client is served the page.
    http_client = httpx.Client
    sent = []

    def respond(request):
        sent.append(request.headers["user-agent"])
        return httpx.Response(404)

    transport = httpx.MockTransport(respond)
    monkeypatch.setattr(httpx, "Client", lambda **kwargs: http_client(transport=transport, **kwargs))
    with HltbClient() as client:
        assert client.fetch(94122).status == "missing"

    assert sent == [USER_AGENT]
    assert "Mozilla" not in USER_AGENT
    assert "hltb-for-steam-unofficial-updater" in USER_AGENT
    assert "https://github.com/DevLn737/hltb-for-steam-unofficial" in USER_AGENT
