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
from types import SimpleNamespace
from typing import Any

import pytest
from pytest_mock import MockerFixture

from superset import security_manager
from superset.commands.dataset.importers.v1.utils import import_dataset
from superset.commands.importers.v1.import_warnings import collect_import_warnings
from superset.connectors.sqla.models import RowLevelSecurityFilter, SqlaTable
from superset.datasets.rls_timezone import report_moved_rls_boundary
from superset.db_engine_specs.sqlite import SqliteEngineSpec
from superset.models.core import Database

pytestmark = pytest.mark.usefixtures("app_context", "dataset_timezone_flag")

RULE = SimpleNamespace(name="recent", clause="ts > {{ get_time_filter().from_expr }}")


@pytest.mark.parametrize(
    ("clause", "zone", "old_zone", "reported"),
    [
        (RULE.clause, "Asia/Tokyo", "UTC", True),
        (RULE.clause, None, "Asia/Tokyo", True),
        (RULE.clause, "Asia/Kolkata", "Asia/Calcutta", False),
        ("region = 1", "Asia/Tokyo", "UTC", False),
        (None, "Asia/Tokyo", "UTC", False),
    ],
)
def test_only_a_rule_that_moves_is_reported(
    mocker: MockerFixture,
    caplog: pytest.LogCaptureFixture,
    clause: str | None,
    zone: str | None,
    old_zone: str,
    reported: bool,
) -> None:
    rule = SimpleNamespace(name="recent", clause=clause)
    mocker.patch.object(SqlaTable, "row_level_security_filters", [rule])
    mocker.patch.object(security_manager, "can_access", side_effect=KeyError)
    dataset = SqlaTable(id=1, table_name="events", timezone=zone)
    warning = report_moved_rls_boundary(dataset, old_zone)
    assert bool(warning) is reported
    assert ("recent" in caplog.text) is reported
    # The caller may not read the rules, so only the log names them.
    assert "recent" not in (warning or "")


def test_an_import_reports_a_moved_rule(session: Any, mocker: MockerFixture) -> None:
    SqlaTable.metadata.create_all(session.get_bind())
    mocker.patch.object(security_manager, "can_access", return_value=True)
    database = Database(database_name="db", sqlalchemy_uri="sqlite://")
    dataset = SqlaTable(table_name="events", database=database, timezone="UTC")
    rule = RowLevelSecurityFilter(
        name="recent", clause=RULE.clause, filter_type="Regular", tables=[dataset]
    )
    session.add_all([dataset, rule])
    session.flush()
    mocker.patch.object(SqliteEngineSpec, "supports_timezone_bucketing", True)
    config = {
        "table_name": "events",
        "uuid": dataset.uuid,
        "database_id": database.id,
        "timezone": "Asia/Tokyo",
        "columns": [],
        "metrics": [],
    }
    warnings: list[str] = []
    with collect_import_warnings(warnings):
        import_dataset(config, overwrite=True, ignore_permissions=True)
    (warning,) = warnings
    assert "from UTC to Asia/Tokyo" in warning
    assert "recent" in warning
