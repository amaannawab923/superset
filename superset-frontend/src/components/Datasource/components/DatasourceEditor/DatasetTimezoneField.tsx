/**
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */
import { useMemo } from 'react';
import { t } from '@apache-superset/core/translation';
import { Alert } from '@apache-superset/core/components';
import { css, styled, useTheme } from '@apache-superset/core/theme';
import { Flex, InfoTooltip, Select } from '@superset-ui/core/components';
import {
  compareByOrder,
  getEffectiveTimezone,
  getInheritedTimezone,
  getTimezoneOptions,
  isDatasetTimezoneEnabled,
  isKnownZone,
  isOldZoneName,
  isTimezoneBucketingBackend,
  isUtcZone,
  matchesZoneQuery,
} from './datasetTimezone';

const Label = styled.div`
  ${({ theme }) => css`
    display: flex;
    align-items: center;
    gap: ${theme.sizeUnit}px;
    font-size: ${theme.fontSizeSM}px;
    color: ${theme.colorTextLabel};
  `}
`;

const Caption = styled.div`
  ${({ theme }) => css`
    font-size: ${theme.fontSizeSM}px;
    color: ${theme.colorTextLabel};
  `}
`;

/** The option that stores '', which the select would show as no selection. */
const NO_ZONE = 'none';

export interface DatasetTimezoneFieldProps {
  /** The zone set on the dataset, or '' when it has opted out of one. */
  timezone?: string;
  /** Backend name of the dataset's database. */
  backend?: string;
  offset?: number | string | null;
  onChange: (timezone: string | null) => void;
}

/**
 * Not `TimezoneSelector`, which picks a zone when none is set and replaces a zone
 * by another one with the same offsets.
 */
const DatasetTimezoneField = ({
  timezone,
  backend,
  offset,
  onChange,
}: DatasetTimezoneFieldProps) => {
  const theme = useTheme();
  const featureEnabled = isDatasetTimezoneEnabled();
  const engineSupported = isTimezoneBucketingBackend(backend);
  const inherited = getInheritedTimezone(backend);
  const effective = getEffectiveTimezone(timezone, backend);
  const isStoredZoneKnown = isKnownZone(timezone);
  const supersededOffset =
    featureEnabled && effective ? Number(offset) || 0 : 0;

  // Without a zone, an Hours offset still moves the times away from UTC.
  const notSet = Number(offset) ? t('Not set') : t('Not set (UTC)');

  const canOptOut = !!inherited || timezone === '';
  const options = useMemo(() => {
    const zones = getTimezoneOptions(timezone, {
      utcOnly: featureEnabled && !engineSupported,
    });
    return canOptOut
      ? [{ value: NO_ZONE, label: t('No time zone'), order: -1 }, ...zones]
      : zones;
  }, [timezone, canOptOut, featureEnabled, engineSupported]);

  return (
    <Flex
      vertical
      gap={theme?.sizeUnit ?? 4}
      data-test="dataset-timezone-field"
    >
      <Label>
        <span>{t('Time zone')}</span>
        <InfoTooltip
          tooltip={t(
            "IANA time zone used to bucket this dataset's time series and to interpret its time ranges. A zone chosen here belongs to this dataset, and choosing UTC overrides a non-UTC deployment default. Left unset, the dataset uses the deployment default time zone if one is configured, otherwise UTC moved by any Hours offset, regardless of the viewer's browser. Setting a zone also stops the legacy Hours offset from being applied.",
          )}
        />
      </Label>
      <Select
        ariaLabel={t('Time zone')}
        options={options}
        sortComparator={compareByOrder}
        filterOption={matchesZoneQuery}
        value={timezone === '' ? NO_ZONE : timezone}
        onChange={value => {
          const next =
            value === NO_ZONE ? '' : (value as string | undefined) || null;
          if (next !== (timezone ?? null)) onChange(next);
        }}
        placeholder={inherited ? t('Inherited: %s', inherited) : notSet}
        allowClear
        showSearch
        data-test="dataset-timezone-select"
      />
      {isStoredZoneKnown && (
        <Caption data-test="dataset-timezone-source">
          {inherited && inherited !== timezone
            ? t(
                'Set on this dataset. Overrides the deployment default (%s).',
                inherited,
              )
            : t('Set on this dataset.')}
        </Caption>
      )}
      {timezone === undefined && inherited && (
        <Caption data-test="dataset-timezone-source">
          {t(
            'Inherited from the deployment default (%s). Not stored on this dataset.',
            inherited,
          )}
        </Caption>
      )}
      {timezone && !isStoredZoneKnown && (
        <div>{t('"%s" is not a recognised IANA time zone.', timezone)}</div>
      )}
      {timezone && isStoredZoneKnown && isOldZoneName(timezone) && (
        <Alert
          type="warning"
          showIcon
          data-test="dataset-timezone-old-name"
          message={t('"%s" is an old name for this time zone.', timezone)}
          description={t(
            'Some databases do not know this name, so charts can fail. Pick the current name of the same zone.',
          )}
        />
      )}
      {!featureEnabled && isStoredZoneKnown && (
        <Alert
          type="info"
          showIcon
          data-test="dataset-timezone-feature-off"
          message={t('Bucketing by time zone is not enabled on this instance.')}
          description={t(
            'This zone still applies to time ranges and time labels, and replaces the Hours offset, but time grains such as day are bucketed in UTC.',
          )}
        />
      )}
      {featureEnabled &&
        !engineSupported &&
        effective &&
        !isUtcZone(effective) && (
          <Alert
            type="warning"
            showIcon
            data-test="dataset-timezone-engine-unsupported"
            message={t(
              "This dataset's database engine cannot bucket by time zone.",
            )}
            description={t(
              'Charts with a time grain fail while the time zone is %s, rather than being quietly bucketed in UTC. Choose UTC to use them.',
              effective,
            )}
          />
        )}
      {supersededOffset !== 0 && (
        <Alert
          type="info"
          showIcon
          data-test="dataset-timezone-offset-superseded"
          message={t(
            'The Hours offset of %s is no longer applied.',
            supersededOffset,
          )}
          description={
            isStoredZoneKnown
              ? t(
                  'A time zone set on the dataset replaces the offset. Clear the Hours offset below to retire it.',
                )
              : t(
                  'The deployment default time zone (%s) applies to this dataset and replaces the offset. Clear the Hours offset below to retire it.',
                  inherited,
                )
          }
        />
      )}
    </Flex>
  );
};

export default DatasetTimezoneField;
