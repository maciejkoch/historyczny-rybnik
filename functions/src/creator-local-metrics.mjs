import { GcpOpenTelemetry } from '@genkit-ai/google-cloud';
import { enableTelemetry } from 'genkit/tracing';

class MetricsOnlyTelemetry extends GcpOpenTelemetry {
  async createSpanExporter() {
    // Genkit derives its dashboard metrics from finished spans. Discard the
    // local buffer after each batch and keep the cloud trace exporter disabled.
    const exporter = await super.createSpanExporter();
    return {
      export(spans, done) {
        exporter.export(spans, (result) => {
          exporter.getExporter().reset();
          done(result);
        });
      },
      shutdown: () => exporter.shutdown(),
      forceFlush: () => exporter.forceFlush(),
    };
  }
}

export async function enableLocalCreatorMetrics(projectId, credentials) {
  if (process.env.GENKIT_TELEMETRY_SERVER)
    throw new Error('Local creator metrics cannot be combined with a Genkit trace server.');

  // The local HTTP service does not need to read or send tracing headers.
  process.env.OTEL_PROPAGATORS = 'none';
  process.env.GCLOUD_PROJECT = projectId;
  const telemetry = new MetricsOnlyTelemetry({
    projectId,
    credentials,
    export: true,
    disableTraces: true,
    disableMetrics: false,
    exportInputAndOutput: false,
    autoInstrumentation: false,
    metricExportIntervalMillis: 10_000,
    metricExportTimeoutMillis: 5_000,
  });
  const config = await telemetry.getConfig();
  // Use the metric reader and Genkit's span processor without installing
  // instrumentation hooks or the plugin's Google Cloud logging transport.
  await enableTelemetry({ ...config, instrumentations: [] });
}
