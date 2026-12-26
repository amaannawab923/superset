# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#   http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.
"""The time zones the dataset editor offers."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from flask import g

from superset.utils.temporal_semantics import parse_zone
from superset.views.base import cached_common_bootstrap_data

EDITOR_ZONES = (
    Path(__file__).parents[3]
    / "superset-frontend/src/components/Datasource/components/DatasourceEditor"
    / "datasetTimezone.ts"
)


def test_every_name_the_picker_substitutes_can_be_saved() -> None:
    """The editor replaces the old names that browsers list with current ones."""
    pairs = re.findall(r"^  '(\S+)': '(\S+)',$", EDITOR_ZONES.read_text(), re.M)
    assert ("Asia/Calcutta", "Asia/Kolkata") in pairs
    assert [name for pair in pairs for name in pair if parse_zone(name) is None] == []


@pytest.mark.parametrize("flag_on", [True, False])
def test_the_supported_databases_are_sent_only_with_the_feature_on(
    app_context: None, dataset_timezone_flag: Any, flag_on: bool
) -> None:
    dataset_timezone_flag(flag_on)
    g.user = MagicMock()
    with patch("superset.views.base.menu_data", return_value={}):
        conf = cached_common_bootstrap_data.uncached(user_id=1, locale=None)["conf"]
    assert "DATASET_TIMEZONE_DEFAULT" in conf
    backends = conf.get("DATASET_TIMEZONE_BUCKETING_BACKENDS", [])
    assert ("postgresql" in backends) is flag_on
