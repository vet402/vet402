"""The real x402 client, a seller and vet402 inside the process. No network, and a key made for this test."""

import asyncio
import base64
import json
import os
import re
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest
from eth_account import Account
from x402 import x402Client
from x402.mechanisms.evm.exact import ExactEvmScheme

from vet402_pay import Refused, Vet402Transport, x402_http_client
from vet402_pay._journal import add_units

URL = "https://api.example.com/v1/quote?city=Oslo"
USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
OFFER = {"scheme": "exact", "network": "eip155:8453", "amount": "10000", "asset": USDC, "payTo": "0x" + "ab" * 20, "maxTimeoutSeconds": 60, "extra": {"name": "USD Coin", "version": "2"}}
ALLOW = {"recommendation": "ALLOW", "matching_accepts": [0], "summary": "ok"}


def b64(value):
    return base64.b64encode(json.dumps(value).encode()).decode()


class World:
    def __init__(self, folder, offers=(OFFER,), check=ALLOW, paid=None, version=2, **options):
        self.folder, self.asked, self.payments, self.calls, self.signed = Path(folder), [], [], 0, 0
        self.client = x402Client().register("eip155:8453", ExactEvmScheme(Account.create()))
        sign = self.client.create_payment_payload

        async def counted(*a, **k):
            self.signed += 1
            self.noted = len(self.notes())
            return await sign(*a, **k)

        self.client.create_payment_payload = counted

        async def seller(request):
            self.calls += 1
            if "payment-signature" in request.headers:
                self.payments.append(json.loads(base64.b64decode(request.headers["payment-signature"])))
                return await paid(request) if paid else httpx.Response(200, text="the answer")
            return httpx.Response(402, headers={"payment-required": b64({"x402Version": version, "resource": {"url": URL}, "accepts": list(offers)})})

        async def vet402(request):
            self.asked.append(request)
            if isinstance(check, Exception):
                raise check
            return check if isinstance(check, httpx.Response) else httpx.Response(200, json=check)

        self.seller = seller
        options = {"max_units": 50_000, "journal": self.folder, "_seller": httpx.MockTransport(seller), "_vet402": httpx.MockTransport(vet402), **options}
        self.transport = Vet402Transport(self.client, **options)
        self.http = httpx.AsyncClient(transport=self.transport)

    def notes(self):
        return sorted(self.folder.glob("*.pending"))

    def units(self):
        return [int(p.read_text()) for p in self.folder.glob("*.units")]

    def get(self, url=URL, **k):
        return asyncio.run(self.http.get(url, **k))

    def refused(self, reason, url=URL, **k):
        with pytest.raises(Refused) as e:
            self.get(url, **k)
        assert e.value.reason == reason, str(e.value)
        return str(e.value)


def test_1_pays_once_after_allow(tmp_path):
    w = World(tmp_path / "new" / "folder", daily_units=10_000)
    assert w.get().text == "the answer"
    assert (w.signed, len(w.payments), w.noted, w.notes(), w.units()) == (1, 1, 1, [], [10_000])
    assert w.payments[0]["accepted"]["payTo"].lower() == OFFER["payTo"]


@pytest.mark.parametrize("check", [
    {**ALLOW, "recommendation": "WARN"}, {**ALLOW, "recommendation": "BLOCK"}, {**ALLOW, "recommendation": None}, {**ALLOW, "recommendation": True},
    {**ALLOW, "matching_accepts": []},
])
def test_2_any_other_word_signs_nothing(tmp_path, check):
    w = World(tmp_path, check=check, daily_units=10_000)
    w.refused("not_allowed")
    assert (w.signed, w.calls, w.notes(), w.units()) == (0, 1, [], [])


@pytest.mark.parametrize("check", [
    httpx.Response(401), httpx.Response(429), httpx.Response(500, json=ALLOW), httpx.Response(201, json=ALLOW), httpx.Response(302, headers={"location": "https://x.example/"}, json=ALLOW), httpx.Response(200, text="no"), httpx.Response(200, json=[]),
    httpx.ReadTimeout("slow"), httpx.ConnectError("down"), {"recommendation": "ALLOW"},
    *({**ALLOW, "matching_accepts": x} for x in ([1], [-1], ["0"], [False], [0.0], "0", None, {"0": 0}, [0, 1])),
], ids=str)
def test_2b_no_usable_check_signs_nothing(tmp_path, check):
    w = World(tmp_path, check=check, daily_units=10_000)
    w.refused("check_failed")
    assert (w.signed, w.calls, w.notes(), w.units()) == (0, 1, [], [])


@pytest.mark.parametrize("change", [
    {"asset": "0x" + "11" * 20}, {"network": "eip155:1"}, {"network": "base"}, {"scheme": "upto"}, {"amount": "50001"}, {"amount": "0x10"}, {"amount": "-1"}, {"amount": "1.5"}, {"amount": "0"},
    {"amount": "01"}, {"amount": "1\n"}, {"amount": "٣"}, {"amount": "9" * 5000}, {"extra": {"assetTransferMethod": "permit2"}},
], ids=lambda c: str(c)[:40])
def test_3_offers_outside_the_limits_are_not_asked_about(tmp_path, change):
    w = World(tmp_path, offers=[{**OFFER, **change}])
    w.refused("no_offer")
    assert (w.signed, w.asked) == (0, [])


@pytest.mark.parametrize("offer", [{**OFFER, "amount": 10000}, {**OFFER, "asset": None}, {**OFFER, "extra": "x"}, {}, None])
def test_3b_an_offer_that_cannot_be_read_stops_the_call(tmp_path, offer):
    w = World(tmp_path, offers=[OFFER, offer])
    w.refused("invalid_402")
    assert (w.signed, w.asked) == (0, [])


def test_3c_version_1_and_broken_headers(tmp_path):
    for version in (1, 3, "2", 2.0, None):
        World(tmp_path, version=version).refused("invalid_402")
    for headers in ({}, {"payment-required": "%%"}, {"payment-required": b64([])}, {"payment-required": b64({"x402Version": 2})}):
        w = World(tmp_path, _seller=httpx.MockTransport(lambda r: httpx.Response(402, headers=headers, json={"x402Version": 1, "accepts": [OFFER]})))
        w.refused("invalid_402")
        assert w.signed == 0


def test_3d_signs_the_cheapest_offer_that_vet402_kept(tmp_path):
    offers = [{**OFFER, "amount": "1"}, {**OFFER, "network": "eip155:1"}, {**OFFER, "amount": "30000"}, {**OFFER, "amount": "20000"}]
    w = World(tmp_path, offers=offers, check={**ALLOW, "matching_accepts": [1, 2]}, daily_units=50_000)
    w.get()
    assert [a["amount"] for a in json.loads(w.asked[0].content)["challenge"]["accepts"]] == ["1", "30000", "20000"]
    assert (w.payments[0]["accepted"]["amount"], w.units()) == ("20000", [20_000])


async def _raise(error):
    raise error


class CutBody(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"half"
        raise httpx.ReadError("cut")


@pytest.mark.parametrize("paid", [
    lambda r: _raise(httpx.ReadTimeout("slow")), lambda r: _raise(httpx.ConnectError("down")),
    *((lambda status: lambda r: asyncio.sleep(0, httpx.Response(status, text="x")))(s) for s in (302, 402, 409, 500)),
    lambda r: asyncio.sleep(0, httpx.Response(200, stream=CutBody())),
], ids=["timeout", "connect", "302", "402", "409", "500", "cut"])
def test_4_an_unknown_result_keeps_the_note_and_the_next_call_pays_nothing(tmp_path, paid):
    w = World(tmp_path, paid=paid, daily_units=50_000)
    try:
        assert w.get().status_code >= 300
    except Refused:
        raise AssertionError("A payment was sent, so this is not Refused.")
    except Exception:
        pass
    assert (w.signed, len(w.payments), len(w.notes()), w.units()) == (1, 1, 1, [10_000])
    note = json.loads(w.notes()[0].read_text())
    assert (note["url"], note["accepts"][0]["payTo"]) == (URL, OFFER["payTo"])
    assert w.notes()[0].stat().st_mode & 0o777 == 0o600
    again = World(tmp_path, daily_units=50_000)
    assert str(w.notes()[0]) in again.refused("previous_payment_unknown")
    assert (again.calls, again.signed, again.units()) == (0, 0, [10_000])
    again.refused("previous_payment_unknown", URL + "#part")


def test_4b_cancelled_while_the_payment_is_out(tmp_path):
    async def run():
        out = asyncio.Event()

        async def paid(_):
            out.set()
            await asyncio.sleep(60)

        w = World(tmp_path, paid=paid)
        task = asyncio.create_task(w.http.get(URL))
        await out.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert len(w.notes()) == 1

    asyncio.run(run())


@pytest.mark.parametrize("error", [RuntimeError("no key"), asyncio.CancelledError()])
def test_4c_a_signature_that_was_not_sent_leaves_nothing(tmp_path, error):
    w = World(tmp_path, daily_units=50_000)
    w.client.create_payment_payload = lambda *a, **k: _raise(error)
    with pytest.raises(BaseException) as e:
        w.get()
    assert not isinstance(e.value, Refused)
    assert (w.payments, w.notes(), w.units()) == ([], [], [0])
    assert World(tmp_path, daily_units=50_000).get().text == "the answer"


CHILD = """
import asyncio, sys
sys.path.insert(0, {here!r})
from test_pay import World, URL
async def paid(_):
    print("out", flush=True)
    await asyncio.sleep(60)
World({folder!r}, paid=paid).get()
"""


def test_4d_kill_9_while_the_payment_is_out(tmp_path):
    child = subprocess.Popen([sys.executable, "-c", CHILD.format(here=str(Path(__file__).parent), folder=str(tmp_path))], stdout=subprocess.PIPE, text=True)
    assert child.stdout.readline() == "out\n"
    os.kill(child.pid, signal.SIGKILL)
    child.wait()
    w = World(tmp_path)
    w.refused("previous_payment_unknown")
    assert w.signed == 0


def test_5_twenty_of_one_request_pay_once_and_others_do_not_mix(tmp_path):
    async def run():
        async def paid(request):
            await asyncio.sleep(0.05)
            return httpx.Response(500 if "bad" in str(request.url) else 200, text="x")

        w = World(tmp_path, paid=paid)
        got = await asyncio.gather(*(w.http.get(URL) for _ in range(20)), return_exceptions=True)
        assert (len(w.payments), sum(isinstance(g, Refused) for g in got)) == (1, 19)
        assert {g.reason for g in got if isinstance(g, Refused)} == {"previous_payment_unknown"}
        # One client, several requests at once: each call ends its own note only.
        await asyncio.gather(*(w.http.get(f"https://api.example.com/{n}{i}") for i in range(5) for n in ("good", "bad")))
        assert (len(w.payments), len(w.notes())) == (11, 5)
        assert all("bad" in json.loads(p.read_text())["url"] for p in w.notes())

    asyncio.run(run())


def test_5a_a_note_written_while_vet402_was_asked_stops_this_call(tmp_path):
    w = World(tmp_path, daily_units=50_000)
    from vet402_pay._journal import note_path

    note = note_path(tmp_path, "GET", URL, b"")
    w.transport._vet402 = httpx.MockTransport(lambda r: (note.write_text("first"), httpx.Response(200, json=ALLOW))[1])
    w.refused("previous_payment_unknown")
    assert (w.signed, w.units(), note.read_text()) == (0, [], "first")


def test_5b_method_url_and_body_make_the_request(tmp_path):
    w = World(tmp_path, paid=lambda r: asyncio.sleep(0, httpx.Response(500)))

    async def run():
        for method, url, body in (("GET", URL, b""), ("POST", URL, b""), ("POST", URL, b"a"), ("POST", URL, b"b"), ("GET", URL + "2", b"")):
            await w.http.request(method, url, content=body)
        with pytest.raises(Refused):
            await w.http.request("POST", URL, content=b"b", headers={"x-trace": "other"})

    asyncio.run(run())
    assert len(w.payments) == len(w.notes()) == 5


DAY = """
import asyncio, sys
sys.path.insert(0, {here!r})
from test_pay import World
from vet402_pay import Refused
w = World({folder!r}, daily_units=150_000)
async def run():
    return await asyncio.gather(*(w.http.get(f"https://api.example.com/{name}/{{i}}") for i in range(20)), return_exceptions=True)
got = asyncio.run(run())
assert {{g.reason for g in got if isinstance(g, Exception)}} <= {{"daily_limit"}}, got
print(len(w.payments))
"""


def test_6_two_processes_share_the_day(tmp_path):
    here = str(Path(__file__).parent)
    children = [subprocess.Popen([sys.executable, "-c", DAY.format(here=here, folder=str(tmp_path), name=n)], stdout=subprocess.PIPE, text=True) for n in "ab"]
    assert sum(int(c.communicate()[0]) for c in children) == 15
    w = World(tmp_path, daily_units=150_000)
    assert (w.units(), w.notes()) == ([150_000], [])


ADD = """
import sys
from pathlib import Path
from vet402_pay._journal import add_units
for _ in range(400):
    add_units(Path(sys.argv[1]), 1, None)
"""


def test_6a_no_count_is_lost_between_processes(tmp_path):
    day = tmp_path / "day.units"
    children = [subprocess.Popen([sys.executable, "-c", ADD, str(day)]) for _ in range(4)]
    assert [c.wait() for c in children] == [0] * 4
    assert int(day.read_text()) == 1600


def test_6b_the_day_is_utc_and_a_broken_count_stops(tmp_path):
    now = [datetime(2027, 1, 2, 23, 59, tzinfo=timezone.utc)]
    w = World(tmp_path, daily_units=10_000, _now=lambda: now[0])
    w.get()
    w.refused("daily_limit")
    assert (w.signed, w.notes(), w.units()) == (1, [], [10_000])
    now[0] = datetime(2027, 1, 3, 9, 0, tzinfo=timezone.utc)
    w.get()
    assert sorted(p.name for p in tmp_path.glob("*.units")) == ["2027-01-02.units", "2027-01-03.units"]
    for broken in ("", "0", "-5", "x" * 30, "0" * 31):
        (tmp_path / "2027-01-03.units").write_text(broken)
        if broken:
            w.refused("journal_failed")
        assert w.notes() == []
    assert w.signed == 2


def test_6c_no_count_is_lost_between_threads(tmp_path):
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: add_units(tmp_path / "day", 1, None), range(2000)))
    assert int((tmp_path / "day").read_text()) == 2000


def test_6d_a_count_that_does_not_fit_is_not_written(tmp_path):
    day = tmp_path / "day"
    with pytest.raises(ValueError):
        add_units(day, 10**30, 10**30)
    assert day.read_bytes() == b""
    add_units(day, -1, None)
    assert day.read_text() == "0" * 30
    add_units(day, 10**30 - 1, None)
    with pytest.raises(ValueError):
        add_units(day, 1, None)
    assert int(day.read_text()) == 10**30 - 1


@pytest.mark.parametrize("broken", [1, 2, 3], ids=["note", "folder", "count"])
def test_6e_a_disk_that_fails_once_signs_nothing_and_blocks_nothing(tmp_path, monkeypatch, broken):
    w, sync, calls = World(tmp_path, daily_units=10_000), os.fsync, []

    def fsync(fd):
        calls.append(fd)
        if len(calls) == broken:
            raise OSError("disk")
        sync(fd)

    monkeypatch.setattr("vet402_pay._journal.os.fsync", fsync)
    w.refused("journal_failed")
    assert (w.signed, w.notes(), sum(w.units())) == (0, [], 0)
    assert w.get().text == "the answer"
    assert (len(w.payments), w.units()) == (1, [10_000])


def test_6f_an_answer_is_returned_when_its_note_cannot_be_removed(tmp_path, monkeypatch):
    w = World(tmp_path)

    def fail(path):
        raise OSError("disk")

    monkeypatch.setattr("vet402_pay._transport.remove_note", fail)
    assert w.get().text == "the answer"
    w.refused("previous_payment_unknown")


def test_7_vet402_gets_the_url_the_method_and_the_offers(tmp_path):
    w = World(tmp_path)
    asyncio.run(w.http.post(URL, content=b"my secret body", headers={"authorization": "Bearer my-secret-key", "cookie": "a=my-secret"}))
    (ask,) = w.asked
    assert (str(ask.url), ask.method) == ("https://vet402.com/api/v1/check/presign?network=eip155%3A8453", "POST")
    assert json.loads(ask.content) == {"url": URL, "method": "POST", "challenge": {"x402Version": 2, "accepts": [OFFER]}}
    assert "secret" not in str(ask.headers.raw) + ask.content.decode()


def test_8_a_redirect_is_not_paid_and_a_free_one_passes(tmp_path):
    w = World(tmp_path)
    for target, free in (("https://other.example/pay", False), ("https://other.example/free", True)):
        async def seller(request):
            if request.url.host == "api.example.com":
                return httpx.Response(302, headers={"location": target})
            return httpx.Response(200, text="free") if free else await w.seller(request)

        w.transport._seller = httpx.MockTransport(seller)
        if free:
            assert w.get(follow_redirects=True).text == "free"
        else:
            w.refused("redirected", follow_redirects=True)
    assert (w.signed, w.asked) == (0, [])


def test_9_a_journal_that_cannot_be_used(tmp_path):
    locked = tmp_path / "locked"
    locked.mkdir(mode=0o500)
    w = World(locked)
    w.refused("journal_failed")
    (tmp_path / "file").write_text("x")
    World(tmp_path / "file" / "sub").refused("journal_failed")
    assert w.signed == 0
    # A note that is a link to nowhere still counts as a note, and it is not followed.
    x = World(tmp_path, paid=lambda r: asyncio.sleep(0, httpx.Response(500)))
    x.get()
    (note,) = x.notes()
    note.unlink()
    note.symlink_to(tmp_path / "elsewhere")
    x.refused("previous_payment_unknown")
    assert x.calls == 2
    (tmp_path / f"{datetime.now(timezone.utc):%Y-%m-%d}.units").symlink_to(tmp_path / "elsewhere")
    World(tmp_path, daily_units=50_000).refused("journal_failed", URL + "&n=2")
    assert not (tmp_path / "elsewhere").exists()


def test_10_hooks_of_the_x402_client_cannot_pay_twice_or_first(tmp_path):
    """x402 can sign again after a failed payment, and can send the request again before it pays."""
    from x402.http.clients.httpx import x402AsyncTransport

    w = World(tmp_path, paid=lambda r: asyncio.sleep(0, httpx.Response(402)))
    gate_calls = []

    async def twice(self, request):
        first = await self._transport.handle_async_request(request)
        assert first.status_code == 402
        for key in (self.RETRY_KEY, self.RECOVERY_KEY):
            again = httpx.Request("GET", URL, headers={"payment-signature": b64({})}, extensions={**request.extensions, key: True})
            gate_calls.append(key)
            await self._transport.handle_async_request(again)

    async def before(self, request):
        return await self._transport.handle_async_request(httpx.Request("GET", URL, headers={"payment-signature": b64({})}, extensions={self.RETRY_KEY: True}))

    async def resend(self, request):
        await self._transport.handle_async_request(request)
        await self._transport.handle_async_request(request)

    real = x402AsyncTransport.handle_async_request
    try:
        x402AsyncTransport.handle_async_request = twice
        with pytest.raises(RuntimeError, match="another payment"):
            w.get()
        assert (len(gate_calls), len(w.payments), len(w.notes())) == (2, 1, 1)
        x402AsyncTransport.handle_async_request = before
        w.refused("not_checked", URL + "&n=2")
        async def wrapped(self, request):
            # The real x402 turns what its second request raises into its own error.
            try:
                await resend(self, request)
            except Refused as error:
                raise OSError("wrapped") from error

        x402AsyncTransport.handle_async_request = wrapped
        w.refused("second_request", URL + "&n=3")
    finally:
        x402AsyncTransport.handle_async_request = real
    assert (len(w.payments), len(w.notes())) == (1, 1)


def test_11_arguments(tmp_path):
    client = x402Client()
    for bad in (0, -1, True, 1.0, "5", None):
        with pytest.raises(TypeError):
            Vet402Transport(client, max_units=bad, journal=tmp_path)
        if bad is not None:
            with pytest.raises(TypeError):
                Vet402Transport(client, max_units=1, journal=tmp_path, daily_units=bad)
    with pytest.raises(ValueError):
        Vet402Transport(client, max_units=1, journal="payments")
    with pytest.raises(TypeError):
        Vet402Transport(client, journal=tmp_path)
    http = x402_http_client(client, max_units=1, journal=tmp_path)
    assert http.timeout == httpx.Timeout(600)
    asyncio.run(http.aclose())


def test_12_free_answers_and_streams_pass_through(tmp_path):
    w = World(tmp_path, _seller=httpx.MockTransport(lambda r: httpx.Response(200, text="free")))
    assert (w.get().text, w.asked, w.notes()) == ("free", [], [])

    async def run():
        async with World(tmp_path).http.stream("GET", URL) as response:
            return b"".join([part async for part in response.aiter_bytes()])

    assert asyncio.run(run()) == b"the answer"


def test_13_the_readme_names_what_exists():
    text = (Path(__file__).parents[1] / "README.md").read_text()
    source = (Path(__file__).parents[1] / "src/vet402_pay/_transport.py").read_text()
    assert "Not yet published to PyPI" in text and "previous_payment_unknown" in source
    compile(re.search(r"```python\n(.*?)```", text, re.S)[1], "readme", "exec", flags=0x2000)
    assert not re.search(r"environ|private_key|getenv", source)
