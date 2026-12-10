"""Test isolation: each test session gets its own temp DB and artifacts dir. Owner: Bhavaneeth."""
import os

import pytest


@pytest.fixture(scope="session", autouse=True)
def _isolated_env(tmp_path_factory):
    base = tmp_path_factory.mktemp("ghost")
    old = {k: os.environ.get(k) for k in ("GHOST_DB", "ARTIFACTS_DIR", "T0_DELAY_S", "TIMELOCK")}
    os.environ["GHOST_DB"] = str(base / "ghost.db")
    os.environ["ARTIFACTS_DIR"] = str(base / "artifacts")
    os.environ["T0_DELAY_S"] = "2"
    os.environ.setdefault("TIMELOCK", "off")
    (base / "artifacts").mkdir(exist_ok=True)
    yield base
    for k, v in old.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
