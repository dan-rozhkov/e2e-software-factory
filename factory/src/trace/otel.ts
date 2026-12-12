import { context, trace, SpanStatusCode, type Span, type Tracer } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { StageData } from './recorder.ts';

/**
 * Optional OpenTelemetry export. When OTEL_EXPORTER_OTLP_ENDPOINT is set, each run is one
 * trace: a `factory.run` span, a span per stage, and under each agent stage the
 * `claude_code.*` spans that Claude Code exports from inside the sandbox (for the `claude` harness).
 */
export class Telemetry {
  private readonly provider: TracerProvider | undefined;
  private readonly tracer: Tracer | undefined;
  private root: Span | undefined;

  constructor() {
    if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
    this.provider = new TracerProvider({
      resource: resourceFromAttributes({ 'service.name': process.env.OTEL_SERVICE_NAME ?? 'e2e-factory' }),
      spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
    });
    this.tracer = this.provider.getTracer('e2e-factory');
  }

  get enabled(): boolean {
    return this.tracer !== undefined;
  }

  get traceId(): string | undefined {
    return this.root?.spanContext().traceId;
  }

  startRun(attributes: Record<string, string | number>): void {
    this.root = this.tracer?.startSpan('factory.run', { attributes });
  }

  startStage(stage: StageData): Span | undefined {
    if (!this.tracer || !this.root) return undefined;
    return this.tracer.startSpan(
      `factory.${stage.name}`,
      { attributes: { 'factory.stage': stage.id, ...(stage.agent ? { 'factory.agent': stage.agent } : {}) } },
      trace.setSpan(context.active(), this.root),
    );
  }

  endStage(span: Span | undefined, stage: StageData): void {
    if (!span) return;
    span.setAttributes({
      'factory.status': stage.status,
      ...(stage.costUsd !== undefined ? { 'factory.cost_usd': stage.costUsd } : {}),
      ...(stage.sessionId ? { 'session.id': stage.sessionId } : {}),
      ...(stage.sandboxId ? { 'factory.sandbox_id': stage.sandboxId } : {}),
    });
    if (stage.status === 'failed') span.setStatus({ code: SpanStatusCode.ERROR, message: stage.error });
    span.end();
  }

  endRun(status: string): void {
    this.root?.setAttribute('factory.status', status);
    if (status === 'failed') this.root?.setStatus({ code: SpanStatusCode.ERROR });
    this.root?.end();
  }

  /**
   * Environment for the Claude Code process in the sandbox: its OTLP exporter settings,
   * and a TRACEPARENT that makes its `claude_code.interaction` spans children of `parent`.
   */
  claudeEnv(parent: Span | undefined, resource: Record<string, string>): Record<string, string> {
    if (!this.enabled) return {};
    const env: Record<string, string> = {
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
      OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
      OTEL_TRACES_EXPORT_INTERVAL: '2000',
      OTEL_LOGS_EXPORT_INTERVAL: '2000',
      OTEL_SERVICE_NAME: 'e2e-factory-agent',
      OTEL_RESOURCE_ATTRIBUTES: Object.entries(resource)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join(','),
    };
    // Prompts, tool inputs, and tool output are what make an agent trace readable.
    // Set FACTORY_OTEL_REDACT=1 when your backend must not store them.
    if (!process.env.FACTORY_OTEL_REDACT) {
      env.OTEL_LOG_USER_PROMPTS = '1';
      env.OTEL_LOG_TOOL_DETAILS = '1';
      env.OTEL_LOG_TOOL_CONTENT = '1';
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('OTEL_EXPORTER_OTLP_') && value) env[key] = value;
    }
    const spanContext = parent?.spanContext();
    if (spanContext) {
      env.TRACEPARENT = `00-${spanContext.traceId}-${spanContext.spanId}-0${spanContext.traceFlags.toString(16)}`;
    }
    return env;
  }

  async shutdown(): Promise<void> {
    await this.provider?.shutdown().catch(() => undefined);
  }
}
