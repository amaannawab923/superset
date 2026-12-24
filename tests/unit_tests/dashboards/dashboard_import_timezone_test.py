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
"""Importing a dashboard reports time filters that span time zones."""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import Any

import pytest
from pytest_mock import MockerFixture
from sqlalchemy.orm.session import Session

from superset.commands.importers.v1.import_warnings import collect_import_warnings
from tests.unit_tests.fixtures.assets_configs import (
    charts_config_1,
    dashboards_config_1,
    databases_config,
    datasets_config,
)

pytestmark = pytest.mark.usefixtures(
    "dataset_timezone_flag", "sqlite_supports_timezone_bucketing"
)

DATASET_KEY = "datasets/examples/video_game_sales.yaml"
DATASET_B_UUID = "63d47c0c-c03d-47f0-b9ac-81225f808284"
CHART_B_KEY = "charts/Games_per_Genre_131.yaml"


def _bundle(zone_a: str | None, zone_b: str | None) -> dict[str, Any]:
    """Two datasets, one chart on each, and a dashboard with a time filter."""
    datasets = copy.deepcopy(datasets_config)
    dataset_a = datasets[DATASET_KEY]
    dataset_b = copy.deepcopy(dataset_a)
    dataset_b["uuid"] = DATASET_B_UUID
    dataset_b["table_name"] = "video_game_returns"
    dataset_a["timezone"] = zone_a
    dataset_b["timezone"] = zone_b
    datasets["datasets/examples/video_game_returns.yaml"] = dataset_b

    charts = copy.deepcopy(charts_config_1)
    charts[CHART_B_KEY]["dataset_uuid"] = DATASET_B_UUID

    dashboards = copy.deepcopy(dashboards_config_1)
    metadata = next(iter(dashboards.values()))["metadata"]
    metadata["native_filter_configuration"] = [
        {
            "id": "NATIVE_FILTER-time",
            "name": "Order date",
            "filterType": "filter_time",
            "targets": [{}],
            "scope": {"rootPath": ["ROOT_ID"], "excluded": []},
        }
    ]
    return {
        **copy.deepcopy(databases_config),
        **datasets,
        **charts,
        **dashboards,
    }


def _run_import(
    mocker: MockerFixture, configs: dict[str, Any], assets: bool = False
) -> list[str]:
    from superset import db, security_manager
    from superset.commands.dashboard.importers.v1 import ImportDashboardsCommand
    from superset.commands.importers.v1.assets import ImportAssetsCommand
    from superset.models.slice import Slice

    mocker.patch.object(security_manager, "can_access", return_value=True)
    Slice.metadata.create_all(db.session.get_bind())  # pylint: disable=no-member
    command = ImportAssetsCommand if assets else ImportDashboardsCommand
    warnings: list[str] = []
    with collect_import_warnings(warnings):
        command._import(configs, overwrite=True)
    return warnings


@pytest.mark.parametrize("assets", [False, True])
def test_a_mixed_zone_dashboard_is_imported_with_a_warning(
    mocker: MockerFixture, session: Session, assets: bool
) -> None:
    from superset import db
    from superset.models.dashboard import Dashboard

    (message,) = _run_import(
        mocker, _bundle("Asia/Kolkata", "America/New_York"), assets
    )
    for part in ("Video Game Sales", "Order date", "Asia/Kolkata", "America/New_York"):
        assert part in message
    assert len(db.session.query(Dashboard).one().slices) == 2


@pytest.mark.parametrize(
    ("zones", "flag_on"),
    [
        (("America/New_York", "America/Toronto"), True),
        ((None, None), True),
        (("Asia/Kolkata", "America/New_York"), False),
    ],
)
def test_nothing_is_reported(
    mocker: MockerFixture,
    session: Session,
    dataset_timezone_flag: Callable[[bool], None],
    zones: tuple[str | None, str | None],
    flag_on: bool,
) -> None:
    dataset_timezone_flag(flag_on)
    assert _run_import(mocker, _bundle(*zones)) == []


def test_a_failed_check_does_not_fail_the_import(
    mocker: MockerFixture, session: Session
) -> None:
    mocker.patch(
        "superset.dashboards.timezone_guard._find_mixed_zone_time_filters",
        side_effect=RuntimeError("boom"),
    )
    assert _run_import(mocker, _bundle("Asia/Kolkata", "America/New_York")) == []


def test_the_legacy_importer_runs_the_same_check(
    mocker: MockerFixture, session: Session
) -> None:
    """The legacy v0 importer ends in the same check, on the saved dashboard."""
    from superset import db
    from superset.commands.dashboard.importers import v0
    from superset.models.dashboard import Dashboard
    from superset.models.slice import Slice

    Slice.metadata.create_all(db.session.get_bind())  # pylint: disable=no-member
    warn = mocker.patch.object(v0, "warn_for_mixed_zone_time_filters")

    v0.import_dashboard(
        Dashboard(dashboard_title="Legacy", json_metadata="{}", position_json="{}"),
        dataset_id_mapping={},
        import_time=1,
    )

    warn.assert_called_once()
    assert warn.call_args.args[0].dashboard_title == "Legacy"
