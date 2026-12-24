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
"""Reports row-level security rules that a dataset time zone change affects."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from flask_babel import gettext as _

from superset.dashboards.timezone_guard import zone_label, zones_behave_alike
from superset.utils.core import get_user_id

if TYPE_CHECKING:
    from superset.connectors.sqla.models import SqlaTable

logger = logging.getLogger(__name__)

#: The only Jinja macro whose expansion depends on the dataset's time zone.
RLS_ZONE_SENSITIVE_MACRO = "get_time_filter"


def report_moved_rls_boundary(dataset: SqlaTable, old_zone: str | None) -> str | None:
    """
    Log, and return as a warning, that a zone change moves the boundary of a rule.

    Call this after every write that can change the zone. ``get_time_filter`` in a
    rule resolves in the dataset's zone, and whoever edits the dataset need not own
    the rule. The warning names the rules only to a caller who may read them. The
    log line always has them, for auditing. A fault here never fails the write.

    :param old_zone: the zone in effect before the write
    """
    # pylint: disable=import-outside-toplevel
    from superset import security_manager

    try:
        new_zone = dataset.temporal_semantics.zone_name
        if zones_behave_alike(old_zone, new_zone):
            return None
        names = sorted(
            rule.name
            for rule in getattr(dataset, "row_level_security_filters", None) or []
            if rule.clause and RLS_ZONE_SENSITIVE_MACRO in rule.clause
        )
        if not names:
            return None
        logger.warning(
            "Dataset %s (id %s) zone %r -> %r moves RLS boundaries for rules %s "
            "(changed by user id %s)",
            dataset.table_name,
            dataset.id,
            old_zone,
            new_zone,
            names,
            get_user_id(),
        )
        try:
            may_read_rules = security_manager.can_access(
                "can_read", "Row Level Security"
            )
        except Exception:  # pylint: disable=broad-except
            may_read_rules = False
        warning = _(
            'Dataset "%(dataset)s" (id %(dataset_id)s) changed time zone from '
            "%(old)s to %(new)s. This moves the time window of row-level security "
            "rules that use %(macro)s. Ask the owner of the rules to check them.",
            dataset=dataset.table_name,
            dataset_id=dataset.id,
            old=zone_label(old_zone),
            new=zone_label(new_zone),
            macro=RLS_ZONE_SENSITIVE_MACRO,
        )
        affected = (
            _("Affected rules: %(names)s.", names=", ".join(names))
            if may_read_rules
            else _("Number of affected rules: %(count)s.", count=len(names))
        )
        return f"{warning} {affected}"
    except Exception:  # pylint: disable=broad-except
        logger.exception("Could not inspect RLS rules for a time zone change")
        return None
