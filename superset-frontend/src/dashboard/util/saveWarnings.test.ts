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
  keepSaveWarnings,
  readSaveWarnings,
  takeSaveWarnings,
} from './saveWarnings';

test('kept warnings are read once, on the next page', () => {
  keepSaveWarnings(['one zone conflict']);
  expect(takeSaveWarnings()).toEqual(['one zone conflict']);
  expect(takeSaveWarnings()).toEqual([]);
});

test('storage that fails does not break a copy', () => {
  const blocked = () => {
    throw new Error('blocked');
  };
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
  expect(() => keepSaveWarnings(['one zone conflict'])).not.toThrow();
  expect(takeSaveWarnings()).toEqual([]);
  jest.restoreAllMocks();
});

test.each([
  [
    { result: {}, warnings: ['one', '', '   ', 42, null, 'two'] },
    ['one', 'two'],
  ],
  [{ result: {} }, []],
  // The save succeeded, so a malformed body must not throw.
  [undefined, []],
  [null, []],
  ['warnings', []],
  [{ warnings: 'not an array' }, []],
])('reads the warnings of %j', (body, expected) => {
  expect(readSaveWarnings(body)).toEqual(expected);
});
