"""An httpx transport that lets x402 sign only what vet402 answered ALLOW for."""

from __future__ import annotations

import base64
import json
import re
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import httpx
from x402.http.clients.httpx import x402AsyncTransport

from ._journal import DailyLimit, add_units, note_path, remove_note, write_note

NETWORK = "eip155:8453"
USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
PRESIGN = "https://vet402.com/api/v1/check/presign"
_FIRST_URL = "_vet402_first_url"


class Refused(Exception):
    """No payment was sent for this call. `reason` is for code, and the text is for people."""

    def __init__(self, reason: str, text: str) -> None:
        super().__init__(text)
        self.reason = reason


def _units(name: str, value: object) -> int:
    if type(value) is not int or value <= 0:
        raise TypeError(f"{name} must be a whole number above 0. 1 USDC is 1_000_000.")
    return value


class Vet402Transport(httpx.AsyncBaseTransport):
    """Use it as the transport of an `httpx.AsyncClient`. The key stays in your `x402Client`."""

    def __init__(
        self,
        client: Any,
        *,
        max_units: int,
        journal: str | Path,
        daily_units: int | None = None,
        _seller: httpx.AsyncBaseTransport | None = None,
        _vet402: httpx.AsyncBaseTransport | None = None,
        _now: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self.max_units = _units("max_units", max_units)
        self.daily_units = None if daily_units is None else _units("daily_units", daily_units)
        self.journal = Path(journal)
        if not self.journal.is_absolute():
            raise ValueError("journal must be an absolute path, so each start of your program finds the same notes.")
        self._client, self._vet402, self._now = client, _vet402, _now
        self._seller = _seller or httpx.AsyncHTTPTransport()

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        gate = _Gate(self, request, await request.aread())
        try:
            gate.refuse_if_noted()
            response = await x402AsyncTransport(self._client, gate).handle_async_request(request)
            if gate.sent and response.is_success:
                await response.aread()
                with suppress(OSError):
                    remove_note(gate.note)
            return response
        except Exception as error:
            # x402 wraps what a transport raises.
            if gate.refused and not gate.sent:
                raise gate.refused from error
            raise
        finally:
            gate.undo_if_unsent()

    async def aclose(self) -> None:
        await self._seller.aclose()


class _Gate(httpx.AsyncBaseTransport):
    """One call. x402 signs the 402 that this returns, and this lets one payment out."""

    def __init__(self, owner: Vet402Transport, request: httpx.Request, body: bytes) -> None:
        self.owner = owner
        self.url = str(request.url.copy_with(fragment=None))
        self.method = request.method
        self.note = note_path(owner.journal, self.method, self.url, body)
        self.first_url = request.extensions.setdefault(_FIRST_URL, self.url)
        self.noted = self.sent = False
        self.counted: tuple[Path, int] | None = None
        self.refused: Refused | None = None

    def refuse(self, reason: str, text: str) -> Refused:
        self.refused = Refused(reason, text)
        return self.refused

    def refuse_if_noted(self) -> None:
        if self.note.is_symlink() or self.note.exists():
            raise self.refuse(
                "previous_payment_unknown",
                f"An earlier payment for this request has no known result. See payTo in {self.note} and look for the transfer in the wallet. "
                "It can arrive until maxTimeoutSeconds after signing. Then delete the file.",
            )

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        paid = x402AsyncTransport.RETRY_KEY in request.extensions
        if self.sent:
            # A payment is out, so this is not Refused. The note stays.
            raise RuntimeError(f"x402 tried to send another payment for one call. See {self.note}")
        if self.noted and not paid:
            raise self.refuse("second_request", "x402 sent the request again after vet402 approved it. Nothing was paid.")
        if paid:
            if not self.noted:
                raise self.refuse("not_checked", "x402 tried to pay before vet402 was asked.")
            self.sent = True
            return await self.owner._seller.handle_async_request(request)
        response = await self.owner._seller.handle_async_request(request)
        if response.status_code != 402:
            return response
        await response.aclose()
        offer = await self.approved(response.headers.get("payment-required"))
        self.hold(offer["accepts"][0])
        header = base64.b64encode(json.dumps(offer).encode()).decode()
        return httpx.Response(402, headers={"payment-required": header}, request=request)

    async def approved(self, header: str | None) -> dict:
        """The seller's 402 with the one offer that may be signed."""
        if self.first_url != self.url:
            raise self.refuse("redirected", f"{self.first_url} redirects to {self.url}, which asks for payment. Call that URL yourself.")
        try:
            offer = json.loads(base64.b64decode(header or "", validate=True))
            version, accepts = offer["x402Version"], [a for a in offer["accepts"] if self.fits(a)]
        except Exception as error:
            raise self.refuse("invalid_402", "The 402 has no x402 offer that can be read.") from error
        if type(version) is not int or version != 2:
            raise self.refuse("invalid_402", "The 402 is not x402 version 2.")
        if not accepts:
            raise self.refuse("no_offer", "No offer in USDC on Base inside max_units.")
        challenge = {"x402Version": 2, "accepts": accepts}
        try:
            async with httpx.AsyncClient(transport=self.owner._vet402, timeout=15) as vet402:
                answer = await vet402.post(PRESIGN, params={"network": NETWORK}, json={"url": self.url, "method": self.method, "challenge": challenge})
            if answer.status_code != 200:
                raise ValueError(f"HTTP {answer.status_code}")
            check = answer.json()
            word, kept = check["recommendation"], check["matching_accepts"]
            if any(type(i) is not int or not 0 <= i < len(accepts) for i in kept):
                raise ValueError("matching_accepts")
        except Exception as error:
            raise self.refuse("check_failed", f"vet402 gave no answer that can be used: {error!r}") from error
        if word != "ALLOW" or not kept:
            raise self.refuse("not_allowed", str(check.get("summary") or f"vet402 answered {word}."))
        return {**offer, "accepts": [min((accepts[i] for i in kept), key=lambda a: int(a["amount"]))]}

    def fits(self, a: dict) -> bool:
        # A Permit2 offer can ask for a token approval on top, so only the plain USDC transfer is taken.
        return (
            (a["scheme"], a["network"], a["asset"].lower()) == ("exact", NETWORK, USDC)
            and (a.get("extra") or {}).get("assetTransferMethod", "eip3009") == "eip3009"
            and re.fullmatch("[1-9][0-9]{0,29}", a["amount"]) is not None
            and int(a["amount"]) <= self.owner.max_units
        )

    def hold(self, accept: dict) -> None:
        """Write the note and count the units. Both are on disk before x402 signs."""
        try:
            self.owner.journal.mkdir(mode=0o700, parents=True, exist_ok=True)
            write_note(self.note, {"url": self.url, "method": self.method, "accepts": [accept]})
            self.noted = True
            if self.owner.daily_units is not None:
                day = self.owner.journal / f"{self.owner._now().astimezone(timezone.utc):%Y-%m-%d}.units"
                units = int(accept["amount"])
                add_units(day, units, self.owner.daily_units)
                self.counted = (day, units)
        except FileExistsError:
            self.refuse_if_noted()
            raise self.refuse("previous_payment_unknown", "The same request was being paid a moment ago.") from None
        except DailyLimit as error:
            raise self.refuse("daily_limit", str(error)) from None
        except (OSError, ValueError) as error:
            raise self.refuse("journal_failed", f"The journal cannot be used: {error}") from error

    def undo_if_unsent(self) -> None:
        if self.noted and not self.sent:
            if self.counted:
                with suppress(OSError, ValueError):
                    add_units(self.counted[0], -self.counted[1], None)
            with suppress(OSError):
                remove_note(self.note)


def x402_http_client(client: Any, *, max_units: int, journal: str | Path, daily_units: int | None = None) -> httpx.AsyncClient:
    """An `httpx.AsyncClient` with this transport. It waits up to 10 minutes, because a paid answer can be slow."""
    return httpx.AsyncClient(transport=Vet402Transport(client, max_units=max_units, journal=journal, daily_units=daily_units), timeout=600)
