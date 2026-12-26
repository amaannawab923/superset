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

/** A save warning stays until it is closed: it names things to go and check. */
export const SAVE_WARNING_TOAST = { duration: 0 };

/** The warnings in the response body of a successful save, or []. */
export function readSaveWarnings(body: unknown): string[] {
  const warnings = (body as { warnings?: unknown } | null | undefined)
    ?.warnings;
  if (!Array.isArray(warnings)) {
    return [];
  }
  return warnings.filter(
    (warning): warning is string =>
      typeof warning === 'string' && warning.trim() !== '',
  );
}

const KEPT_WARNINGS_KEY = 'dashboard__save_warnings';

/**
 * Keep warnings for the next page. A copy opens the new dashboard with a full page
 * load, which removes any toast shown before it.
 */
export function keepSaveWarnings(warnings: string[]): void {
  if (!warnings.length) return;
  try {
    sessionStorage.setItem(KEPT_WARNINGS_KEY, JSON.stringify({ warnings }));
  } catch {
    // The browser blocks storage. The copy itself succeeded.
  }
}

/** Take and forget the kept warnings, or []. */
export function takeSaveWarnings(): string[] {
  try {
    const kept = sessionStorage.getItem(KEPT_WARNINGS_KEY);
    sessionStorage.removeItem(KEPT_WARNINGS_KEY);
    return kept ? readSaveWarnings(JSON.parse(kept)) : [];
  } catch {
    return [];
  }
}
