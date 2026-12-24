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
import {
  compareByOrder,
  getTimezoneOptions,
  isKnownZone,
  isOldZoneName,
  isUtcZone,
  matchesZoneQuery,
} from '../datasetTimezone';

type IntlWithZones = typeof Intl & {
  supportedValuesOf: (key: string) => string[];
};

const setBrowserZones = (zones: string[]) =>
  jest.spyOn(Intl as IntlWithZones, 'supportedValuesOf').mockReturnValue(zones);

const values = (current?: string, config?: { utcOnly?: boolean }) =>
  getTimezoneOptions(current, config).map(({ value }) => value);

afterEach(() => {
  jest.restoreAllMocks();
});

test('old names that browsers list are offered under their current name', () => {
  setBrowserZones(['Asia/Calcutta', 'Europe/Kiev', 'Europe/Kyiv']);
  expect(values()).toEqual(['UTC', 'Europe/Kyiv', 'Asia/Kolkata']);
});

test('the real browser list offers no old name and no duplicate', () => {
  const offered = values();
  expect(offered.length).toBeGreaterThan(300);
  expect(offered.filter(isOldZoneName)).toEqual([]);
  expect(new Set(offered).size).toBe(offered.length);
});

test('a stored name that is not offered is still listed', () => {
  setBrowserZones(['Asia/Tokyo']);
  expect(values('US/Hawaii')).toEqual(['US/Hawaii', 'UTC', 'Asia/Tokyo']);
});

test('only UTC and the stored zone are offered when others cannot work', () => {
  expect(values(undefined, { utcOnly: true })).toEqual(['UTC']);
  expect(values('Asia/Tokyo', { utcOnly: true })).toEqual([
    'UTC',
    'Asia/Tokyo',
  ]);
});

test('labels show half and quarter hour offsets exactly', () => {
  // None of these zones has daylight saving time.
  setBrowserZones(['Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Eucla']);
  expect(getTimezoneOptions().map(({ label }) => label)).toEqual([
    '(UTC+00:00) UTC',
    '(UTC+05:30) Asia/Kolkata',
    '(UTC+05:45) Asia/Kathmandu',
    '(UTC+08:45) Australia/Eucla',
  ]);
});

test('options are ordered by offset, then name, with unknown zones last', () => {
  setBrowserZones([
    'Asia/Tokyo',
    'Asia/Seoul',
    'Pacific/Honolulu',
    'Asia/Kolkata',
    'America/Bogota',
  ]);
  const options = getTimezoneOptions('Mars/Olympus_Mons');
  const expected = [
    'Pacific/Honolulu',
    'America/Bogota',
    'UTC',
    'Asia/Kolkata',
    'Asia/Seoul',
    'Asia/Tokyo',
    'Mars/Olympus_Mons',
  ];
  expect(options.map(({ value }) => value)).toEqual(expected);
  expect(
    [...options]
      .reverse()
      .sort(compareByOrder)
      .map(({ value }) => value),
  ).toEqual(expected);
});

test('sorting and searching the options read no more offsets', () => {
  const options = getTimezoneOptions();
  const format = jest.spyOn(Intl, 'DateTimeFormat');
  [...options].sort(compareByOrder);
  options.filter(option => matchesZoneQuery('+5', option));
  expect(format).not.toHaveBeenCalled();
});

test.each([
  // Every label contains "UTC", so the label is not searched.
  ['UTC', ['UTC']],
  ['tokyo', ['Asia/Tokyo']],
  ['05:30', ['Asia/Kolkata']],
  ['+6', ['Asia/Dhaka']],
  ['-9', ['Pacific/Gambier']],
  ['+9', ['Asia/Tokyo']],
  ['9', ['Pacific/Gambier', 'Asia/Tokyo']],
  // Not the minutes of +05:30.
  ['30', []],
  ['nowhere', []],
  ['port moresby', ['Pacific/Port_Moresby']],
  ['UTC+05:30', ['Asia/Kolkata']],
  ['(UTC+05:30)', ['Asia/Kolkata']],
  ['GMT+6', ['Asia/Dhaka']],
  ['calcutta', ['Asia/Kolkata']],
])('searching %s', (query, expected) => {
  // None of these zones has daylight saving time.
  setBrowserZones([
    'Asia/Kolkata',
    'Asia/Dhaka',
    'Pacific/Gambier',
    'Pacific/Port_Moresby',
    'Asia/Tokyo',
  ]);
  expect(
    getTimezoneOptions()
      .filter(option => matchesZoneQuery(query, option))
      .map(({ value }) => value),
  ).toEqual(expected);
});

test.each([
  ['Asia/Kolkata', true],
  ['Asia/Calcutta', true],
  ['Etc/GMT+5', true],
  ['Mars/Olympus_Mons', false],
  // Browsers accept a bare offset, and the server does not.
  ['+05:00', false],
  ['asia/kolkata', false],
  ['', false],
  [undefined, false],
])('isKnownZone(%s) is %s', (zone, expected) => {
  expect(isKnownZone(zone)).toBe(expected);
});

test.each([
  ['US/Eastern', true],
  ['Asia/Calcutta', true],
  ['America/New_York', false],
  // Not offered, but not old either.
  ['Etc/UTC', false],
  ['Etc/GMT+5', false],
])('isOldZoneName(%s) is %s', (zone, expected) => {
  expect(isOldZoneName(zone)).toBe(expected);
});

test.each([
  ['UTC', true],
  ['Etc/UTC', true],
  ['Etc/GMT0', true],
  // At another offset for a part of the year, or in the past.
  ['Africa/Sao_Tome', false],
  ['Etc/GMT+5', false],
  ['Europe/London', false],
  ['Asia/Tokyo', false],
])('isUtcZone(%s) is %s', (zone, expected) => {
  expect(isUtcZone(zone)).toBe(expected);
});
