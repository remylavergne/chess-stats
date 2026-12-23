"""Shared test guards.

The opponent-country backfill runs in a background thread after a sync
(api._kick_country_backfill) and reads public site profiles. Tests must stay
offline: the default adapter factory gets a stub whose every lookup 404s
instantly (so nothing is marked checked and nothing sleeps). Tests that
exercise the country lookups pass their own fake adapters (see
tests/test_countries.py) or override `chessstats.opponents._clients`.
"""
import pytest

from chessstats import opponents


class _OfflineResp:
    status_code = 404

    def raise_for_status(self):
        raise RuntimeError("offline test stub")

    def json(self):
        return None


class _OfflineClient:
    def get(self, url, headers=None):
        return _OfflineResp()


class _OfflineAdapter:
    _client = _OfflineClient()


@pytest.fixture(autouse=True)
def _offline_opponent_profiles(monkeypatch):
    monkeypatch.setattr(
        opponents, "_clients",
        lambda: {"chesscom": _OfflineAdapter(), "lichess": _OfflineAdapter()})
