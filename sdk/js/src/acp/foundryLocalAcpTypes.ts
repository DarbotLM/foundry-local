import type {
    ContentBlock,
    ToolKind,
} from '@agentclientprotocol/sdk';

import type { FoundryLocalManager } from '../foundryLocalManager.js';
import type {
    DeleteResponseResult,
    FunctionToolDefinition,
    ResponseCreateParams,
    ResponseInputItem,
    StreamingEvent,
} from '../types.js';
import type {
    ResponsesClientSettings,
    ResponsesRequestOptions,
} from '../openai/responsesClient.js';

export const FOUNDRY_LOCAL_ACP_INTEGRATION_ID = 'acp-integration/v1' as const;

/**
 * Minimal Responses API surface used by the ACP bridge.
 */
export interface FoundryLocalAcpResponsesClient {
    settings: Pick<
        ResponsesClientSettings,
        'instructions' | 'temperature' | 'topP' | 'maxOutputTokens' | 'store' | 'metadata'
    >;
    createStreaming(
        input: string | ResponseInputItem[],
        callback: (event: StreamingEvent) => void,
        options?: Partial<ResponseCreateParams>,
        requestOptions?: ResponsesRequestOptions,
    ): Promise<void>;
    delete?(responseId: string): Promise<DeleteResponseResult>;
}

/**
 * Mutable ACP session state exposed to client and tool factories.
 */
export interface FoundryLocalAcpSession {
    sessionId: string;
    cwd: string;
    additionalDirectories: string[];
    title?: string | null;
    updatedAt: string;
    modelId?: string;
    previousResponseId?: string;
    responseIds: string[];
    closed: boolean;
}

/**
 * Factory used to create a Responses API client for a prompt turn.
 */
export type FoundryLocalAcpResponsesClientFactory = (
    session: FoundryLocalAcpSession,
) => Promise<FoundryLocalAcpResponsesClient> | FoundryLocalAcpResponsesClient;

/**
 * A model that can be selected through ACP session configuration.
 */
export interface FoundryLocalAcpModelInfo {
    id: string;
    name: string;
    description?: string;
    supportsToolCalling?: boolean | null;
    metadata?: Record<string, unknown>;
}

/**
 * Discovers models that are ready to serve through the bridge.
 */
export type FoundryLocalAcpModelProvider = (
) => Promise<FoundryLocalAcpModelInfo[]> | FoundryLocalAcpModelInfo[];

/**
 * Context supplied to a host-defined ACP tool.
 */
export interface FoundryLocalAcpToolContext {
    session: FoundryLocalAcpSession;
    signal: AbortSignal;
}

/**
 * Structured result returned by a host-defined ACP tool.
 */
export interface FoundryLocalAcpToolResult {
    output: string;
    content?: ContentBlock[];
    rawOutput?: unknown;
}

/**
 * Host-defined function tool exposed to the Foundry Local Responses model.
 */
export interface FoundryLocalAcpTool {
    name: string;
    description?: string;
    parameters?: FunctionToolDefinition['parameters'];
    strict?: boolean;
    kind?: ToolKind;
    requiresPermission?: boolean | ((
        input: unknown,
        context: FoundryLocalAcpToolContext,
    ) => boolean | Promise<boolean>);
    execute(
        input: unknown,
        context: FoundryLocalAcpToolContext,
    ): Promise<string | FoundryLocalAcpToolResult> | string | FoundryLocalAcpToolResult;
}

/**
 * Discovery information for clients that launch the bridge over stdio.
 */
export interface FoundryLocalAcpConnectionInfo {
    integrationId: typeof FOUNDRY_LOCAL_ACP_INTEGRATION_ID;
    manifest: {
        protocol: {
            acp: FoundryLocalAcpManifestDescriptor;
        };
    };
    protocolVersion: 1;
    negotiation: {
        defaultVersion: 1;
        supportedVersions: [1];
    };
    transport: 'stdio';
    modelConfigId: string;
    models: FoundryLocalAcpModelInfo[];
    acpV2Draft?: {
        version: 2;
        enabled: true;
    };
}

/**
 * Canonical descriptor stored at `manifest.protocol.acp`.
 */
export interface FoundryLocalAcpManifestDescriptor {
    identifier: typeof FOUNDRY_LOCAL_ACP_INTEGRATION_ID;
    jsonrpc: '2.0';
    defaultVersion: 1;
    protocolVersion?: 1;
    acpV2Draft?: boolean;
    capabilities?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    [key: string]: unknown;
}

/**
 * Structural projection returned by `KG3D.ACP.projectIntegration()`.
 */
export interface FoundryLocalAcpIntegrationProjection {
    manifest: {
        protocol: {
            acp: FoundryLocalAcpManifestDescriptor;
        };
    };
    [key: string]: unknown;
}

/**
 * Options for exposing Foundry Local models through the Agent Client Protocol.
 */
export interface FoundryLocalAcpAgentOptions {
    /**
     * Manager used to create the Responses client and discover loaded models.
     */
    manager?: FoundryLocalManager;
    /**
     * Default model ID. The bridge does not download or load models.
     */
    modelId?: string;
    /**
     * Custom Responses client factory for per-session routing.
     */
    createResponsesClient?: FoundryLocalAcpResponsesClientFactory;
    /**
     * Custom model discovery provider. Returned models must already be ready for inference.
     */
    discoverModels?: FoundryLocalAcpModelProvider;
    /**
     * Projection returned by `KG3D.ACP.projectIntegration()`, or a synchronous
     * provider that calls it. The identifier must be `acp-integration/v1`.
     */
    projectIntegration?:
        | FoundryLocalAcpIntegrationProjection
        | (() => FoundryLocalAcpIntegrationProjection);
    /**
     * Advertise ACP v2 draft projection metadata. Off by default.
     */
    acpV2Draft?: boolean;
    /**
     * Function tools implemented by the embedding host.
     */
    tools?: FoundryLocalAcpTool[];
    /**
     * Maximum model/tool round trips for one ACP prompt. Defaults to 8.
     */
    maxToolRounds?: number;
    /**
     * Optional ACP agent identity reported during `initialize`.
     */
    agentInfo?: {
        name: string;
        version?: string;
    };
    /**
     * Base system instructions applied to every prompt turn.
     */
    instructions?: string;
    temperature?: number;
    topP?: number;
    maxOutputTokens?: number;
    metadata?: Record<string, string>;
    /**
     * Maximum number of sessions returned per `session/list` page. Defaults to 50.
     */
    pageSize?: number;
}
