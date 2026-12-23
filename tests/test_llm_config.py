"""LLM settings resolution, validation, and persistence layers."""
import json

import pytest

from chessstats import llm_config
from chessstats.db import open_db


@pytest.fixture()
def conn(tmp_path):
    c = open_db(tmp_path / "cfg.db")
    yield c
    c.close()


@pytest.fixture()
def player_id(conn):
    return conn.execute(
        "INSERT INTO player(name, kind) VALUES ('me', 'self')").lastrowid


def test_env_overrides_and_defaults(monkeypatch):
    for name in ("CHESSSTATS_LLM_URL", "CHESSSTATS_LLM_MODEL",
                 "CHESSSTATS_EMBED_URL"):
        monkeypatch.delenv(name, raising=False)
    assert llm_config.env_overrides() == {}
    assert llm_config.env_defaults() == llm_config.DEFAULTS

    monkeypatch.setenv("CHESSSTATS_LLM_URL", "http://env/v1")
    monkeypatch.setenv("CHESSSTATS_LLM_MODEL", "env-model")
    monkeypatch.setenv("CHESSSTATS_EMBED_URL", "")
    assert llm_config.env_overrides() == {
        "llm_url": "http://env/v1", "llm_model": "env-model",
        "embed_url": ""}
    defaults = llm_config.env_defaults()
    assert defaults["llm_url"] == "http://env/v1"
    assert defaults["llm_model"] == "env-model"
    assert defaults["embed_url"] == ""          # explicit empty disables


def test_loads_tolerates_missing_malformed_and_non_dict(conn):
    assert llm_config.get_settings(conn) == {}
    assert llm_config.get_account_settings(conn, 123) == {}

    conn.execute("INSERT INTO app_config(id, settings) VALUES (1, ?)",
                 ("{not json",))
    conn.commit()
    assert llm_config.get_settings(conn) == {}

    conn.execute("UPDATE app_config SET settings=? WHERE id=1", ("[1, 2]",))
    conn.commit()
    assert llm_config.get_settings(conn) == {}

    conn.execute("UPDATE app_config SET settings=? WHERE id=1",
                 (json.dumps({"llm_model": "stored", "retired": 1}),))
    conn.commit()
    assert llm_config.get_settings(conn) == {
        "llm_model": "stored", "retired": 1}

    # direct helper edge cases: falsy row and non-string settings value
    assert llm_config._loads(None) == {}
    assert llm_config._loads({"settings": None}) == {}


def test_resolve_layers_and_drops_retired_keys(conn, player_id, monkeypatch):
    monkeypatch.delenv("CHESSSTATS_LLM_URL", raising=False)
    monkeypatch.delenv("CHESSSTATS_LLM_MODEL", raising=False)
    monkeypatch.delenv("CHESSSTATS_EMBED_URL", raising=False)

    assert llm_config.resolve() == llm_config.DEFAULTS
    assert llm_config.resolve(conn) == llm_config.DEFAULTS

    llm_config.save_settings(conn, {"llm_model": "global-m",
                                    "language": "fr"})
    llm_config.save_account_settings(conn, player_id,
                                     {"llm_model": "session-m"})
    assert llm_config.resolve(conn)["llm_model"] == "global-m"
    assert llm_config.resolve(conn)["language"] == "fr"
    assert llm_config.resolve(conn, player_id)["llm_model"] == "session-m"
    assert llm_config.resolve(conn, player_id)["language"] == "fr"

    # retired key sitting in the stored blob is dropped from resolve()
    conn.execute("UPDATE app_config SET settings=? WHERE id=1",
                 (json.dumps({"llm_model": "legacy", "old_key": 1}),))
    conn.commit()
    resolved = llm_config.resolve(conn)
    assert resolved["llm_model"] == "legacy"
    assert "old_key" not in resolved
    assert set(resolved) == set(llm_config.KEYS)


def test_resolve_env_below_stored(conn, monkeypatch):
    monkeypatch.setenv("CHESSSTATS_LLM_MODEL", "env-m")
    assert llm_config.resolve(conn)["llm_model"] == "env-m"
    llm_config.save_settings(conn, {"llm_model": "stored-m"})
    assert llm_config.resolve(conn)["llm_model"] == "stored-m"


def test_language_helpers(conn, player_id, monkeypatch):
    monkeypatch.delenv("CHESSSTATS_LLM_URL", raising=False)
    assert llm_config.language_instruction("en") == ""
    fr = llm_config.language_instruction("fr")
    assert fr.startswith("\n\n") and fr.endswith(llm_config.FR_INSTRUCTION)

    assert llm_config.current_language() == "en"
    llm_config.save_settings(conn, {"language": "fr"})
    assert llm_config.current_language(conn) == "fr"
    assert llm_config.current_language(conn, player_id) == "fr"
    llm_config.save_account_settings(conn, player_id, {"language": "en"})
    assert llm_config.current_language(conn) == "fr"
    assert llm_config.current_language(conn, player_id) == "en"

    # an invalid stored value is coerced to the "en" fallback
    conn.execute("UPDATE app_config SET settings=? WHERE id=1",
                 (json.dumps({"language": "de"}),))
    conn.commit()
    assert llm_config.current_language(conn) == "en"


def test_validate_accepts_and_coerces_valid_patch():
    clean = llm_config.validate({
        "llm_url": "  http://x/v1  ",
        "llm_model": "m",
        "api_key": "k",
        "api_format": "ollama",
        "temperature": "1.5",
        "max_tokens": "1024",
        "timeout": "30",
        "embed_url": "",
        "embed_model": "em",
        "language": "fr",
        "llm_prices": {"m": {"input": 1, "input_cached": 0.5,
                             "output": 2, "peak_multiplier": 1}},
        "auto_sync_enabled": True,
        "auto_sync_interval_hours": "12",
        "auto_coach_last_n": "5",
        "opponent_watch_enabled": False,
        "opponent_watch_interval_hours": 24,
        "backup_enabled": True,
        "backup_interval_hours": 48.5,
        "backup_keep": 3,
        "purge_enabled": True,
        "purge_older_than_days": 90,
        "purge_embeddings_enabled": False,
    })
    assert clean["llm_url"] == "http://x/v1"
    assert clean["temperature"] == 1.5
    assert clean["max_tokens"] == 1024 and clean["timeout"] == 30
    assert clean["auto_sync_interval_hours"] == 12.0
    assert clean["auto_coach_last_n"] == 5
    assert clean["backup_interval_hours"] == 48.5
    assert clean["backup_keep"] == 3
    assert clean["purge_older_than_days"] == 90
    assert clean["llm_prices"]["m"]["peak_multiplier"] == 1.0


@pytest.mark.parametrize("patch, frag", [
    ({"nope": 1}, "unknown key"),
    ({"llm_url": 3}, "llm_url must be a string"),
    ({"llm_url": "   "}, "llm_url must not be empty"),
    ({"api_format": "anthropic"}, "api_format"),
    ({"language": "de"}, "language"),
    ({"llm_prices": []}, "llm_prices"),
    ({"temperature": "hot"}, "temperature must be a number"),
    ({"temperature": 2.5}, "temperature must be between"),
    ({"temperature": -0.1}, "temperature must be between"),
    ({"auto_sync_enabled": "yes"}, "auto_sync_enabled must be a boolean"),
    ({"purge_enabled": 1}, "purge_enabled must be a boolean"),
    ({"purge_embeddings_enabled": None},
     "purge_embeddings_enabled must be a boolean"),
    ({"opponent_watch_enabled": "x"},
     "opponent_watch_enabled must be a boolean"),
    ({"backup_enabled": 0}, "backup_enabled must be a boolean"),
    ({"purge_older_than_days": "x"}, "purge_older_than_days must be an integer"),
    ({"purge_older_than_days": 29}, "purge_older_than_days must be between"),
    ({"purge_older_than_days": 3651}, "purge_older_than_days must be between"),
    ({"auto_coach_last_n": "x"}, "auto_coach_last_n must be an integer"),
    ({"auto_coach_last_n": -1}, "auto_coach_last_n must be between"),
    ({"auto_coach_last_n": 10001}, "auto_coach_last_n must be between"),
    ({"auto_sync_interval_hours": "x"},
     "auto_sync_interval_hours must be a number"),
    ({"auto_sync_interval_hours": 0.5}, "auto_sync_interval_hours must be"),
    ({"auto_sync_interval_hours": 169}, "auto_sync_interval_hours must be"),
    ({"opponent_watch_interval_hours": "x"},
     "opponent_watch_interval_hours must be a number"),
    ({"opponent_watch_interval_hours": 0}, "opponent_watch_interval_hours"),
    ({"opponent_watch_interval_hours": 721},
     "opponent_watch_interval_hours"),
    ({"backup_interval_hours": "x"},
     "backup_interval_hours must be a number"),
    ({"backup_interval_hours": 0}, "backup_interval_hours must be between"),
    ({"backup_interval_hours": 721}, "backup_interval_hours must be between"),
    ({"backup_keep": "x"}, "backup_keep must be an integer"),
    ({"backup_keep": 0}, "backup_keep must be between"),
    ({"backup_keep": 101}, "backup_keep must be between"),
    ({"max_tokens": "x"}, "max_tokens must be an integer"),
    ({"max_tokens": 63}, "max_tokens must be between 64 and 32000"),
    ({"max_tokens": 32001}, "max_tokens must be between 64 and 32000"),
    ({"timeout": "x"}, "timeout must be an integer"),
    ({"timeout": 4}, "timeout must be between 5 and 600"),
    ({"timeout": 601}, "timeout must be between 5 and 600"),
])
def test_validate_rejects_bad_values(patch, frag):
    with pytest.raises(ValueError) as exc:
        llm_config.validate(patch)
    assert frag in str(exc.value)


def test_save_settings_merges_and_preserves_unknown_keys(conn):
    out = llm_config.save_settings(conn, {"llm_model": "m1", "temperature": 0.2})
    assert out == {"llm_model": "m1", "temperature": 0.2}
    out = llm_config.save_settings(conn, {"llm_model": "m2"})
    assert out == {"llm_model": "m2", "temperature": 0.2}
    assert llm_config.get_settings(conn) == out

    # unknown pre-existing keys survive a save, invalid patches write nothing
    conn.execute("UPDATE app_config SET settings=? WHERE id=1",
                 (json.dumps({"llm_model": "m2", "legacy": True}),))
    conn.commit()
    out = llm_config.save_settings(conn, {"api_key": "k"})
    assert out == {"llm_model": "m2", "legacy": True, "api_key": "k"}

    with pytest.raises(ValueError):
        llm_config.save_settings(conn, {"bad": 1})
    assert llm_config.get_settings(conn) == out


def test_save_account_settings_scoped_and_merged(conn, player_id):
    with pytest.raises(ValueError, match="not an account-scoped"):
        llm_config.save_account_settings(conn, player_id, {"embed_url": ""})
    assert llm_config.get_account_settings(conn, player_id) == {}

    out = llm_config.save_account_settings(conn, player_id,
                                           {"llm_model": "a", "language": "fr"})
    assert out == {"llm_model": "a", "language": "fr"}
    out = llm_config.save_account_settings(conn, player_id,
                                           {"llm_model": "b"})
    assert out == {"llm_model": "b", "language": "fr"}
    assert llm_config.get_account_settings(conn, player_id) == out
    # isolation: another session sees nothing
    other = conn.execute(
        "INSERT INTO player(name, kind) VALUES ('other', 'self')").lastrowid
    assert llm_config.get_account_settings(conn, other) == {}
