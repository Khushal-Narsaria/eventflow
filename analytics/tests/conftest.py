import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import etl, generate_data  # noqa: E402


@pytest.fixture(scope="session")
def raw_dir(tmp_path_factory):
    out = tmp_path_factory.mktemp("raw")
    generate_data.write(out, seed=42, months=12)
    return out


@pytest.fixture(scope="session")
def frames(raw_dir):
    cleaned, quality = etl.clean(etl.validate(etl.load_csv(raw_dir)))
    cleaned["_quality"] = quality
    return cleaned
