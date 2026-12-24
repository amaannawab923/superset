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
Warn when one dashboard time filter spans datasets in different time zones.

A time filter gives every chart in its scope the same time range, so "last 7 days"
is a different interval for each time zone. That can be intended, so a save is
never refused. Only conflicts that a save introduces are reported.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Any, TYPE_CHECKING

from flask import g, has_app_context
from flask_babel import gettext as _

from superset.dashboards.filter_scope import derive_metadata_scopes
from superset.extensions import db, feature_flag_manager
from superset.utils import json
from superset.utils.core import DatasourceType
from superset.utils.temporal_semantics import FEATURE_FLAG, parse_zone

logger = logging.getLogger(__name__)

#: Where a save records warnings for the API to return (request-scoped).
MIXED_ZONE_WARNINGS_KEY = "dashboard_mixed_zone_warnings"

_SAMPLE_FROM, _SAMPLE_TO, _SAMPLE_STEP_HOURS = 2020, 2032, 72

if TYPE_CHECKING:
    from superset.models.dashboard import Dashboard

TIME_FILTER_TYPE = "filter_time"


@dataclass(frozen=True)
class MixedZoneConflict:
    """
    One time filter whose charts read datasets in more than one zone.

    ``zone_keys`` identifies the zones by behaviour, so that renaming a filter or
    using another name of the same zone does not look like a new conflict.
    """

    filter_id: str
    zone_keys: frozenset[str]
    filter_name: str = field(compare=False)
    #: The datasets of each zone, at least two entries.
    datasets_by_zone: tuple[tuple[Any, ...], ...] = field(compare=False)
    dashboard_id: int | None = field(compare=False)

    @property
    def message(self) -> str:
        """The warning. Checks the caller's access to each dataset it names."""
        parts: list[str] = []
        withheld = 0
        for datasets in self.datasets_by_zone:
            visible = [
                (label, table.temporal_semantics.zone_name)
                for table in datasets
                if (label := _dataset_label(table)) is not None
            ]
            withheld += len(datasets) - len(visible)
            if visible:
                # Only from visible datasets: a hidden one can use another name
                # of the same zone, which the caller may not read.
                zone = min((zone for _label, zone in visible if zone), default=None)
                labels = ", ".join(sorted(label for label, _zone in visible))
                parts.append(f"{zone_label(zone)} ({labels})")
        parts.sort()
        if withheld:
            # Without their zones, which the caller may not read either.
            parts.append(_("%(count)s dataset(s) you cannot access", count=withheld))
        detail = "; ".join(parts)
        return _(
            'The time filter "%(name)s" targets datasets with different time '
            "zones, so one time range would mean different intervals: "
            "%(detail)s. Give these datasets the same time zone, or narrow the "
            "filter's scope to datasets in a single zone.",
            name=self.filter_name,
            detail=detail,
        )


def _dataset_label(table: Any) -> str | None:
    """
    ``"<name>, id <n>"``, or ``None`` when the caller may not read the dataset.

    Whoever saves a dashboard need not have access to every dataset on it.
    """
    # pylint: disable=import-outside-toplevel
    from superset import security_manager

    try:
        if security_manager.can_access_datasource(table):
            return f"{table.table_name}, id {table.id}"
    except Exception:  # pylint: disable=broad-except
        logger.debug(
            "Could not resolve datasource access for a mixed-zone warning",
            exc_info=True,
        )
    return None


def zone_label(zone_name: str | None) -> str:
    """The name of a zone for a message."""
    return zone_name or _("no time zone set")


@lru_cache(maxsize=512)
def _behaviour_key(zone_name: str | None) -> str:
    """
    A key that is equal for zones that behave the same, such as an alias and its
    current name. It samples the UTC offsets over several years.

    Without a zone, relative time ranges use the server's clock, so such a dataset
    behaves like one in the server's zone.
    """
    zone = parse_zone(zone_name)
    if zone_name and zone is None:
        return f"invalid:{zone_name}"
    offsets = []
    moment = datetime(_SAMPLE_FROM, 1, 1, tzinfo=timezone.utc)
    end = datetime(_SAMPLE_TO, 1, 1, tzinfo=timezone.utc)
    while moment < end:
        # ``astimezone(None)`` converts to the server's zone.
        offsets.append(moment.astimezone(zone).utcoffset())
        moment += timedelta(hours=_SAMPLE_STEP_HOURS)
    return "offsets:" + ",".join(
        str(int(off.total_seconds())) if off else "?" for off in offsets
    )


def _dataset_by_chart(dashboard: Dashboard) -> dict[int, Any]:
    """``chart id -> dataset`` for charts on a dataset."""
    return {
        chart.id: chart.datasource
        for chart in dashboard.slices
        if chart.deleted_at is None
        and chart.datasource_type in (None, DatasourceType.TABLE)
        and chart.datasource is not None
    }


def _is_enabled() -> bool:
    return feature_flag_manager.is_feature_enabled(FEATURE_FLAG)


def _is_time_filter(fltr: Any) -> bool:
    return isinstance(fltr, dict) and fltr.get("filterType") == TIME_FILTER_TYPE


def find_mixed_zone_time_filters(
    dashboard: Dashboard, metadata: dict[str, Any]
) -> list[MixedZoneConflict] | None:
    """
    Time filters in ``metadata`` whose in-scope charts span differing zones.

    ``None`` when the check itself fails: it only supports a warning, so a fault
    must not fail the save that runs it.
    """
    if not _is_enabled():
        return []
    try:
        # The caller may be partway through changing the dashboard.
        with db.session.no_autoflush:
            return _find_mixed_zone_time_filters(dashboard, metadata)
    except Exception:  # pylint: disable=broad-except
        logger.exception("Could not check a dashboard for mixed time zones")
        return None


def _find_mixed_zone_time_filters(
    dashboard: Dashboard, metadata: dict[str, Any]
) -> list[MixedZoneConflict]:
    configuration = metadata.get("native_filter_configuration")
    if not isinstance(configuration, list) or not any(
        _is_time_filter(fltr) for fltr in configuration
    ):
        return []

    datasets = _dataset_by_chart(dashboard)
    keys = {
        table.id: _behaviour_key(table.temporal_semantics.zone_name)
        for table in datasets.values()
    }
    if len(set(keys.values())) < 2:
        return []

    conflicts: list[MixedZoneConflict] = []
    for fltr in derive_metadata_scopes(dashboard, metadata)[
        "native_filter_configuration"
    ]:
        if not _is_time_filter(fltr):
            continue
        by_zone: dict[str, dict[int, Any]] = {}
        for chart_id in fltr.get("chartsInScope") or []:
            if (table := datasets.get(chart_id)) is not None:
                by_zone.setdefault(keys[table.id], {})[table.id] = table
        if len(by_zone) < 2:
            continue
        conflicts.append(
            MixedZoneConflict(
                filter_id=str(fltr.get("id")),
                zone_keys=frozenset(by_zone),
                filter_name=str(fltr.get("name") or fltr.get("id")),
                datasets_by_zone=tuple(
                    tuple(tables.values()) for tables in by_zone.values()
                ),
                dashboard_id=dashboard.id,
            )
        )
    return conflicts


def warn_for_new_mixed_zone_time_filters(
    before: list[MixedZoneConflict] | None, after: list[MixedZoneConflict] | None
) -> list[str]:
    """
    Record a warning for each conflict that ``conflicts_introduced`` finds.

    A fault here never fails the save.
    """
    try:
        introduced = conflicts_introduced(before, after)
        messages = [str(conflict.message) for conflict in introduced]
    except Exception:  # pylint: disable=broad-except
        logger.exception("Could not check a dashboard save for mixed time zones")
        return []

    for conflict, message in zip(introduced, messages, strict=True):
        logger.warning(
            "Mixed time zones in a saved dashboard filter: %s Dashboard id: %s, "
            "dataset ids: %s",
            message,
            conflict.dashboard_id,
            sorted(table.id for zone in conflict.datasets_by_zone for table in zone),
        )
        if has_app_context():
            if not hasattr(g, MIXED_ZONE_WARNINGS_KEY):
                setattr(g, MIXED_ZONE_WARNINGS_KEY, [])
            getattr(g, MIXED_ZONE_WARNINGS_KEY).append(message)
    return messages


def pop_mixed_zone_warnings() -> list[str]:
    """Take and clear the warnings recorded during this request."""
    if not has_app_context():
        return []
    warnings: list[str] = list(getattr(g, MIXED_ZONE_WARNINGS_KEY, []) or [])
    if hasattr(g, MIXED_ZONE_WARNINGS_KEY):
        delattr(g, MIXED_ZONE_WARNINGS_KEY)
    # Copying a dashboard writes its metadata twice.
    return list(dict.fromkeys(warnings))


def zones_behave_alike(first: str | None, second: str | None) -> bool:
    """Whether two zone names behave identically (never compares by name)."""
    return _behaviour_key(first) == _behaviour_key(second)


def find_time_filter_conflicts(
    dashboard: Dashboard,
) -> list[MixedZoneConflict] | None:
    """Conflicts in a saved dashboard, read from its stored ``json_metadata``."""
    raw = dashboard.json_metadata
    # Skips parsing the metadata of dashboards without a time filter.
    if not _is_enabled() or not raw or TIME_FILTER_TYPE not in raw:
        return []
    try:
        metadata = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(metadata, dict):
        return []
    return find_mixed_zone_time_filters(dashboard, metadata)


def conflicts_introduced(
    before: list[MixedZoneConflict] | None, after: list[MixedZoneConflict] | None
) -> list[MixedZoneConflict]:
    """
    Conflicts of filters that had none in ``before``, or that gained a zone. None
    when either check failed, because an old conflict could not be told from a new
    one. Removing a chart from a conflict, or adding one in a zone that is already
    part of it, reports nothing.
    """
    if before is None or after is None:
        return []
    known = {conflict.filter_id: conflict.zone_keys for conflict in before}
    return [
        conflict
        for conflict in after
        if conflict.zone_keys - known.get(conflict.filter_id, frozenset())
    ]
