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

/** Which zones the editor accepts and warns about, and where it stores them. */
import fetchMock from 'fetch-mock';
import { FeatureFlag } from '@superset-ui/core';
import {
  screen,
  userEvent,
  waitFor,
  within,
} from 'spec/helpers/testing-library';
import getBootstrapData from 'src/utils/getBootstrapData';
import {
  createProps,
  DATASOURCE_ENDPOINT,
  setupDatasourceEditorMocks,
  cleanupAsyncOperations,
  fastRender,
  dismissDatasourceWarning,
  type DatasourceEditorProps,
} from './DatasourceEditor.test.utils';

jest.mock('src/utils/getBootstrapData', () => {
  const actual = jest.requireActual('src/utils/getBootstrapData');
  return { __esModule: true, ...actual, default: jest.fn(actual.default) };
});

const actualBootstrap = jest.requireActual('src/utils/getBootstrapData')
  .default as typeof getBootstrapData;

const originalFlags = window.featureFlags;

const setBootstrap = (conf: Record<string, unknown> = {}) => {
  const base = actualBootstrap();
  (getBootstrapData as jest.Mock).mockReturnValue({
    ...base,
    common: {
      ...base.common,
      conf: { ...base.common?.conf, DATASET_TIMEZONE_DEFAULT: null, ...conf },
    },
  });
};

beforeEach(() => {
  window.featureFlags = { [FeatureFlag.DatasetTimezoneSqlBucketing]: true };
  fetchMock.get(DATASOURCE_ENDPOINT, [], { name: DATASOURCE_ENDPOINT });
  setupDatasourceEditorMocks();
  setBootstrap();
});

afterEach(async () => {
  await cleanupAsyncOperations();
  fetchMock.clearHistory().removeRoutes();
  (getBootstrapData as jest.Mock).mockImplementation(actualBootstrap);
  window.featureFlags = originalFlags;
});

const openSettingsTab = async (
  overrides: Partial<DatasourceEditorProps['datasource']> & {
    database?: { id: number; name: string; backend: string };
  } = {},
) => {
  const props = createProps();
  Object.assign(props.datasource, { extra: '{}' }, overrides);
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  await screen.findByText('Cache timeout');
  return props;
};

const openTimezoneField = async (extra: string) => ({
  props: await openSettingsTab({ extra }),
  settings: await screen.findByTestId('dataset-timezone-field'),
});

const database = (backend: string) => ({ id: 1, name: 'main', backend });

const lastDatasource = (
  props: Awaited<ReturnType<typeof openTimezoneField>>['props'],
) => {
  const { calls } = props.onChange.mock;
  return calls[calls.length - 1][0];
};

const zoneCombobox = (settings: HTMLElement) =>
  within(settings).getByRole('combobox', { name: 'Time zone' });

const WARNING = /is not a recognised IANA time zone/;

test('a stored name that browsers do not list is not flagged', async () => {
  // Browsers may list only the old name, Asia/Calcutta.
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Asia/Kolkata' }),
  );
  expect(within(settings).queryByText(WARNING)).not.toBeInTheDocument();
  expect(
    within(settings).queryByTestId('dataset-timezone-old-name'),
  ).not.toBeInTheDocument();
});

test('a name that is not a time zone is flagged', async () => {
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Mars/Olympus_Mons' }),
  );
  expect(within(settings).getByText(WARNING)).toBeInTheDocument();
});

test('an old name still displays, with a warning', async () => {
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'US/Eastern' }),
  );
  expect(
    within(settings).getByText(/\(UTC[+-]\d{2}:\d{2}\) US\/Eastern$/),
  ).toBeInTheDocument();
  expect(within(settings).queryByText(WARNING)).not.toBeInTheDocument();
  expect(
    within(settings).getByTestId('dataset-timezone-old-name'),
  ).toBeInTheDocument();
});

test('searching in the picker narrows the list', async () => {
  const { settings } = await openTimezoneField('{}');
  await userEvent.click(zoneCombobox(settings));
  await userEvent.type(zoneCombobox(settings), 'Kolkata');
  const list = await screen.findByRole('listbox');
  await waitFor(() =>
    expect(within(list).getAllByRole('option')).toHaveLength(1),
  );
  expect(screen.getByTitle('(UTC+05:30) Asia/Kolkata')).toBeInTheDocument();
});

test('a database that cannot group by zone is not offered the field', async () => {
  setBootstrap({ DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'] });
  await openSettingsTab({ database: database('sqlite'), offset: 0 });
  expect(
    screen.queryByTestId('dataset-timezone-field'),
  ).not.toBeInTheDocument();
  // The offset is the only way to shift time here.
  expect(screen.getByText('Hours offset')).toBeInTheDocument();
});

test('without the time zone field, the offset hint does not refer to it', async () => {
  setBootstrap({ DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'] });
  await openSettingsTab({ database: database('sqlite'), offset: 5 });
  expect(screen.getByText('Hours offset')).toBeInTheDocument();
  expect(screen.queryByTestId('offset-legacy-hint')).not.toBeInTheDocument();
});

test('a database that can group by zone is offered the field', async () => {
  setBootstrap({ DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'] });
  await openSettingsTab({ database: database('postgresql') });
  expect(screen.getByTestId('dataset-timezone-field')).toBeInTheDocument();
  expect(
    screen.queryByTestId('dataset-timezone-engine-unsupported'),
  ).not.toBeInTheDocument();
});

test('the field is offered when the server does not say what is supported', async () => {
  setBootstrap({});
  await openSettingsTab({ database: database('sqlite') });
  expect(screen.getByTestId('dataset-timezone-field')).toBeInTheDocument();
});

test('the field is not offered when no database is supported', async () => {
  setBootstrap({ DATASET_TIMEZONE_BUCKETING_BACKENDS: [] });
  await openSettingsTab({ database: database('sqlite') });
  expect(
    screen.queryByTestId('dataset-timezone-field'),
  ).not.toBeInTheDocument();
});

test('an unsupported database with a stored zone shows it, and why it fails', async () => {
  // Hiding it would leave no way to clear a zone that makes charts fail.
  setBootstrap({ DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'] });
  await openSettingsTab({
    database: database('sqlite'),
    timezone: 'Asia/Kolkata',
  });
  expect(
    screen.getByTestId('dataset-timezone-engine-unsupported'),
  ).toHaveTextContent('Asia/Kolkata');
});

test('the field stays after its stored zone is cleared', async () => {
  window.featureFlags = {};
  const props = await openSettingsTab({ timezone: 'Asia/Tokyo' });
  const settings = screen.getByTestId('dataset-timezone-field');
  await userEvent.click(within(settings).getByLabelText('close-circle'));
  await waitFor(() => expect(lastDatasource(props).timezone).toBeNull());
  expect(screen.getByTestId('dataset-timezone-field')).toBeInTheDocument();
});

test('a default has no effect on an unsupported database', async () => {
  setBootstrap({
    DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'],
    DATASET_TIMEZONE_DEFAULT: 'Europe/London',
  });
  await openSettingsTab({ database: database('sqlite'), offset: 5 });
  expect(
    screen.queryByTestId('dataset-timezone-field'),
  ).not.toBeInTheDocument();
  expect(screen.getByText('Hours offset')).toBeInTheDocument();
  expect(screen.queryByTestId('offset-ignored-hint')).not.toBeInTheDocument();
});

test('a zone on an unsupported database can be replaced by UTC', async () => {
  setBootstrap({
    DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'],
    DATASET_TIMEZONE_DEFAULT: 'Europe/London',
  });
  const props = await openSettingsTab({
    database: database('sqlite'),
    timezone: 'Asia/Tokyo',
  });
  const settings = screen.getByTestId('dataset-timezone-field');
  // The default does not apply here, so there is nothing to override.
  expect(
    within(settings).getByTestId('dataset-timezone-source'),
  ).toHaveTextContent(/^Set on this dataset\.$/);

  await userEvent.click(zoneCombobox(settings));
  await userEvent.click(await screen.findByTitle('(UTC+00:00) UTC'));

  await waitFor(() => expect(lastDatasource(props).timezone).toBe('UTC'));
  // UTC works on every database.
  expect(
    screen.queryByTestId('dataset-timezone-engine-unsupported'),
  ).not.toBeInTheDocument();
});

test('a UTC default does not bring the field to an unsupported database', async () => {
  setBootstrap({
    DATASET_TIMEZONE_BUCKETING_BACKENDS: ['postgresql'],
    DATASET_TIMEZONE_DEFAULT: 'Etc/UTC',
  });
  await openSettingsTab({ database: database('sqlite') });
  expect(
    screen.queryByTestId('dataset-timezone-field'),
  ).not.toBeInTheDocument();
});

// A zone set before the column existed is in `extra`, and editing moves it.

test('a legacy extra.timezone dataset still displays its zone', async () => {
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Asia/Kolkata' }),
  );
  expect(
    within(settings).getByText(/\(UTC\+05:30\) Asia\/Kolkata$/),
  ).toBeInTheDocument();
  expect(
    within(settings).getByTestId('dataset-timezone-source'),
  ).toHaveTextContent('Set on this dataset.');
});

test('the column wins over a stale legacy value', async () => {
  const props = createProps();
  props.datasource.extra = JSON.stringify({ timezone: 'Asia/Kolkata' });
  props.datasource.timezone = 'Europe/London';
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  const settings = await screen.findByTestId('dataset-timezone-field');
  expect(
    within(settings).getByText(/\(UTC[+-]\d{2}:\d{2}\) Europe\/London$/),
  ).toBeInTheDocument();
});

test('editing a legacy dataset moves the value off extra', async () => {
  const { props, settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Asia/Kolkata', keep: 'me' }),
  );
  const combo = within(settings).getByRole('combobox', { name: 'Time zone' });
  await userEvent.click(combo);
  await userEvent.type(combo, 'London');
  await userEvent.click(await screen.findByTitle(/\) Europe\/London$/));

  await waitFor(() => {
    const datasource = lastDatasource(props);
    expect(datasource.timezone).toEqual('Europe/London');
    // The legacy key is gone -- otherwise clearing the field later would
    // fall back to it and silently resurrect the old zone.
    expect(JSON.parse(datasource.extra ?? '{}')).toEqual({ keep: 'me' });
  });
});

test('clearing the field really clears it, legacy key included', async () => {
  const { props, settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Asia/Kolkata' }),
  );
  const field = within(settings)
    .getByRole('combobox', { name: 'Time zone' })
    .closest('.ant-select') as HTMLElement;
  await userEvent.click(within(field).getByLabelText('close-circle'));
  await waitFor(() => {
    const datasource = lastDatasource(props);
    expect(datasource.timezone).toBeNull();
    expect(JSON.parse(datasource.extra ?? '{}')).toEqual({});
  });
});
