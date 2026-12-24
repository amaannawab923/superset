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
import getBootstrapData from 'src/utils/getBootstrapData';
import {
  createProps,
  DATASOURCE_ENDPOINT,
  setupDatasourceEditorMocks,
  cleanupAsyncOperations,
  fastRender,
  dismissDatasourceWarning,
} from './DatasourceEditor.test.utils';

jest.mock('src/utils/getBootstrapData', () => {
  const actual = jest.requireActual('src/utils/getBootstrapData');
  return { __esModule: true, ...actual, default: jest.fn(actual.default) };
});

const actualBootstrap = jest.requireActual('src/utils/getBootstrapData')
  .default as typeof getBootstrapData;

const originalFlags = window.featureFlags;

const setDeployment = (
  zone: string | null,
  { flag = true }: { flag?: boolean } = {},
) => {
  // The flag is read through the typed registry (isFeatureEnabled), which
  // reads window.featureFlags -- not as a raw string off the bootstrap conf.
  window.featureFlags = { [FeatureFlag.DatasetTimezoneSqlBucketing]: flag };
  const base = actualBootstrap();
  (getBootstrapData as jest.Mock).mockReturnValue({
    ...base,
    common: {
      ...base.common,
      conf: { ...base.common?.conf, DATASET_TIMEZONE_DEFAULT: zone },
    },
  });
};

beforeEach(() => {
  fetchMock.get(DATASOURCE_ENDPOINT, [], { name: DATASOURCE_ENDPOINT });
  setupDatasourceEditorMocks();
});

afterEach(async () => {
  await cleanupAsyncOperations();
  fetchMock.clearHistory().removeRoutes();
  (getBootstrapData as jest.Mock).mockImplementation(actualBootstrap);
  window.featureFlags = originalFlags;
});

const openTimezoneField = async (extra?: string, offset = 0) => {
  const props = createProps();
  props.datasource.offset = offset;
  props.datasource.extra = extra;
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  return {
    props,
    settings: await screen.findByTestId('dataset-timezone-field'),
  };
};

const lastExtra = (
  props: Awaited<ReturnType<typeof openTimezoneField>>['props'],
) => {
  const { calls } = props.onChange.mock;
  return JSON.parse(calls[calls.length - 1][0].extra ?? '{}');
};

const lastDatasource = (
  props: Awaited<ReturnType<typeof openTimezoneField>>['props'],
) => {
  const { calls } = props.onChange.mock;
  return calls[calls.length - 1][0];
};

test('no default and no zone: Not set (UTC), no source caption', async () => {
  setDeployment(null);
  const { settings } = await openTimezoneField(JSON.stringify({}));
  expect(within(settings).getByText('Not set (UTC)')).toBeInTheDocument();
  expect(
    within(settings).queryByTestId('dataset-timezone-source'),
  ).not.toBeInTheDocument();
});

test('default configured and no zone: shows Inherited, not a stored value', async () => {
  setDeployment('America/New_York');
  const { settings } = await openTimezoneField(JSON.stringify({}));
  expect(
    within(settings).getByText('Inherited: America/New_York'),
  ).toBeInTheDocument();
  expect(within(settings).queryByText('Not set (UTC)')).not.toBeInTheDocument();
  expect(
    within(settings).getByTestId('dataset-timezone-source'),
  ).toHaveTextContent(
    'Inherited from the deployment default (America/New_York). Not stored on this dataset.',
  );
  // Placeholder, not a selected value.
  expect(
    within(settings).queryByTitle(/America\/New_York$/),
  ).not.toBeInTheDocument();
});

test('feature flag off and no zone stored: the field is not offered at all', async () => {
  setDeployment('America/New_York', { flag: false });
  const props = createProps();
  props.datasource.extra = JSON.stringify({});
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  // The legacy control is the anchor that proves we are on the tab.
  expect(await screen.findByText('Hours offset')).toBeInTheDocument();
  expect(
    screen.queryByTestId('dataset-timezone-field'),
  ).not.toBeInTheDocument();
});

test('feature flag off but a zone IS stored: shown, with why it does nothing', async () => {
  // Hiding it would leave no way to clear a zone that still has an effect.
  setDeployment(null, { flag: false });
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Europe/London' }),
  );
  expect(
    within(settings).getByTestId('dataset-timezone-feature-off'),
  ).toBeInTheDocument();
});

test('explicit zone is shown as the dataset own value', async () => {
  setDeployment('America/New_York');
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Europe/London' }),
  );
  expect(
    within(settings).getByText(/\(UTC[+-]\d{2}:\d{2}\) Europe\/London$/),
  ).toBeInTheDocument();
  expect(
    within(settings).getByTestId('dataset-timezone-source'),
  ).toHaveTextContent(
    'Set on this dataset. Overrides the deployment default (America/New_York).',
  );
});

test('explicit UTC reads as an explicit choice against a non-UTC default', async () => {
  setDeployment('America/New_York');
  const { settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'UTC' }),
  );
  // Anchored, because every label contains "UTC".
  expect(within(settings).getByText(/\(UTC\+00:00\) UTC$/)).toBeInTheDocument();
  expect(
    within(settings).queryByText(/Inherited:|Not set/),
  ).not.toBeInTheDocument();
  expect(
    within(settings).getByTestId('dataset-timezone-source'),
  ).toHaveTextContent(
    'Set on this dataset. Overrides the deployment default (America/New_York).',
  );
});

test('choosing UTC writes the timezone column over an inherited default', async () => {
  setDeployment('America/New_York');
  const { props, settings } = await openTimezoneField(JSON.stringify({}));
  const combo = within(settings).getByRole('combobox', { name: 'Time zone' });
  await userEvent.click(combo);
  await userEvent.type(combo, 'UTC');
  // Anchored, because every label contains "UTC".
  await userEvent.click(await screen.findByTitle(/\) UTC$/));
  await waitFor(() => expect(lastDatasource(props).timezone).toEqual('UTC'));
  // Explicit UTC is a real choice, stored on the column -- not left in `extra`.
  expect(lastExtra(props)).toEqual({});
});

test('a dataset can opt out of the inherited default', async () => {
  setDeployment('America/New_York');
  const { props, settings } = await openTimezoneField(JSON.stringify({}), 5);
  await userEvent.click(
    within(settings).getByRole('combobox', { name: 'Time zone' }),
  );
  await userEvent.click(await screen.findByTitle('No time zone'));
  await waitFor(() => expect(lastDatasource(props).timezone).toBe(''));
  expect(
    within(settings).queryByTestId('dataset-timezone-source'),
  ).not.toBeInTheDocument();
  // Without a zone the offset applies again.
  expect(screen.queryByTestId('offset-ignored-hint')).not.toBeInTheDocument();
});

test('clearing an explicit zone removes the key and returns to inherited', async () => {
  setDeployment('America/New_York');
  const { props, settings } = await openTimezoneField(
    JSON.stringify({ timezone: 'Europe/London', warning_markdown: 'Note' }),
  );
  const field = within(settings)
    .getByRole('combobox', { name: 'Time zone' })
    .closest('.ant-select') as HTMLElement;
  await userEvent.click(within(field).getByLabelText('close-circle'));
  await waitFor(() => {
    const extra = lastExtra(props);
    expect(extra).toEqual({ warning_markdown: 'Note' });
    expect('timezone' in extra).toBe(false);
  });
});

test.each([
  ['an explicit zone', { timezone: 'Europe/London' }],
  ['an inherited one', {}],
])('the Hours offset is marked ignored under %s', async (_, extra) => {
  setDeployment('America/New_York');
  await openTimezoneField(JSON.stringify(extra), 5);
  expect(await screen.findByTestId('offset-ignored-hint')).toBeInTheDocument();
});
