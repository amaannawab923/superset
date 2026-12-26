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

/** A mixed-zone time filter saves with a warning, which must be shown. */
import { SupersetClient } from '@superset-ui/core';
import { RootState } from 'src/dashboard/types';
import { ADD_TOAST } from 'src/components/MessageToasts/actions';
import { setFilterConfiguration } from './nativeFilters';

afterEach(() => jest.restoreAllMocks());

const getState = () =>
  ({ dashboardInfo: { id: 1 }, nativeFilters: { filters: {} } }) as RootState;

const respondWith = (body: Record<string, unknown>) =>
  jest
    .spyOn(SupersetClient, 'request')
    .mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));

const toasts = (dispatch: jest.Mock) =>
  dispatch.mock.calls
    .map(([action]) => action)
    .filter(action => action?.type === ADD_TOAST)
    .map(action => action.payload);

// Not empty, because empty lists would skip the request.
const changes = {
  modified: [{ id: 'NATIVE_FILTER-1' }],
  deleted: [],
  reordered: [],
} as any;

test('every advisory on the filters save reaches the author', async () => {
  respondWith({
    result: [],
    warnings: [
      'Filter A spans two time zones',
      'Filter B spans two time zones',
    ],
  });
  const dispatch = jest.fn();

  await setFilterConfiguration(changes)(dispatch, getState);

  const shown = toasts(dispatch);
  expect(shown.map(toast => toast.text)).toEqual([
    'Filter A spans two time zones',
    'Filter B spans two time zones',
  ]);
  // Advisory, not a failure: the save stood.
  expect(shown.every(toast => toast.toastType === 'WARNING_TOAST')).toBe(true);
});
