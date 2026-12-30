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
import { DateWithFormatter, getTimeFormatter } from '@superset-ui/core';

const formatter = getTimeFormatter('%H:%M:%S');

test('formats a parseable timestamp with the configured formatter', () => {
  const value = new DateWithFormatter('2017-02-14T11:22:33Z', { formatter });
  expect(String(value)).toBe('11:22:33');
});

test('renders the original value when it is not a parseable timestamp', () => {
  // Duration columns hold values like these. They produce an Invalid Date,
  // which used to be formatted and rendered as "NaN:NaN:NaN".
  ['00:01:54', '0 days 00:01:54'].forEach(input => {
    const value = new DateWithFormatter(input, { formatter });
    expect(Number.isNaN(value.getTime())).toBe(true);
    expect(String(value)).toBe(input);
  });
});

test('retains the original input when the formatter is String', () => {
  const value = new DateWithFormatter('00:01:54');
  expect(String(value)).toBe('00:01:54');
});

test('shows an instant on the clock of a time zone, with an offset if the hour repeats', () => {
  const dates = [4, 5, 6, 7].map(hour =>
    DateWithFormatter.fromInstant(
      Date.UTC(2026, 10, 1, hour),
      'America/New_York',
      formatter,
    ),
  );
  expect(dates.map(String)).toEqual([
    '00:00:00',
    '01:00:00 -04:00',
    '01:00:00 -05:00',
    '02:00:00',
  ]);
  // The value stays the wall clock time, so a filter by either pass matches both.
  expect(dates.map(date => date.getUTCHours())).toEqual([0, 1, 1, 2]);
  expect(dates[1].input).toBe(dates[2].input);
});
