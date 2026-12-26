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
import fetchMock from 'fetch-mock';
import { FeatureFlag } from '@superset-ui/core';
import {
  screen,
  userEvent,
  waitFor,
  within,
} from 'spec/helpers/testing-library';
import {
  createProps,
  DATASOURCE_ENDPOINT,
  setupDatasourceEditorMocks,
  cleanupAsyncOperations,
  fastRender,
  dismissDatasourceWarning,
} from './DatasourceEditor.test.utils';

const originalFlags = window.featureFlags;

beforeEach(() => {
  window.featureFlags = { [FeatureFlag.DatasetTimezoneSqlBucketing]: true };
  fetchMock.get(DATASOURCE_ENDPOINT, [], { name: DATASOURCE_ENDPOINT });
  setupDatasourceEditorMocks();
});

afterEach(async () => {
  await cleanupAsyncOperations();
  fetchMock.clearHistory().removeRoutes();
  window.featureFlags = originalFlags;
});

const openTimezoneField = async (extra?: string, offset?: number) => {
  const props = createProps();
  if (offset) props.datasource.offset = offset;
  props.datasource.extra = extra;
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  return {
    props,
    settings: await screen.findByTestId('dataset-timezone-field'),
  };
};

test('shows Not set (UTC) when extra has no timezone', async () => {
  const { settings } = await openTimezoneField(JSON.stringify({}));
  expect(within(settings).getByText('Not set (UTC)')).toBeInTheDocument();
});

test('does not claim UTC when an Hours offset moves the times', async () => {
  const { settings } = await openTimezoneField(JSON.stringify({}), 9);
  expect(within(settings).getByText('Not set')).toBeInTheDocument();
});

test('reflects a timezone already written in the Extra JSON', async () => {
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'America/Toronto' }),
  );
  // Options and the selected value are labelled "(UTC-05:00) America/Toronto".
  expect(
    within(settings).getByText(/\(UTC[+-]\d{2}:\d{2}\) America\/Toronto$/),
  ).toBeInTheDocument();
});

test('writes the timezone column and leaves other extra keys alone', async () => {
  const { props, settings } = await openTimezoneField(
    JSON.stringify({ warning_markdown: 'Note' }),
  );
  await userEvent.click(
    within(settings).getByRole('combobox', { name: 'Time zone' }),
  );
  await userEvent.type(
    within(settings).getByRole('combobox', { name: 'Time zone' }),
    'America/Toronto',
  );
  await userEvent.click(await screen.findByTitle(/\) America\/Toronto$/));
  await waitFor(() => {
    const { calls } = props.onChange.mock;
    const [datasource] = calls[calls.length - 1];
    // The zone goes on the column, not into the free-form JSON...
    expect(datasource.timezone).toEqual('America/Toronto');
    // ...and the rest of `extra` is carried through untouched.
    expect(JSON.parse(datasource.extra ?? '')).toEqual({
      warning_markdown: 'Note',
    });
  });
});
