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

/**
 * "Hours offset" is the legacy control the Time zone field replaces. Two
 * controls that both shift time invite the question of which one wins, so the
 * legacy one is hidden once dataset time zones are enabled.
 *
 * It must NOT be hidden while it still holds a non-zero value: an offset keeps
 * shifting the time column whenever no zone resolves (none on the dataset and
 * no deployment default), so hiding a stored one would leave an invisible
 * shift with no way to see or clear it.
 */
import fetchMock from 'fetch-mock';
import { FeatureFlag } from '@superset-ui/core';
import { screen, userEvent, waitFor } from 'spec/helpers/testing-library';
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

const setBootstrap = (
  flag: boolean,
  deploymentDefault: string | null = null,
) => {
  window.featureFlags = { [FeatureFlag.DatasetTimezoneSqlBucketing]: flag };
  const base = actualBootstrap();
  (getBootstrapData as jest.Mock).mockReturnValue({
    ...base,
    common: {
      ...base.common,
      conf: {
        ...base.common?.conf,
        DATASET_TIMEZONE_DEFAULT: deploymentDefault,
      },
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

const openSettings = async (offset: number, extra = '{}') => {
  const props = createProps();
  props.datasource.extra = extra;
  props.datasource.offset = offset;
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  // "Cache timeout" is the anchor: it is unconditional in the Advanced
  // fieldset, where both controls under test live. The Time zone field used
  // to serve as the anchor, but it is now itself conditional -- which is the
  // behaviour half these tests exist to pin down.
  await screen.findByText('Cache timeout');
  return props;
};

test('feature on and offset is 0: the legacy field is gone', async () => {
  setBootstrap(true, 'America/New_York');
  await openSettings(0);
  expect(screen.queryByLabelText('Hours offset')).not.toBeInTheDocument();
  expect(screen.queryByText('Hours offset')).not.toBeInTheDocument();
});

test('feature on but a non-zero offset is stored: it stays, marked legacy', async () => {
  // No zone anywhere, so this offset is still shifting the column.
  setBootstrap(true, null);
  await openSettings(5);
  expect(screen.getByText('Hours offset')).toBeInTheDocument();
  expect(screen.getByTestId('offset-legacy-hint')).toBeInTheDocument();
});

test('a non-zero offset under an applying zone reads as ignored, not legacy', async () => {
  setBootstrap(true, 'America/New_York');
  await openSettings(5);
  expect(screen.getByText('Hours offset')).toBeInTheDocument();
  expect(screen.getByTestId('offset-ignored-hint')).toBeInTheDocument();
  expect(screen.queryByTestId('offset-legacy-hint')).not.toBeInTheDocument();
});

test('feature off: the legacy field stays, since nothing else shifts time', async () => {
  setBootstrap(false, 'America/New_York');
  await openSettings(0);
  expect(screen.getByText('Hours offset')).toBeInTheDocument();
  expect(screen.queryByTestId('offset-ignored-hint')).not.toBeInTheDocument();
  expect(screen.queryByTestId('offset-legacy-hint')).not.toBeInTheDocument();
  // ...and the control that supersedes it is not offered, so an operator
  // cannot set a zone that silently cancels this offset while the backend
  // puts no bucketing in its place.
  expect(
    screen.queryByTestId('dataset-timezone-field'),
  ).not.toBeInTheDocument();
});

test('a zone on the COLUMN marks the offset ignored, not just a legacy extra one', async () => {
  setBootstrap(true, null);
  const props = createProps();
  props.datasource.extra = '{}';
  props.datasource.offset = 5;
  props.datasource.timezone = 'Asia/Kolkata';
  fastRender(props);
  await dismissDatasourceWarning();
  await userEvent.click(await screen.findByRole('tab', { name: 'Settings' }));
  expect(await screen.findByTestId('offset-ignored-hint')).toBeInTheDocument();
  expect(screen.queryByTestId('offset-legacy-hint')).not.toBeInTheDocument();
});

test('a superseded offset is called out next to the zone that supersedes it', async () => {
  // The deployment default reaches datasets nobody touched, so the dataset
  // that loses its offset need not have been edited at all.
  setBootstrap(true, 'America/New_York');
  await openSettings(5);
  const notice = await screen.findByTestId(
    'dataset-timezone-offset-superseded',
  );
  expect(notice).toHaveTextContent(
    'The Hours offset of 5 is no longer applied.',
  );
  expect(notice).toHaveTextContent('America/New_York');
});

test('the offset field stays while its value is cleared and retyped', async () => {
  setBootstrap(true, null);
  const props = await openSettings(5);
  const input = screen.getByRole('textbox', { name: 'Hours offset' });
  await userEvent.clear(input);
  await waitFor(() =>
    expect(props.onChange.mock.lastCall?.[0].offset).toBe(''),
  );
  expect(input).toBeInTheDocument();
  await userEvent.type(input, '3');
  await waitFor(() =>
    expect(props.onChange.mock.lastCall?.[0].offset).toBe('3'),
  );
});

test('an unusable stored zone does not mark the offset ignored', async () => {
  // The server skips the name, so the offset applies.
  setBootstrap(true, null);
  await openSettings(5, JSON.stringify({ timezone: 'Mars/Olympus_Mons' }));
  expect(screen.getByTestId('offset-legacy-hint')).toBeInTheDocument();
  expect(screen.queryByTestId('offset-ignored-hint')).not.toBeInTheDocument();
  expect(
    screen.queryByTestId('dataset-timezone-offset-superseded'),
  ).not.toBeInTheDocument();
});
