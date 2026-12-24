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
"""
A dashboard time filter over datasets in different time zones is reported.

It is a warning, never a refusal: one "Last 7 days" control over several regions
is a legitimate dashboard.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from flask import Flask
from pytest_mock import MockerFixture

from superset import security_manager
from superset.commands.dashboard.update import UpdateDashboardCommand
from superset.commands.dataset.update import UpdateDatasetCommand
from superset.connectors.sqla.models import SqlaTable
from superset.daos.dashboard import DashboardDAO
from superset.dashboards.timezone_guard import (
    _behaviour_key,
    find_mixed_zone_time_filters,
    find_time_filter_conflicts,
    pop_mixed_zone_warnings,
    warn_for_new_mixed_zone_time_filters,
)
from superset.db_engine_specs.sqlite import SqliteEngineSpec
from superset.models.core import Database
from superset.models.dashboard import Dashboard
from superset.utils import json

pytestmark = pytest.mark.usefixtures("app_context", "dataset_timezone_flag")

KOLKATA, NEW_YORK = "Asia/Kolkata", "America/New_York"


@pytest.fixture
def readable(mocker: MockerFixture) -> None:
    """Both checks fail closed without a user, so a test has to grant access."""
    mocker.patch.object(
        DashboardDAO,
        "find_by_ids",
        side_effect=lambda ids: [SimpleNamespace(id=id_) for id_ in ids],
    )
    mocker.patch.object(security_manager, "can_access_datasource", return_value=True)


def _tables(*zones: str | None) -> list[SqlaTable]:
    return [
        SqlaTable(
            id=i,
            table_name=f"table_{i}",
            database=Database(database_name="db", sqlalchemy_uri="sqlite://"),
            timezone=zone,
        )
        for i, zone in enumerate(zones, start=1)
    ]


def _time_filter(**overrides: Any) -> dict[str, Any]:
    return {
        "id": "NATIVE_FILTER-time",
        "name": "Order date",
        "filterType": "filter_time",
        "targets": [{}],
        "scope": {"rootPath": ["ROOT_ID"], "excluded": []},
        **overrides,
    }


def _dashboard(tables: list[SqlaTable], *filters: dict[str, Any]) -> Any:
    """One chart per table. Chart ids match table ids."""
    return SimpleNamespace(
        id=7,
        dashboard_title="Sales overview",
        slices=[
            SimpleNamespace(
                id=table.id, deleted_at=None, datasource_type="table", datasource=table
            )
            for table in tables
        ],
        position={
            f"CHART-{table.id}": {
                "type": "CHART",
                "id": f"CHART-{table.id}",
                "meta": {"chartId": table.id},
                "parents": ["ROOT_ID"],
            }
            for table in tables
        },
        json_metadata=json.dumps({"native_filter_configuration": list(filters)}),
    )


def _messages(tables: list[SqlaTable], **overrides: Any) -> list[str]:
    dashboard = _dashboard(tables, _time_filter(**overrides))
    return [
        str(conflict.message)
        for conflict in find_time_filter_conflicts(dashboard) or []
    ]


def test_a_conflict_names_the_zones_and_datasets(readable: None) -> None:
    (message,) = _messages(_tables(KOLKATA, NEW_YORK, None))
    assert "Order date" in message
    assert f"{KOLKATA} (table_1, id 1)" in message
    assert f"{NEW_YORK} (table_2, id 2)" in message
    assert "no time zone set (table_3, id 3)" in message


@pytest.mark.parametrize("access", [{"return_value": False}, {"side_effect": KeyError}])
def test_datasets_the_caller_cannot_read_are_only_counted(
    mocker: MockerFixture, access: dict[str, Any]
) -> None:
    mocker.patch.object(security_manager, "can_access_datasource", **access)
    (kolkata, new_york) = _tables(KOLKATA, NEW_YORK)
    dashboard = _dashboard([kolkata, new_york], _time_filter())
    # A second chart on a dataset does not make it two datasets.
    dashboard.slices.append(SimpleNamespace(**{**vars(dashboard.slices[0]), "id": 9}))
    dashboard.position["CHART-9"] = {
        "type": "CHART",
        "id": "CHART-9",
        "meta": {"chartId": 9},
        "parents": ["ROOT_ID"],
    }
    (conflict,) = find_time_filter_conflicts(dashboard) or []
    message = conflict.message
    # Their zones are settings the caller may not read either.
    assert KOLKATA not in message
    assert "table_" not in message
    assert message.count("2 dataset(s) you cannot access") == 1


@pytest.mark.parametrize(
    ("zones", "overrides"),
    [
        ((KOLKATA, KOLKATA), {}),
        ((KOLKATA,), {}),
        ((None, None), {}),
        # Different names for zones that behave the same.
        (("UTC", "Etc/UTC"), {}),
        ((KOLKATA, "Asia/Calcutta"), {}),
        ((NEW_YORK, "America/Toronto"), {}),
        ((KOLKATA, NEW_YORK), {"filterType": "filter_select"}),
        ((KOLKATA, NEW_YORK), {"scope": {"rootPath": ["ROOT_ID"], "excluded": [2]}}),
    ],
)
def test_no_conflict(zones: tuple[str | None, ...], overrides: dict[str, Any]) -> None:
    assert _messages(_tables(*zones), **overrides) == []


def test_nothing_is_reported_with_the_flag_off(
    dataset_timezone_flag: Callable[[bool], None],
) -> None:
    dataset_timezone_flag(False)
    assert _messages(_tables(KOLKATA, NEW_YORK)) == []


def test_the_deployment_default_counts_where_it_has_an_effect(
    app: Flask, mocker: MockerFixture
) -> None:
    mocker.patch.dict(app.config, {"DATASET_TIMEZONE_DEFAULT": NEW_YORK})
    assert len(_messages(_tables(None, NEW_YORK))) == 1
    mocker.patch.object(SqliteEngineSpec, "supports_timezone_bucketing", True)
    assert _messages(_tables(None, NEW_YORK)) == []
    assert len(_messages(_tables(None, KOLKATA))) == 1


@pytest.mark.parametrize(("server", "conflicts"), [("UTC", 0), ("Asia/Tokyo", 1)])
def test_a_dataset_without_a_zone_behaves_like_the_server(
    monkeypatch: pytest.MonkeyPatch, server: str, conflicts: int
) -> None:
    """Without a zone, "today" is the server's day."""
    monkeypatch.setenv("TZ", server)
    time.tzset()
    _behaviour_key.cache_clear()
    try:
        assert len(_messages(_tables(None, "UTC"))) == conflicts
    finally:
        monkeypatch.undo()
        time.tzset()
        _behaviour_key.cache_clear()


# --- saving a dashboard ---------------------------------------------------------


def test_access_is_only_checked_for_a_reported_conflict(mocker: MockerFixture) -> None:
    check = mocker.patch.object(security_manager, "can_access_datasource")
    dashboard = _dashboard(_tables(KOLKATA, NEW_YORK), _time_filter())
    conflicts = find_time_filter_conflicts(dashboard)
    assert warn_for_new_mixed_zone_time_filters(conflicts, conflicts) == []
    check.assert_not_called()
    warn_for_new_mixed_zone_time_filters([], conflicts)
    assert check.call_count == 2


def test_renaming_a_filter_does_not_report_an_old_conflict_again() -> None:
    tables = _tables(KOLKATA, NEW_YORK)
    before = find_time_filter_conflicts(_dashboard(tables, _time_filter()))
    after = find_time_filter_conflicts(_dashboard(tables, _time_filter(name="Date")))
    assert before
    assert warn_for_new_mixed_zone_time_filters(before, after) == []


@pytest.mark.parametrize(
    ("before", "after", "reported"),
    [
        # A chart leaves the conflict, which still exists.
        ((KOLKATA, NEW_YORK, NEW_YORK), (KOLKATA, NEW_YORK), 0),
        # A chart joins in a zone that is already part of it.
        ((KOLKATA, NEW_YORK), (KOLKATA, NEW_YORK, "America/Toronto"), 0),
        # One of three zones goes away.
        ((KOLKATA, NEW_YORK, "Asia/Tokyo"), (KOLKATA, NEW_YORK), 0),
        # A third zone, or another one in place of an old one.
        ((KOLKATA, NEW_YORK), (KOLKATA, NEW_YORK, "Asia/Tokyo"), 1),
        ((KOLKATA, NEW_YORK), (KOLKATA, "Asia/Tokyo"), 1),
        ((KOLKATA, KOLKATA), (KOLKATA, NEW_YORK), 1),
    ],
)
def test_an_existing_conflict_is_reported_only_when_it_gains_a_zone(
    before: tuple[str, ...], after: tuple[str, ...], reported: int
) -> None:
    old, new = (
        find_time_filter_conflicts(_dashboard(_tables(*zones), _time_filter()))
        for zones in (before, after)
    )
    assert len(warn_for_new_mixed_zone_time_filters(old, new)) == reported


def test_a_zone_is_named_after_a_dataset_the_caller_can_read(
    mocker: MockerFixture,
) -> None:
    mocker.patch.object(
        security_manager,
        "can_access_datasource",
        side_effect=lambda table: table.id != 1,
    )
    (message,) = _messages(_tables("Asia/Calcutta", KOLKATA, NEW_YORK))
    assert f"{KOLKATA} (table_2, id 2)" in message
    assert "Asia/Calcutta" not in message


@pytest.mark.parametrize("flag_on", [True, False])
def test_a_fault_in_the_check_does_not_fail_a_dashboard_save(
    mocker: MockerFixture,
    dataset_timezone_flag: Callable[[bool], None],
    flag_on: bool,
) -> None:
    dataset_timezone_flag(flag_on)
    mocker.patch("superset.daos.dashboard._raise_for_unreadable_new_filter_targets")
    mocker.patch.object(DashboardDAO, "lock_metadata")
    check = mocker.patch(
        "superset.dashboards.timezone_guard._find_mixed_zone_time_filters",
        side_effect=RuntimeError("boom"),
    )
    dashboard = Dashboard(json_metadata="{}", position_json="{}")
    filters = [_time_filter()]
    DashboardDAO.set_dash_metadata(dashboard, {"native_filter_configuration": filters})
    DashboardDAO.update_native_filters_config(dashboard, {"modified": filters})
    assert "Order date" in dashboard.json_metadata
    assert pop_mixed_zone_warnings() == []
    assert check.called is flag_on


def test_a_layout_only_update_is_checked(mocker: MockerFixture) -> None:
    """Moving a chart to another tab can bring it into a filter's scope."""
    dashboard = Dashboard(id=7, json_metadata='{"a": "filter_time"}')
    mocker.patch("superset.commands.dashboard.update.db")
    mocker.patch("superset.commands.dashboard.update.reconcile_position_json")
    dao = mocker.patch("superset.commands.dashboard.update.DashboardDAO")
    dao.update.return_value = dashboard
    after = find_time_filter_conflicts(
        _dashboard(_tables(KOLKATA, NEW_YORK), _time_filter())
    )
    mocker.patch(
        "superset.commands.dashboard.update.find_time_filter_conflicts",
        side_effect=[[], after],
    )
    command = UpdateDashboardCommand(7, {"position_json": "{}"})
    mocker.patch.object(
        command, "_pair_from_validate", return_value=(dashboard, command._properties)
    )
    for method in ("process_tab_diff", "process_native_filter_diff"):
        mocker.patch.object(command, method)
    command.run.__wrapped__(command)
    assert len(pop_mixed_zone_warnings()) == 1


@pytest.mark.parametrize("whole", [True, False])
def test_saving_a_native_filter_warns_and_still_saves(
    mocker: MockerFixture, caplog: pytest.LogCaptureFixture, whole: bool
) -> None:
    mocker.patch("superset.daos.dashboard._raise_for_unreadable_new_filter_targets")
    mocker.patch.object(DashboardDAO, "lock_metadata")
    dashboard = _dashboard(_tables(KOLKATA, NEW_YORK))
    dashboard.params_dict = {}
    if whole:
        data = {"native_filter_configuration": [_time_filter()]}
        DashboardDAO.set_dash_metadata(dashboard, data)
    else:
        data = {"modified": [_time_filter()]}
        DashboardDAO.update_native_filters_config(dashboard, data)
    metadata = json.loads(dashboard.json_metadata)
    assert len(metadata["native_filter_configuration"]) == 1
    assert len(find_mixed_zone_time_filters(dashboard, metadata) or []) == 1
    assert len(pop_mixed_zone_warnings()) == 1
    assert pop_mixed_zone_warnings() == []
    assert "Dashboard id: 7, dataset ids: [1, 2]" in caplog.text


def test_a_copy_compares_with_the_conflicts_of_its_source(
    mocker: MockerFixture,
) -> None:
    mocker.patch("superset.daos.dashboard.db")
    mocker.patch("superset.daos.dashboard._raise_for_unreadable_copy_content")
    mocker.patch.object(security_manager, "is_editor", return_value=True)
    save = mocker.patch.object(DashboardDAO, "set_dash_metadata")
    source = Dashboard(json_metadata="{}", slices=[])
    find = mocker.patch("superset.daos.dashboard.find_mixed_zone_time_filters")
    DashboardDAO.copy_dashboard(source, {"dashboard_title": "c", "json_metadata": "{}"})
    assert find.call_args.args[0] is source
    assert save.call_args.kwargs["mixed_zone_before"] is find.return_value


# --- changing the time zone of a dataset ----------------------------------------


@pytest.fixture
def change_zone(mocker: MockerFixture) -> Callable[..., tuple[list[str], Any]]:
    """Save a new zone on a dataset; returns the warnings and the lookup mock."""

    def change(
        table: SqlaTable, dashboards: list[Any], **properties: Any
    ) -> tuple[list[str], Any]:
        command = UpdateDatasetCommand(table.id, properties)
        command._model = table
        mocker.patch.object(command, "validate")
        dao = mocker.patch("superset.commands.dataset.update.DatasetDAO")
        dao.get_related_objects.return_value = {"dashboards": dashboards}
        dao.get_dashboards_with_datasets.side_effect = lambda ids: [
            dashboard for dashboard in dashboards if dashboard.id in ids
        ]

        def update(model: SqlaTable, attributes: dict[str, Any], **_: Any) -> SqlaTable:
            model.timezone = attributes.get("timezone", model.timezone)
            return model

        dao.update.side_effect = update
        command.run.__wrapped__(command)
        assert table.timezone == properties.get("timezone", KOLKATA)
        return command.timezone_warnings, dao.get_related_objects

    return change


def test_a_zone_change_names_the_dashboards_it_affects(
    change_zone: Any, readable: None
) -> None:
    tables = _tables(KOLKATA, KOLKATA)
    dashboard = _dashboard(tables, _time_filter())
    (warning,), _ = change_zone(tables[1], [dashboard], timezone=NEW_YORK)
    assert f"from {KOLKATA} to {NEW_YORK}" in warning
    assert '"Sales overview" (id 7)' in warning


@pytest.mark.parametrize("supported", [True, False])
def test_a_cleared_zone_is_replaced_by_a_default_that_has_an_effect(
    app: Flask,
    mocker: MockerFixture,
    change_zone: Any,
    readable: None,
    supported: bool,
) -> None:
    mocker.patch.dict(app.config, {"DATASET_TIMEZONE_DEFAULT": NEW_YORK})
    mocker.patch.object(SqliteEngineSpec, "supports_timezone_bucketing", supported)
    tables = _tables(KOLKATA, KOLKATA)
    dashboard = _dashboard(tables, _time_filter())
    (warning,), _ = change_zone(tables[1], [dashboard], timezone=None)
    new_zone = NEW_YORK if supported else "no time zone set"
    assert f"from {KOLKATA} to {new_zone}" in warning


def test_many_affected_dashboards_give_one_short_warning(
    change_zone: Any, mocker: MockerFixture
) -> None:
    tables = _tables(KOLKATA, KOLKATA)
    dashboards = [_dashboard(tables, _time_filter()) for _ in range(9)]
    for number, dashboard in enumerate(dashboards):
        dashboard.id, dashboard.dashboard_title = number, f"d{number}"
    lookup = mocker.patch.object(
        DashboardDAO, "find_by_ids", return_value=dashboards[:7]
    )
    (warning,), _ = change_zone(tables[1], dashboards, timezone=NEW_YORK)
    assert '"d4" (id 4), 2 more, 2 dashboard(s) you cannot access' in warning
    assert "d5" not in warning
    # One query, however many dashboards there are.
    lookup.assert_called_once_with(list(range(9)))


@pytest.mark.parametrize(
    ("properties", "flag_on"),
    [
        ({"timezone": "Asia/Calcutta"}, True),
        ({"description": "text"}, True),
        ({"timezone": NEW_YORK}, False),
    ],
)
def test_dashboards_are_only_loaded_for_a_real_change(
    change_zone: Any,
    dataset_timezone_flag: Callable[[bool], None],
    properties: dict[str, Any],
    flag_on: bool,
) -> None:
    dataset_timezone_flag(flag_on)
    tables = _tables(KOLKATA, KOLKATA)
    dashboard = _dashboard(tables, _time_filter())
    warnings, lookup = change_zone(tables[1], [dashboard], **properties)
    assert warnings == []
    lookup.assert_not_called()


def test_a_conflict_that_was_already_there_is_not_reported(change_zone: Any) -> None:
    tables = _tables(KOLKATA, NEW_YORK, KOLKATA)
    out_of_scope = {"rootPath": ["ROOT_ID"], "excluded": [3]}
    dashboard = _dashboard(tables, _time_filter(scope=out_of_scope))
    warnings, _ = change_zone(tables[2], [dashboard], timezone="Asia/Tokyo")
    assert warnings == []


def test_a_failed_check_does_not_fail_the_save(change_zone: Any) -> None:
    tables = _tables(KOLKATA, KOLKATA)
    # Has a time filter, but none of the attributes the check reads.
    broken = SimpleNamespace(
        id=1,
        json_metadata=json.dumps({"native_filter_configuration": [_time_filter()]}),
    )
    assert change_zone(tables[1], [broken], timezone=NEW_YORK)[0] == []


@pytest.mark.parametrize("may_read", [True, False])
def test_a_rule_with_a_time_macro_is_reported(
    change_zone: Any, mocker: MockerFixture, may_read: bool
) -> None:
    """The rows such a rule allows move with the zone of the dataset."""
    mocker.patch.object(security_manager, "can_access", return_value=may_read)
    (table,) = _tables(KOLKATA)
    mocker.patch.object(
        SqlaTable,
        "row_level_security_filters",
        [
            SimpleNamespace(name="recent", clause="ts > {{ get_time_filter() }}"),
            SimpleNamespace(name="region", clause="region = 1"),
        ],
    )
    (warning,), _ = change_zone(table, [], timezone=NEW_YORK)
    assert ("Affected rules: recent." in warning) is may_read
    assert ("affected rules: 1." in warning) is not may_read
    assert "region" not in warning
