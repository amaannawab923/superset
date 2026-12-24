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
import { FeatureFlag, isFeatureEnabled } from '@superset-ui/core';
import getBootstrapData from 'src/utils/getBootstrapData';

export type TimezoneOption = {
  value: string;
  label: string;
  /** UTC offset in minutes, or null for a zone the browser does not know. */
  offset: number | null;
  /** Position in the list. */
  order: number;
};

/**
 * Current IANA names of the zones that browsers list under an old name. Some
 * databases know only the current name, and others know both.
 */
const CURRENT_ZONE_NAMES: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

const OLD_ZONE_GROUPS = /^(US|Canada|Mexico|Brazil|Chile)\//;

/**
 * Whether the name is an old alias, which some databases do not ship. Covers the
 * common ones, for a hint only: the picker offers no old name.
 */
export const isOldZoneName = (zone: string): boolean =>
  zone in CURRENT_ZONE_NAMES || OLD_ZONE_GROUPS.test(zone);

/**
 * Whether the database can bucket in a time zone. Reads as supported when the
 * backend or the list is missing, because the server checks it on save.
 */
export const isTimezoneBucketingBackend = (backend?: string): boolean => {
  const supported: unknown =
    getBootstrapData().common?.conf?.DATASET_TIMEZONE_BUCKETING_BACKENDS;
  if (!backend || !Array.isArray(supported)) return true;
  return supported.includes(backend);
};

/** UTC offset of a zone in minutes. Null for an unknown name. */
const getZoneOffsetMinutes = (zone: string): number | null => {
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'longOffset',
    })
      .formatToParts(new Date())
      .find(part => part.type === 'timeZoneName')?.value;
    if (!formatted) return null;
    if (formatted === 'GMT') return 0;
    const match = /^GMT([+-])(\d{1,2}):(\d{2})$/.exec(formatted);
    if (!match) return null;
    const sign = match[1] === '-' ? -1 : 1;
    return sign * (Number(match[2]) * 60 + Number(match[3]));
  } catch {
    return null;
  }
};

const formatOffset = (minutes: number): string => {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
};

/**
 * Whether a name is a time zone. Browsers also accept offsets such as "+05:00"
 * and any letter case, which the server does not.
 */
export const isKnownZone = (zone?: string | null): zone is string =>
  !!zone && /^[A-Z]/.test(zone) && getZoneOffsetMinutes(zone) !== null;

/**
 * Whether the name is UTC, which every database can group by. A zone at +00:00
 * today, such as Africa/Abidjan, does not count. The server has the same list.
 */
export const isUtcZone = (zone: string): boolean =>
  /^(Etc\/)?(GMT([+-]?0)?|Greenwich|UCT|UTC|Universal|Zulu)$/.test(zone);

const getZoneNames = (): string[] => {
  const supported =
    (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf?.('timeZone') ?? [];
  return ['UTC', ...supported.map(name => CURRENT_ZONE_NAMES[name] ?? name)];
};

/**
 * Picker options, ordered by offset and then name. Zones without a known offset
 * come last. `current` is included even when it is not offered.
 *
 * Reading an offset is slow, so each one is read once and kept on the option.
 */
export const getTimezoneOptions = (
  current?: string,
  { utcOnly = false }: { utcOnly?: boolean } = {},
): TimezoneOption[] => {
  const names = new Set(utcOnly ? ['UTC'] : getZoneNames());
  if (current) names.add(current);
  return [...names]
    .map(value => ({ value, offset: getZoneOffsetMinutes(value) }))
    .sort(
      (a, b) =>
        (a.offset ?? Infinity) - (b.offset ?? Infinity) ||
        a.value.localeCompare(b.value),
    )
    .map(({ value, offset }, order) => ({
      value,
      offset,
      order,
      label: offset === null ? value : `(${formatOffset(offset)}) ${value}`,
    }));
};

/** Keep the order of `getTimezoneOptions` while the list is searched. */
export const compareByOrder = (
  a: { value?: unknown; order?: number },
  b: { value?: unknown; order?: number },
): number => (a.order ?? 0) - (b.order ?? 0);

const OLD_NAMES_BY_ZONE = Object.entries(CURRENT_ZONE_NAMES).reduce<
  Record<string, string>
>(
  (names, [old, current]) => ({
    ...names,
    [current]: `${names[current] ?? ''} ${old}`,
  }),
  {},
);

const toWords = (text: string): string =>
  text.toLowerCase().replaceAll('_', ' ');

/**
 * Match a zone by its name, with spaces or underscores, by an old name, or by an
 * offset written like "+6", "5:30" or "UTC-08:00".
 */
export const matchesZoneQuery = (
  query: string,
  option?: Partial<TimezoneOption>,
): boolean => {
  const needle = toWords(query.trim());
  if (!needle) return true;
  const zone = option?.value ?? '';
  if (toWords(`${zone} ${OLD_NAMES_BY_ZONE[zone] ?? ''}`).includes(needle)) {
    return true;
  }

  const shaped =
    /^(?:(?:utc|gmt)(?=[+-]))?([+-]?)(\d{1,2})(?::?(\d{2}))?$/.exec(
      needle.replace(/[()]/g, ''),
    );
  const offset = option?.offset ?? null;
  if (!shaped || offset === null) return false;

  const [, sign, hours, minutes] = shaped;
  const padded = `${sign}${hours.padStart(2, '0')}${minutes ?? ''}`;
  // "UTC+05:30" -> "+0530"
  const actual = formatOffset(offset).slice(3).replace(':', '');
  return sign ? actual.startsWith(padded) : actual.slice(1).startsWith(padded);
};

const getExtraTimezone = (
  extra: Record<string, unknown> | null | undefined,
): string | undefined =>
  typeof extra?.timezone === 'string' && extra.timezone.trim()
    ? extra.timezone
    : undefined;

export const isDatasetTimezoneEnabled = (): boolean =>
  isFeatureEnabled(FeatureFlag.DatasetTimezoneSqlBucketing);

/**
 * The deployment default zone. It has no effect while the feature is off, or on a
 * database that cannot group by it.
 */
export const getInheritedTimezone = (backend?: string): string | undefined => {
  if (!isDatasetTimezoneEnabled()) return undefined;
  const configured: unknown =
    getBootstrapData().common?.conf?.DATASET_TIMEZONE_DEFAULT;
  const zone = typeof configured === 'string' ? configured.trim() : '';
  return zone && (isUtcZone(zone) || isTimezoneBucketingBackend(backend))
    ? zone
    : undefined;
};

/** The zone set on a dataset, or '' for none. Older datasets keep it in `extra`. */
export const getDatasetTimezone = (
  timezone: string | null | undefined,
  extra: Record<string, unknown> | null | undefined,
): string | undefined => timezone ?? getExtraTimezone(extra);

/** The zone that applies. Only a dataset that stores nothing inherits one. */
export const getEffectiveTimezone = (
  stored?: string,
  backend?: string,
): string | undefined => {
  if (stored === undefined) return getInheritedTimezone(backend);
  return isKnownZone(stored) ? stored : undefined;
};

/**
 * Whether the editor offers the time zone field. A zone that was stored when the
 * editor opened keeps it visible, so that it can be cleared or replaced.
 */
export const isTimezoneFieldShown = (
  stored: string | undefined,
  backend: string | undefined,
): boolean =>
  stored !== undefined ||
  (isDatasetTimezoneEnabled() && isTimezoneBucketingBackend(backend));
