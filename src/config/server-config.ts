/**
 * @fileoverview Server-specific configuration for upstream access and argument handling.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { isPublicOpenTopoDataInstance } from '@/services/opentopodata/opentopodata-client.js';

/** The public Open Topo Data instance, used when `OPENTOPODATA_BASE_URL` is unset. */
export const PUBLIC_OPENTOPODATA_BASE_URL = 'https://api.opentopodata.org';

// Bare ? and # also swallow the appended request path, even when URL.search and URL.hash are empty.
const instanceUrl = z
  .url({ protocol: /^https?$/, abort: true })
  .refine(
    (url) => !url.includes('?') && !url.includes('#'),
    'Use a base URL without a query or fragment.',
  );

function blankAsUnset(value: unknown) {
  return typeof value === 'string' && !value.trim() ? undefined : value;
}

const ServerConfigSchema = z
  .object({
    bathymetryDataset: z
      .string()
      .trim()
      .refine(
        (name) =>
          name !== '.' &&
          name !== '..' &&
          !/[,/\\\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]|%[\da-f]{2}/iu.test(name),
        'Use one unencoded Open Topo Data dataset name without commas, path separators or controls.',
      )
      .transform((name) => name || undefined)
      .optional(),
    repairOptionalScalars: z.stringbool().default(true),
    clampLimits: z.stringbool().default(true),
    openTopoDataBaseUrl: z.preprocess(
      blankAsUnset,
      instanceUrl.default(PUBLIC_OPENTOPODATA_BASE_URL),
    ),
    bathymetryBaseUrl: z.preprocess(
      blankAsUnset,
      instanceUrl
        .refine(
          (url) => !isPublicOpenTopoDataInstance(url),
          'Use a self-hosted instance for bathymetry.',
        )
        .optional(),
    ),
  })
  .refine(
    ({ bathymetryDataset, bathymetryBaseUrl, openTopoDataBaseUrl }) =>
      !bathymetryDataset ||
      bathymetryBaseUrl !== undefined ||
      !isPublicOpenTopoDataInstance(openTopoDataBaseUrl),
    {
      path: ['bathymetryDataset'],
      message:
        'Set OPENTOPODATA_BATHYMETRY_BASE_URL to a self-hosted instance when terrain uses the public instance.',
    },
  );

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let _config: ServerConfig | undefined;

/** Parses the server's env vars once, on first use. */
export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    repairOptionalScalars: 'ELEVATION_REPAIR_OPTIONAL_SCALARS',
    clampLimits: 'ELEVATION_CLAMP_LIMITS',
    bathymetryDataset: 'OPENTOPODATA_BATHYMETRY_DATASET',
    bathymetryBaseUrl: 'OPENTOPODATA_BATHYMETRY_BASE_URL',
    openTopoDataBaseUrl: 'OPENTOPODATA_BASE_URL',
  });
  return _config;
}
