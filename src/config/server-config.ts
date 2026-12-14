/**
 * @fileoverview Server-specific configuration for upstream access and argument handling.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';
import { isPublicOpenTopoDataInstance } from '@/services/opentopodata/opentopodata-client.js';

/** The public Open Topo Data instance, used when `OPENTOPODATA_BASE_URL` is unset. */
export const PUBLIC_OPENTOPODATA_BASE_URL = 'https://api.opentopodata.org';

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
    openTopoDataBaseUrl: z
      .preprocess(
        (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
        z.url({ protocol: /^https?$/ }).default(PUBLIC_OPENTOPODATA_BASE_URL),
      )
      .describe(
        'Base URL of the Open Topo Data instance. Any URL other than the public instance is treated as a self-hosted instance.',
      ),
  })
  .refine(
    ({ bathymetryDataset, openTopoDataBaseUrl }) =>
      !bathymetryDataset ||
      (URL.canParse(openTopoDataBaseUrl) &&
        !isPublicOpenTopoDataInstance(openTopoDataBaseUrl) &&
        !/[?#]/.test(openTopoDataBaseUrl)),
    {
      path: ['bathymetryDataset'],
      message:
        'Set OPENTOPODATA_BASE_URL to a self-hosted instance without a query or fragment to enable bathymetry.',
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
    openTopoDataBaseUrl: 'OPENTOPODATA_BASE_URL',
  });
  return _config;
}
